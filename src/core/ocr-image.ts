import { createEntry, normalizeTitle } from "@contracts/nimbus";
import { cleanGridTitle, entriesFromOcr, type OcrDocument } from "./ocr";
import { mergeLibraries } from "./merge";

type Rect = { left: number; top: number; right: number; bottom: number };
export type { Rect };
type Component = { left: number; top: number; right: number; bottom: number; area: number };
type Layout = "panel" | "cards" | "list";
type RecognitionPlan = {
  file: File;
  bitmap: ImageBitmap;
  canvas: HTMLCanvasElement;
  layout?: Layout;
  regions: Rect[];
  covers: (Rect | undefined)[];
  metadataCut: number;
  sidebar?: Rect;
};

/**
 * Shared cover-evidence mask. On dark themes a cover shows up as saturated
 * colours OR bright highlights (dark covers fail a pure saturation mask). On
 * light themes the bright rule would mark the whole page background, so only
 * saturation counts there.
 */
function buildCoverMask(pixels: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const size = width * height;
  const histogram = new Uint32Array(4096);
  for (let index = 0; index < size; index += 1) {
    const offset = index * 4;
    histogram[(pixels[offset] >> 4) << 8 | (pixels[offset + 1] >> 4) << 4 | (pixels[offset + 2] >> 4)] += 1;
  }
  let dominantBin = 0;
  let dominantCount = 0;
  for (let bin = 0; bin < histogram.length; bin += 1) {
    if (histogram[bin] > dominantCount) { dominantCount = histogram[bin]; dominantBin = bin; }
  }
  const dominantGray = Math.round(
    (((dominantBin >> 8) & 15) * 16 + 8) * 0.299 + (((dominantBin >> 4) & 15) * 16 + 8) * 0.587 + ((dominantBin & 15) * 16 + 8) * 0.114,
  );
  const lightTheme = dominantGray > 140 && dominantCount / size > 0.2;
  const mask = new Uint8Array(size);
  for (let index = 0; index < size; index += 1) {
    const offset = index * 4;
    const maximum = Math.max(pixels[offset], pixels[offset + 1], pixels[offset + 2]);
    const minimum = Math.min(pixels[offset], pixels[offset + 1], pixels[offset + 2]);
    if ((maximum - minimum >= 28 && maximum >= 50) || (!lightTheme && maximum >= 140)) mask[index] = 1;
  }
  return mask;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function clusters(values: number[], tolerance: number): number[][] {
  const groups: number[][] = [];
  for (const value of [...values].sort((a, b) => a - b)) {
    const current = groups.at(-1);
    if (!current || value - median(current) > tolerance) groups.push([value]);
    else current.push(value);
  }
  return groups;
}

/** Canonical bookmark names matched from tabs, cover badges and sidebars. */
const BOOKMARKS: [RegExp, string][] = [
  [/читаю/i, "Читаю"],
  [/в планах/i, "В планах"],
  [/буду читать/i, "Буду читать"],
  [/прочитан/i, "Прочитано"],
  [/любим|избранн/i, "Любимое"],
  [/брошен|заброшен/i, "Брошено"],
  [/отложен/i, "Отложено"],
];
// "Все"/"Весь список" mix every bookmark, so no category can be assigned.
const ALL_LISTS = /^(все|весь список)/i;

function bookmarkCategory(text: string): string | undefined {
  const cleaned = text.trim().replace(/[ёЁ]/g, "е").replace(/\d[\d\s]*$/, "").trim();
  if (!cleaned || ALL_LISTS.test(cleaned)) return undefined;
  for (const [pattern, name] of BOOKMARKS) if (pattern.test(cleaned)) return name;
  return undefined;
}

/**
 * ReManga's desktop cards have a neutral dark frame and title panel. Finding
 * those rectangles lets OCR ignore cover art, ratings and the page wallpaper.
 * The routine deliberately falls back to the full image when no reliable grid
 * is present; it never guesses titles from the visual content of a cover.
 */
export function findTitleGrid(pixels: Uint8ClampedArray, width: number, height: number): Rect[] {
  const size = width * height;
  const mask = new Uint8Array(size);
  // The dominant quantized colour of a screenshot is its background. On a
  // uniform dark mobile theme the background passes the dark-neutral mask
  // and would merge every card into one giant component; removing it keeps
  // the cards separate. Colourful wallpapers are not uniform enough to be
  // removed, so desktop screenshots are unaffected.
  const histogram = new Uint32Array(4096);
  for (let index = 0; index < size; index += 1) {
    const offset = index * 4;
    histogram[(pixels[offset] >> 4) << 8 | (pixels[offset + 1] >> 4) << 4 | (pixels[offset + 2] >> 4)] += 1;
  }
  let dominantBin = 0;
  let dominantCount = 0;
  for (let bin = 0; bin < histogram.length; bin += 1) {
    if (histogram[bin] > dominantCount) { dominantCount = histogram[bin]; dominantBin = bin; }
  }
  const uniformBackground = dominantCount / size > 0.25;
  const backgroundRed = ((dominantBin >> 8) & 15) * 16 + 8;
  const backgroundGreen = ((dominantBin >> 4) & 15) * 16 + 8;
  const backgroundBlue = (dominantBin & 15) * 16 + 8;
  for (let index = 0; index < size; index += 1) {
    const offset = index * 4;
    const red = pixels[offset];
    const green = pixels[offset + 1];
    const blue = pixels[offset + 2];
    const maximum = Math.max(red, green, blue);
    const minimum = Math.min(red, green, blue);
    if (maximum < 105 && maximum - minimum < 22
      && (!uniformBackground || Math.abs(red - backgroundRed) > 10 || Math.abs(green - backgroundGreen) > 10 || Math.abs(blue - backgroundBlue) > 10)) mask[index] = 1;
  }

  const components: Component[] = [];
  const stack = new Int32Array(size);
  // Width bounds accept any card column count from 2 (wide mobile cards) to
  // 7+ (desktop ReManga). Height bounds match the cover+panel aspect.
  const minimumWidth = width * 0.075;
  const maximumWidth = width * 0.5;
  const minimumHeight = height * 0.16;
  const maximumHeight = height * 0.34;
  const minimumArea = width * height * 0.003;

  for (let start = 0; start < size; start += 1) {
    if (!mask[start]) continue;
    mask[start] = 0;
    let stackSize = 1;
    stack[0] = start;
    let left = start % width;
    let right = left;
    let top = Math.floor(start / width);
    let bottom = top;
    let area = 0;
    while (stackSize) {
      const point = stack[--stackSize];
      const x = point % width;
      const y = Math.floor(point / width);
      area += 1;
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
      for (let dy = -1; dy <= 1; dy += 1) {
        const nextY = y + dy;
        if (nextY < 0 || nextY >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          if (!dx && !dy) continue;
          const nextX = x + dx;
          if (nextX < 0 || nextX >= width) continue;
          const next = nextY * width + nextX;
          if (mask[next]) {
            mask[next] = 0;
            stack[stackSize++] = next;
          }
        }
      }
    }
    const componentWidth = right - left + 1;
    const componentHeight = bottom - top + 1;
    if (componentWidth >= minimumWidth && componentWidth <= maximumWidth
      && componentHeight >= minimumHeight && componentHeight <= maximumHeight && area >= minimumArea) {
      components.push({ left, top, right, bottom, area });
    }
  }
  if (components.length < 3) return [];

  // Cluster the components themselves. Adding every component merely close to
  // an accepted row also admits isolated cover fragments: one such fragment can
  // create a phantom column and duplicate a complete row of OCR results.
  const componentRows: Component[][] = [];
  for (const component of [...components].sort((a, b) => a.bottom - b.bottom)) {
    const current = componentRows.at(-1);
    if (!current || component.bottom - median(current.map((card) => card.bottom)) > height * 0.03) {
      componentRows.push([component]);
    } else current.push(component);
  }
  const rowGroups = componentRows.filter((group) => group.length >= 2);
  if (!rowGroups.length) return [];

  // A neutral mask sometimes finds only part of a title panel. Narrow or
  // over-wide fragments have biased centres, so use regular-width cards to
  // recover the lattice and then restore any columns missing from the mask.
  // ReManga's filter chips and other dark header blocks form phantom rows, so
  // the lattice cannot be anchored on one row blindly. Instead every row gets
  // a candidate lattice and the winner is the one that explains the most
  // rows: a real card grid repeats row after row, a header bar appears once.
  type Lattice = { filledCenters: number[]; pitch: number; alignedRows: Component[][] };
  let bestLattice: Lattice | null = null;
  let bestScore = -1;
  for (const group of rowGroups) {
    const typicalWidth = median(group.map((card) => card.right - card.left + 1));
    const regularCards = group.filter((card) => {
      const cardWidth = card.right - card.left + 1;
      return cardWidth >= typicalWidth * 0.88 && cardWidth <= typicalWidth * 1.06;
    });
    const latticeCards = regularCards.length >= 2 ? regularCards : group;
    const centers = clusters(latticeCards.map((card) => (card.left + card.right) / 2), width * 0.035).map(median);
    // Two columns suffice for a lattice (narrow mobile layouts); three or
    // more give a robust pitch. Pitch bounds cover 2-column and 7-column grids.
    if (centers.length < 2) continue;
    const pitches = centers.slice(1).map((center, index) => center - centers[index]).filter((pitch) => pitch >= width * 0.09 && pitch <= width * 0.45);
    if (!pitches.length) continue;
    const pitch = median(pitches);
    const filledCenters = [centers[0]];
    for (let index = 1; index < centers.length; index += 1) {
      const previous = centers[index - 1];
      const current = centers[index];
      const steps = Math.max(1, Math.round((current - previous) / pitch));
      for (let step = 1; step < steps; step += 1) filledCenters.push(previous + (current - previous) * step / steps);
      filledCenters.push(current);
    }
    while (filledCenters[0] - pitch > width * 0.035) filledCenters.unshift(filledCenters[0] - pitch);
    while (filledCenters.at(-1)! + pitch < width - width * 0.035) filledCenters.push(filledCenters.at(-1)! + pitch);
    // Rows whose card centres sit on this lattice.
    const alignedRows = rowGroups.filter((candidate) => {
      const aligned = candidate.filter((card) => {
        const center = (card.left + card.right) / 2;
        return filledCenters.some((latticeCenter) => Math.abs(center - latticeCenter) <= pitch * 0.2);
      }).length;
      return aligned >= Math.max(2, Math.ceil(candidate.length / 2));
    }).sort((a, b) => median(a.map((card) => card.bottom)) - median(b.map((card) => card.bottom)));
    // A real grid repeats rows at a constant vertical pitch; a phantom header
    // row breaks that rhythm. Score only the longest evenly spaced run.
    const bottoms = alignedRows.map((row) => median(row.map((card) => card.bottom)));
    const diffs = bottoms.slice(1).map((bottom, index) => bottom - bottoms[index]);
    const verticalPitch = diffs.length ? median(diffs) : 0;
    const runs: Component[][][] = [];
    let run: Component[][] = alignedRows.length ? [alignedRows[0]] : [];
    for (let index = 1; index < alignedRows.length; index += 1) {
      if (Math.abs(bottoms[index] - bottoms[index - 1] - verticalPitch) <= verticalPitch * 0.25) run.push(alignedRows[index]);
      else { runs.push(run); run = [alignedRows[index]]; }
    }
    if (run.length) runs.push(run);
    const longestRun = runs.reduce((winner, candidate) => (candidate.length > winner.length ? candidate : winner), []);
    // Column count breaks ties: with equal row/card evidence, the finer
    // lattice that explains the same cards with more columns beats a coarse
    // lattice that merely skips columns.
    const score = longestRun.length * 100 + longestRun.flat().length * 2 + filledCenters.length;
    if (score > bestScore) {
      bestScore = score;
      bestLattice = { filledCenters, pitch, alignedRows: longestRun };
    }
  }
  // A grid of cards needs at least two repeating rows; a lone header bar or
  // banner row is not enough evidence and falls back to full-page OCR.
  if (!bestLattice || bestLattice.alignedRows.length < 2) return [];
  const { filledCenters, pitch } = bestLattice;
  const rowBottoms = bestLattice.alignedRows.map((group) => median(group.map((card) => card.bottom)));

  const regions: Rect[] = [];
  // The crop around the title panel scales with the grid pitch, not with
  // absolute pixels: a retina/mobile screenshot renders the same panel twice
  // as large, and a fixed 54px window would slice it in half. The ratios come
  // from the verified desktop layout (52px panel in a 136px column).
  const topOffset = pitch * 0.397;
  const bottomOffset = pitch * 0.015;
  for (const bottom of rowBottoms) {
    for (const center of filledCenters) {
      const left = Math.max(0, Math.round(center - pitch * 0.47));
      const right = Math.min(width, Math.round(center + pitch * 0.47));
      const top = Math.max(0, Math.round(bottom - topOffset));
      const cropBottom = Math.min(height, Math.round(bottom - bottomOffset));
      if (right - left >= pitch * 0.5 && cropBottom - top >= pitch * 0.25) regions.push({ left, top, right, bottom: cropBottom });
    }
  }
  return regions.length >= 2 ? regions : [];
}

/**
 * Mobile ReManga, Senkuro and MangaLib tile cards draw the metadata row and
 * the title directly on the dark page background under the cover art; there
 * is no neutral title panel for findTitleGrid to lock onto. Instead the
 * colourful covers are detected as components, and the OCR region is the text
 * band between a cover's bottom edge and the next row. The returned covers
 * stay aligned with the bands so badge pills (bookmark, read chapters) can be
 * read from the cover itself.
 */
export function findCardGrid(pixels: Uint8ClampedArray, width: number, height: number): { bands: Rect[]; covers: (Rect | undefined)[] } {
  const empty = { bands: [] as Rect[], covers: [] as (Rect | undefined)[] };
  const size = width * height;
  // Cover art is either saturated or carries bright highlights; the dark theme
  // background and grey UI panels are neither. Dark covers (Senkuro) fail a
  // purely saturation-based mask, so bright pixels count as cover evidence too
  // (on light themes the bright rule is disabled, see buildCoverMask).
  // Thin title text lines also pass this mask but are filtered out later by
  // the aspect and area bounds of cover-shaped components.
  const mask = buildCoverMask(pixels, width, height);

  const components: Component[] = [];
  const stack = new Int32Array(size);
  // Card widths range from 6-column desktop layouts (~7% of the page) to
  // 2-3-column mobile layouts (~30%). Covers are always taller than wide.
  const minimumWidth = width * 0.055;
  const maximumWidth = width * 0.45;
  const minimumHeight = height * 0.045;
  const maximumHeight = height * 0.4;
  const minimumArea = width * height * 0.004;

  for (let start = 0; start < size; start += 1) {
    if (!mask[start]) continue;
    mask[start] = 0;
    let stackSize = 1;
    stack[0] = start;
    let left = start % width;
    let right = left;
    let top = Math.floor(start / width);
    let bottom = top;
    let area = 0;
    while (stackSize) {
      const point = stack[--stackSize];
      const x = point % width;
      const y = Math.floor(point / width);
      area += 1;
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
      for (let dy = -1; dy <= 1; dy += 1) {
        const nextY = y + dy;
        if (nextY < 0 || nextY >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          if (!dx && !dy) continue;
          const nextX = x + dx;
          if (nextX < 0 || nextX >= width) continue;
          const next = nextY * width + nextX;
          if (mask[next]) {
            mask[next] = 0;
            stack[stackSize++] = next;
          }
        }
      }
    }
    const componentWidth = right - left + 1;
    const componentHeight = bottom - top + 1;
    // Covers are portrait rectangles; title text lines (short and wide) and
    // UI pills (small) are rejected by the aspect bound.
    const aspect = componentHeight / Math.max(1, componentWidth);
    if (componentWidth >= minimumWidth && componentWidth <= maximumWidth
      && componentHeight >= minimumHeight && componentHeight <= maximumHeight
      && aspect >= 0.95 && aspect <= 2.1 && area >= minimumArea) {
      components.push({ left, top, right, bottom, area });
    }
  }
  if (components.length < 6) return empty;

  const centerOf = (card: Component) => (card.top + card.bottom) / 2;
  const rows: Component[][] = [];
  for (const component of [...components].sort((a, b) => centerOf(a) - centerOf(b))) {
    const current = rows.at(-1);
    if (!current || Math.abs(centerOf(component) - median(current.map(centerOf))) > height * 0.04) rows.push([component]);
    else current.push(component);
  }
  const rowGroups = rows.filter((group) => group.length >= 2);
  if (rowGroups.length < 2) return empty;

  // The anchor row fixes the lattice; other rows may have undetected covers.
  const anchor = rowGroups.reduce((winner, candidate) => (candidate.length > winner.length ? candidate : winner));
  const centers = clusters(anchor.map((card) => (card.left + card.right) / 2), width * 0.03).map(median);
  if (centers.length < 2) return empty;
  const pitches = centers.slice(1).map((center, index) => center - centers[index])
    .filter((pitch) => pitch >= width * 0.065 && pitch <= width * 0.45);
  if (!pitches.length) return empty;
  const pitch = median(pitches);
  const filledCenters = [centers[0]];
  for (let index = 1; index < centers.length; index += 1) {
    const previous = centers[index - 1];
    const current = centers[index];
    const steps = Math.max(1, Math.round((current - previous) / pitch));
    for (let step = 1; step < steps; step += 1) filledCenters.push(previous + (current - previous) * step / steps);
    filledCenters.push(current);
  }
  // Extrapolation adds columns beyond the detected span, but the sidebar sits
  // on the left and dark covers can hide on the right, so the span is trimmed
  // to the detected evidence plus half a pitch of slack on each side. Columns
  // outside it OCR the sidebar/filter panel and produce phantom entries.
  const spanLeft = Math.min(...components.map((card) => card.left)) - pitch * 0.45;
  const spanRight = Math.max(...components.map((card) => card.right)) + pitch * 0.45;
  while (filledCenters[0] - pitch > spanLeft) filledCenters.unshift(filledCenters[0] - pitch);
  while (filledCenters.at(-1)! + pitch < spanRight) filledCenters.push(filledCenters.at(-1)! + pitch);
  const trimmedCenters = filledCenters.filter((center) => center >= spanLeft - pitch * 0.2 && center <= spanRight + pitch * 0.2);
  if (trimmedCenters.length < 2) return empty;

  const alignedRows = rowGroups.filter((candidate) => {
    const aligned = candidate.filter((card) => {
      const center = (card.left + card.right) / 2;
      return trimmedCenters.some((latticeCenter) => Math.abs(center - latticeCenter) <= pitch * 0.25);
    }).length;
    return aligned >= Math.max(2, Math.ceil(candidate.length / 2));
  }).sort((a, b) => median(a.map((card) => card.top)) - median(b.map((card) => card.top)));
  // The row clustering can split one visual row into two groups when cover
  // heights differ; merging near-equal tops keeps the vertical pitch honest.
  const mergedRows: Component[][] = [];
  for (const row of alignedRows) {
    const last = mergedRows.at(-1);
    if (last && Math.abs(median(row.map((card) => card.top)) - median(last.map((card) => card.top))) < height * 0.05) last.push(...row);
    else mergedRows.push([...row]);
  }
  if (mergedRows.length < 2) return empty;

  const rowTops = mergedRows.map((row) => median(row.map((card) => card.top)));
  // Fragmented covers (a dark cover detected only in its bright upper part)
  // shrink the bottom edge, and the band would then start inside the cover —
  // OCR'ing badge pills and art instead of the title text. The row height is
  // taken from the TALLEST detected cover of the row (at least one cover is
  // usually detected in full), and the band starts below cover top + height.
  const rowHeights = mergedRows.map((row) => Math.max(...row.map((card) => card.bottom - card.top)));
  const rowBottoms = mergedRows.map((row, index) => Math.max(Math.max(...row.map((card) => card.bottom)), rowTops[index] + rowHeights[index]));
  const topsDiff = rowTops.slice(1).map((top, index) => top - rowTops[index]);
  const verticalPitch = median(topsDiff);
  const coverHeight = median(rowHeights);
  // The gap between a cover's bottom edge and the next cover's top is exactly
  // the metadata+title band. For the last row the median gap is reused.
  const gap = Math.max(pitch * 0.12, verticalPitch - coverHeight);
  const pad = Math.max(2, Math.round(pitch * 0.01));

  const bands: Rect[] = [];
  const covers: (Rect | undefined)[] = [];
  for (let rowIndex = 0; rowIndex < mergedRows.length; rowIndex += 1) {
    const top = Math.round(rowBottoms[rowIndex] + pad);
    const bandBottom = rowIndex + 1 < mergedRows.length
      ? Math.round(rowTops[rowIndex + 1] - pad)
      : Math.min(height, Math.round(rowBottoms[rowIndex] + gap));
    for (const center of trimmedCenters) {
      const left = Math.max(0, Math.round(center - pitch * 0.47));
      const right = Math.min(width, Math.round(center + pitch * 0.47));
      if (right - left < pitch * 0.5 || bandBottom - top < pitch * 0.12) continue;
      bands.push({ left, top, right, bottom: bandBottom });
      const cover = mergedRows[rowIndex].find((card) => Math.abs((card.left + card.right) / 2 - center) <= pitch * 0.25);
      covers.push(cover ? { left: cover.left, top: cover.top, right: cover.right, bottom: cover.bottom } : undefined);
    }
  }
  return bands.length >= 2 ? { bands, covers } : empty;
}

/**
 * MangaLib's "Список" and MangaBuff's reading list are full-width rows with a
 * small cover thumbnail on the left. Detecting the thumbnail column yields
 * one text band per row; the sidebar to its left carries the active bookmark
 * list ("Читаю", "В планах", …).
 */
export function findListRows(pixels: Uint8ClampedArray, width: number, height: number): { rows: Rect[]; sidebar?: Rect } {
  const empty = { rows: [] as Rect[] };
  const size = width * height;
  // Same cover evidence as the card grid: dark thumbnails fail a pure
  // saturation mask, so bright highlights count too (dark themes only).
  const mask = buildCoverMask(pixels, width, height);

  const thumbs: Component[] = [];
  const stack = new Int32Array(size);
  const minimumWidth = width * 0.018;
  const maximumWidth = width * 0.09;
  const minimumHeight = height * 0.045;
  const maximumHeight = height * 0.17;
  const minimumArea = width * height * 0.0006;

  for (let start = 0; start < size; start += 1) {
    if (!mask[start]) continue;
    mask[start] = 0;
    let stackSize = 1;
    stack[0] = start;
    let left = start % width;
    let right = left;
    let top = Math.floor(start / width);
    let bottom = top;
    let area = 0;
    while (stackSize) {
      const point = stack[--stackSize];
      const x = point % width;
      const y = Math.floor(point / width);
      area += 1;
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
      for (let dy = -1; dy <= 1; dy += 1) {
        const nextY = y + dy;
        if (nextY < 0 || nextY >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          if (!dx && !dy) continue;
          const nextX = x + dx;
          if (nextX < 0 || nextX >= width) continue;
          const next = nextY * width + nextX;
          if (mask[next]) {
            mask[next] = 0;
            stack[stackSize++] = next;
          }
        }
      }
    }
    const componentWidth = right - left + 1;
    const componentHeight = bottom - top + 1;
    const aspect = componentHeight / Math.max(1, componentWidth);
    if (componentWidth >= minimumWidth && componentWidth <= maximumWidth
      && componentHeight >= minimumHeight && componentHeight <= maximumHeight
      && aspect >= 1.05 && aspect <= 2.1 && area >= minimumArea) {
      thumbs.push({ left, top, right, bottom, area });
    }
  }
  if (thumbs.length < 3) return empty;

  // A list page stacks its thumbnails in one column.
  const columnLeft = median(thumbs.map((thumb) => thumb.left));
  const detected = thumbs.filter((thumb) => Math.abs(thumb.left - columnLeft) <= width * 0.02)
    .sort((a, b) => a.top - b.top);
  if (detected.length < 3) return empty;

  // Rows repeat at a constant pitch; thumbnails with dark covers are missed
  // by the mask, and their rows would silently disappear from the library.
  // The lattice restores them at every pitch position inside the detected
  // span.
  const tops = detected.map((thumb) => thumb.top);
  const diffs = tops.slice(1).map((top, index) => top - tops[index]).filter((diff) => diff > height * 0.02);
  const pitch = diffs.length ? median(diffs) : 0;
  const medianWidth = median(detected.map((thumb) => thumb.right - thumb.left));
  const medianLeft = median(detected.map((thumb) => thumb.left));
  const medianHeight = median(detected.map((thumb) => thumb.bottom - thumb.top));
  const column: Component[] = [...detected];
  if (pitch > 0) {
    const minTop = tops[0];
    const maxBottom = Math.max(...detected.map((thumb) => thumb.bottom));
    for (let top = minTop; top <= maxBottom + pitch * 0.3; top += pitch) {
      if (column.some((thumb) => Math.abs(thumb.top - top) < pitch * 0.4)) continue;
      column.push({
        left: Math.round(medianLeft), right: Math.round(medianLeft + medianWidth),
        top: Math.round(top), bottom: Math.round(top + medianHeight), area: 0,
      });
    }
    column.sort((a, b) => a.top - b.top);
  }

  const rows: Rect[] = [];
  for (const thumb of column) {
    // A wide left padding cut into the first glyph of every title ("Избегаю"
    // became "збегаю"); the text starts immediately right of the thumbnail.
    const left = Math.min(width, thumb.right + Math.round(width * 0.004));
    // The date column ("Добавлено 29.05.2026", "1 неделю назад") starts right
    // of 0.64w on every supported list layout; excluding it keeps the date out
    // of the title line instead of relying on noise filters to clean it up.
    const right = Math.min(width, Math.round(width * 0.64));
    // Rows hold 2-3 text lines inside the thumbnail's own height; the bottom
    // padding stays small so the next row's title does not bleed into this
    // crop and get picked as a phantom duplicate.
    const top = Math.max(0, thumb.top - Math.round(height * 0.012));
    const bottomPad = pitch > 0 ? Math.min(Math.round(height * 0.02), Math.round(pitch * 0.22)) : Math.round(height * 0.02);
    const bottom = Math.min(height, thumb.bottom + bottomPad);
    if (right - left >= width * 0.1 && bottom - top >= height * 0.02) rows.push({ left, top, right, bottom });
  }
  if (rows.length < 3) return empty;

  const sidebar = columnLeft > width * 0.12
    ? {
      left: Math.round(width * 0.01),
      top: Math.round(Math.min(...column.map((thumb) => thumb.top)) - height * 0.12),
      right: Math.round(columnLeft - width * 0.02),
      bottom: Math.round(median(column.map((thumb) => (thumb.top + thumb.bottom) / 2)) + height * 0.1),
    } as Rect
    : undefined;
  if (sidebar && (sidebar.bottom - sidebar.top < height * 0.05 || sidebar.right - sidebar.left < width * 0.05)) return { rows };
  return { rows, sidebar };
}

/**
 * ReManga's panel places a small grey metadata row ("Манхва 2026") above the
 * larger white title lines. That row consistently ends around 30% of the crop
 * height while the title never starts before ~43%, so whitening the top band
 * removes the metadata (and any cover-art sliver above the panel) without
 * touching the title. OCR'ing metadata together with the title used to leak
 * corrupted fragments like "ЗАньхуз 2924" into the entry name.
 */
const METADATA_CUT = 0.36;
// On mobile-style cards the metadata row sits directly under the cover and
// takes a larger share of the text band (metadata ends ~37%, title ~49%).
const MOBILE_METADATA_CUT = 0.42;

type PixelPicker = (red: number, green: number, blue: number, gray: number) => boolean;

function rawCrop(bitmap: ImageBitmap, region: Rect, scale: number): HTMLCanvasElement {
  const width = Math.max(1, region.right - region.left);
  const height = Math.max(1, region.bottom - region.top);
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, region.left, region.top, width, height, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/**
 * Vision models letterbox extreme aspect ratios down to near-illegible text
 * height. Stacking three overlapping horizontal tiles vertically turns a wide
 * title strip into a near-square image the encoder can actually read; the
 * overlaps keep words intact across the cuts.
 */
function stackedCrop(bitmap: ImageBitmap, region: Rect, scale: number): HTMLCanvasElement {
  const width = Math.max(1, region.right - region.left);
  const height = Math.max(1, region.bottom - region.top);
  const tileWidth = Math.max(1, Math.round(width / 2.5));
  const starts = [0, Math.max(0, Math.round((width - tileWidth) / 2)), Math.max(0, width - tileWidth)];
  const canvas = document.createElement("canvas");
  canvas.width = tileWidth * scale;
  canvas.height = height * 3 * scale;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  for (let index = 0; index < 3; index += 1) {
    context.drawImage(bitmap, region.left + starts[index], region.top, tileWidth, height, 0, index * height * scale, canvas.width, height * scale);
  }
  return canvas;
}

function cropCanvas(bitmap: ImageBitmap, region: Rect, scale: number, glyph: PixelPicker): HTMLCanvasElement {
  const canvas = rawCrop(bitmap, region, scale);
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  for (let index = 0; index < image.data.length; index += 4) {
    const gray = Math.round(image.data[index] * 0.299 + image.data[index + 1] * 0.587 + image.data[index + 2] * 0.114);
    const binary = glyph(image.data[index], image.data[index + 1], image.data[index + 2], gray) ? 0 : 255;
    image.data[index] = binary;
    image.data[index + 1] = binary;
    image.data[index + 2] = binary;
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

/** Counts glyph (black) pixels; near-empty crops are not sent to the engine. */
function glyphCount(canvas: HTMLCanvasElement): number {
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  let count = 0;
  for (let index = 0; index < image.data.length; index += 4) if (image.data[index] === 0) count += 1;
  return count;
}

/** Dark-theme picker: bright pixels become black glyphs (used for titles). */
function darkGlyph(threshold: number): PixelPicker {
  return (_r, _g, _b, gray) => 255 - gray <= threshold;
}

export function titleCrop(bitmap: ImageBitmap, region: Rect, threshold = 80, metadataCut = METADATA_CUT, metadataSide: "top" | "bottom" = "top", metadataBand?: { top: number; bottom: number }): HTMLCanvasElement {
  const scale = 4;
  const width = region.right - region.left;
  const height = region.bottom - region.top;
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, region.left, region.top, width, height, 0, 0, canvas.width, canvas.height);
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const cut = Math.round(canvas.height * metadataCut);
  // The exact metadata band (found by the digit pass) is more reliable than
  // the fixed ratio: band heights vary between sites, so a ratio cut either
  // leaves metadata glyphs in or eats a title line.
  const bandTop = metadataBand ? Math.round(metadataBand.top * scale) : undefined;
  const bandBottom = metadataBand ? Math.round(metadataBand.bottom * scale) : undefined;
  for (let index = 0; index < image.data.length; index += 4) {
    const y = Math.floor(index / 4 / canvas.width);
    const gray = Math.round(image.data[index] * 0.299 + image.data[index + 1] * 0.587 + image.data[index + 2] * 0.114);
    const inverted = 255 - gray;
    // The metadata band is painted background-white, not black: black pixels
    // would read as extra glyphs.
    const metadataRow = metadataBand
      ? y >= bandTop! && y < bandBottom!
      : metadataSide === "top" ? y < cut : y >= canvas.height - cut;
    const binary = metadataRow || inverted > threshold ? 255 : 0;
    image.data[index] = binary;
    image.data[index + 1] = binary;
    image.data[index + 2] = binary;
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

/**
 * The metadata band carries the reading progress ("Манхва 2024 ● 51/115" on
 * ReManga, "Начать 0/151" under MangaLib tiles). The digits are greyer than
 * the white titles, so this pass uses a higher threshold over the whole band
 * and a digits-only whitelist; title letters are ignored by design.
 */
function progressCrop(bitmap: ImageBitmap, region: Rect, threshold: number, widthFraction: number): HTMLCanvasElement {
  // Counter lines ("Манхва 2024 ● 51/115", "Начать 0/151") are left-aligned on
  // desktop ReManga panels, where cover-art noise blobs sit at the right edge;
  // restricting the width keeps them out there. Card bands never include cover
  // art (they start below the covers), and their counters can span the whole
  // column width, so cards use the full band width.
  const right = Math.round(region.left + (region.right - region.left) * widthFraction);
  return cropCanvas(bitmap, { ...region, right: Math.max(region.left + 1, right) }, 4, darkGlyph(threshold));
}

const PROGRESS_PATTERN = /(\d{1,5})\s*\/\s*(\d{1,6})/g;

type CardProgress = { read: number; total: number };

function pickProgress(text: string): CardProgress | undefined {
  let best: CardProgress | undefined;
  for (const match of text.matchAll(PROGRESS_PATTERN)) {
    let read = Number(match[1]);
    const total = Number(match[2]);
    if (!total) continue;
    // The "●" separator between the season/type digit and the counter glues
    // them in digits-only OCR: "Манхва 2 ● 51/115" reads as "251/115". Strip
    // leading digits of the read part until it fits the total instead of
    // discarding the counter entirely.
    while (read > total && read >= 10) read = read % Math.pow(10, String(read).length - 1);
    if (read > total) continue;
    if (!best || total > best.total) best = { read, total };
  }
  return best;
}

type TextWorker = {
  setParameters: (params: object) => Promise<unknown>;
  recognize: (image: HTMLCanvasElement, options?: object, output?: object) => Promise<{ data: { text: string; confidence: number; blocks?: never[] | { paragraphs?: { lines?: { text: string; bbox?: { x0: number; y0: number; x1: number; y1: number } }[] | null }[] | null }[] | null } }>;
};

type ProgressResult = {
  progress?: CardProgress;
  side: "top" | "bottom";
  /** Exact metadata line position inside the region (unscaled, region-relative). */
  metadataBand?: { top: number; bottom: number };
  /**
   * Any digit line found in the band. Senkuro cards carry no metadata digits
   * at all, and whitening a fixed-ratio top band would erase the first title
   * line; the caller uses this to skip metadata whitening entirely.
   */
  digitsFound: boolean;
};

type DigitLine = { text: string; bbox: { x0: number; y0: number; x1: number; y1: number } };

async function recognizeProgress(worker: TextWorker, bitmap: ImageBitmap, region: Rect, widthFraction = 0.65): Promise<ProgressResult> {
  // The counter digits are greyer than the white titles and their exact shade
  // differs per site ("Манхва 2026 ● 51/115" is bright, MangaLib's "Начать
  // 0/151" is dimmer), so the threshold adapts: the first level that yields a
  // plausible digit line wins, darker levels never overwrite it.
  let digitLines: DigitLine[] = [];
  let digitCropHeight = 0;
  // Retrying darker thresholds helps card bands (MangaLib's dim "Начать
  // 0/151"), but on ReManga panels the restricted 0.65-width crop turns into
  // engine warnings at higher thresholds, so panels stay at the verified 110.
  const thresholds = widthFraction < 1 ? [110] : [110, 170, 220];
  for (const threshold of thresholds) {
    const crop = progressCrop(bitmap, region, threshold, widthFraction);
    // A few stray pixels are cover-edge noise, not digits; a real counter line
    // is hundreds of glyph pixels at this scale. Near-empty crops must not
    // reach the engine (it would fail with "Image too small" warnings).
    if (glyphCount(crop) < 300) continue;
    // Sparse text copes with counter lines anywhere in the band (metadata is
    // above the title on ReManga, below it on MangaLib tiles) and does not
    // fail on cover-art noise blobs the way SINGLE_LINE does.
    await worker.setParameters({ tessedit_pageseg_mode: 11 /* SPARSE_TEXT */, tessedit_char_whitelist: "0123456789/" });
    const result = await worker.recognize(crop, {}, { text: true, blocks: true });
    await worker.setParameters({ tessedit_char_whitelist: "" });
    const lines = (result.data.blocks || []).flatMap((block) => (block?.paragraphs || []).flatMap((paragraph) => paragraph?.lines || []));
    const digits = lines.filter((line): line is DigitLine => Boolean(/\d/.test(line.text) && line.bbox));
    if (digits.length && !digitLines.length) {
      digitCropHeight = crop.height;
      digitLines = digits;
    }
    const slash = lines.find((line) => /\d{1,5}\s*\/\s*\d{1,6}/.test(line.text));
    if (!slash) continue;
    const progress = pickProgress(slash.text) || pickProgress(result.data.text);
    if (!progress) continue;
    // The digit line position marks the metadata row for the title pass: that
    // exact row is whitened instead of a fixed-ratio band, so the title keeps
    // both of its lines on every layout.
    let metadataBand: { top: number; bottom: number } | undefined;
    let side: "top" | "bottom" = "top";
    if (slash.bbox) {
      const scale = 4;
      metadataBand = {
        top: Math.max(0, Math.floor(slash.bbox.y0 / scale) - 2),
        bottom: Math.min(region.bottom - region.top, Math.ceil(slash.bbox.y1 / scale) + 2),
      };
      side = (slash.bbox.y0 + slash.bbox.y1) / 2 < crop.height / 2 ? "top" : "bottom";
    }
    return { progress, side, metadataBand, digitsFound: true };
  }
  // No usable counter. Digit lines near the top of the band still mark the
  // metadata row (a rating "7.89" or a bare year sits on the same line as the
  // "Манхва" label); whitening exactly that row keeps the title intact. Digit
  // lines lower in the band are title glyphs misread as digits and must not
  // extend the whitening into the title.
  const topDigits = digitLines.filter((line) => (line.bbox.y0 + line.bbox.y1) / 2 < digitCropHeight * 0.45);
  if (topDigits.length) {
    const scale = 4;
    return {
      side: "top",
      digitsFound: true,
      metadataBand: {
        top: Math.max(0, Math.floor(Math.min(...topDigits.map((line) => line.bbox.y0)) / scale) - 2),
        bottom: Math.min(region.bottom - region.top, Math.ceil(Math.max(...topDigits.map((line) => line.bbox.y1)) / scale) + 2),
      },
    };
  }
  const centers = digitLines.map((line) => (line.bbox.y0 + line.bbox.y1) / 2);
  const side: "top" | "bottom" = centers.length && median(centers) >= digitCropHeight / 2 ? "bottom" : "top";
  return { side, digitsFound: digitLines.length > 0 };
}

/**
 * Senkuro bookmark cards carry a dark pill on the cover: "В планах"/"Читаю"
 * at the top-left, and a read-chapters badge "● 5 гл" at the bottom-left.
 */
function pillRect(cover: Rect, kind: "category" | "read"): Rect {
  const width = cover.right - cover.left;
  const height = cover.bottom - cover.top;
  if (kind === "category") {
    return {
      left: Math.round(cover.left + width * 0.035),
      top: Math.round(cover.top + height * 0.03),
      right: Math.round(cover.left + width * 0.66),
      bottom: Math.round(cover.top + height * 0.15),
    };
  }
  return {
    left: Math.round(cover.left + width * 0.035),
    top: Math.round(cover.bottom - height * 0.16),
    right: Math.round(cover.left + width * 0.55),
    bottom: Math.round(cover.bottom - height * 0.03),
  };
}

/**
 * Senkuro bookmark pills are dark neutral rectangles on top of the cover art.
 * Before OCR'ing a pill we verify that most of its pixels really are that
 * dark neutral fabric; a colourful cover means there is no pill and the crop
 * must never reach the engine.
 */
function darkNeutralFraction(bitmap: ImageBitmap, region: Rect): number {
  const probe = rawCrop(bitmap, region, 1);
  const context = probe.getContext("2d", { willReadFrequently: true })!;
  const image = context.getImageData(0, 0, probe.width, probe.height);
  let neutral = 0;
  let total = 0;
  for (let index = 0; index < image.data.length; index += 16) {
    const maximum = Math.max(image.data[index], image.data[index + 1], image.data[index + 2]);
    const minimum = Math.min(image.data[index], image.data[index + 1], image.data[index + 2]);
    total += 1;
    if (maximum < 150 && maximum - minimum < 25) neutral += 1;
  }
  return total ? neutral / total : 0;
}

async function recognizeBadgeCategory(worker: TextWorker, bitmap: ImageBitmap, cover: Rect): Promise<string | undefined> {
  const pill = pillRect(cover, "category");
  // Too small pills only trigger engine warnings; there is no text to read.
  if (pill.right - pill.left < 12 || pill.bottom - pill.top < 8) return undefined;
  if (darkNeutralFraction(bitmap, pill) < 0.55) return undefined;
  const crop = cropCanvas(bitmap, pill, 4, darkGlyph(110));
  if (glyphCount(crop) < 60) return undefined;
  await worker.setParameters({ tessedit_pageseg_mode: 7 /* SINGLE_LINE */, tessedit_char_whitelist: "" });
  const result = await worker.recognize(crop);
  return bookmarkCategory(result.data.text);
}

async function recognizeBadgeRead(worker: TextWorker, bitmap: ImageBitmap, cover: Rect): Promise<number | undefined> {
  const pill = pillRect(cover, "read");
  if (pill.right - pill.left < 12 || pill.bottom - pill.top < 8) return undefined;
  if (darkNeutralFraction(bitmap, pill) < 0.55) return undefined;
  const crop = cropCanvas(bitmap, pill, 4, darkGlyph(110));
  if (glyphCount(crop) < 60) return undefined;
  await worker.setParameters({ tessedit_pageseg_mode: 7 /* SINGLE_LINE */, tessedit_char_whitelist: "" });
  const result = await worker.recognize(crop);
  // The badge reads "● 5 гл": digits without the chapter word are cover-art
  // noise and must not override the metadata progress.
  const match = /(\d{1,5})\s*(?:гл|глав)/i.exec(result.data.text.replace(/[ёЁ]/g, "е"));
  if (!match) return undefined;
  const read = Number(match[1]);
  return read > 0 ? read : undefined;
}

/**
 * ReManga's mobile bookmark tabs ("Все · Читаю 261 · Буду читать") highlight
 * the active list with a solid blue pill and white text. Detecting the blue
 * cluster and reading only near-white pixels isolates the label.
 */
async function recognizeTabCategory(worker: TextWorker, bitmap: ImageBitmap, width: number, height: number): Promise<string | undefined> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0);
  const image = context.getImageData(0, 0, width, height);
  const top = Math.round(height * 0.05);
  const bottom = Math.round(height * 0.17);
  let left = width;
  let right = -1;
  let pillTop = bottom;
  let pillBottom = top - 1;
  let hits = 0;
  for (let y = top; y < bottom; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const red = image.data[offset];
      const green = image.data[offset + 1];
      const blue = image.data[offset + 2];
      if (blue >= 110 && blue - red >= 25 && blue - green >= 10) {
        hits += 1;
        left = Math.min(left, x); right = Math.max(right, x);
        pillTop = Math.min(pillTop, y); pillBottom = Math.max(pillBottom, y);
      }
    }
  }
  if (hits < width * 6 || right - left < width * 0.05 || pillBottom - pillTop < height * 0.012) return undefined;
  const region: Rect = { left, top: pillTop, right: right + 1, bottom: pillBottom + 1 };
  const whiteGlyph: PixelPicker = (red, green, blue) => Math.min(red, green, blue) >= 150 && Math.max(red, green, blue) - Math.min(red, green, blue) < 50;
  await worker.setParameters({ tessedit_pageseg_mode: 7 /* SINGLE_LINE */, tessedit_char_whitelist: "" });
  const result = await worker.recognize(cropCanvas(bitmap, region, 3, whiteGlyph));
  return bookmarkCategory(result.data.text);
}

/**
 * MangaLib and MangaBuff mark the active sidebar list with full-contrast
 * text; inactive items are greyed out. OCR the sidebar with line boxes and
 * pick the bookmark line with the strongest dark/bright separation.
 */
/**
 * MangaLib and MangaBuff mark the active sidebar list with a highlighted
 * background; the text brightness often stays identical across items, so the
 * contrast of glyphs cannot tell the active row apart. The median luminance
 * inside a line's box is background-dominated (glyphs are the minority), and
 * the active row's highlight shifts it off the page background.
 */
async function recognizeSidebarCategory(worker: TextWorker, bitmap: ImageBitmap, sidebar: Rect): Promise<string | undefined> {
  const raw = rawCrop(bitmap, sidebar, 3);
  const lightTheme = averageLuminance(raw) > 140;
  const final = cropCanvas(bitmap, sidebar, 3, lightTheme ? (_r, _g, _b, gray) => gray < 128 : darkGlyph(128));
  await worker.setParameters({ tessedit_pageseg_mode: 6 /* SINGLE_BLOCK */, tessedit_char_whitelist: "" });
  const result = await worker.recognize(final, {}, { text: true, blocks: true });
  const lines = (result.data.blocks || []).flatMap((block) => (block?.paragraphs || []).flatMap((paragraph) => paragraph?.lines || []));
  const candidates = lines
    .map((line) => ({ name: bookmarkCategory(line.text), bbox: line.bbox }))
    .filter((line): line is { name: string; bbox: { x0: number; y0: number; x1: number; y1: number } } => Boolean(line.name && line.bbox));
  if (!candidates.length) return undefined;
  // Page background = the median of the whole sidebar; list highlights deviate.
  const background = medianLuminance(raw);
  const scored = candidates.map((line) => ({ name: line.name, deviation: Math.abs(medianLuminance(raw, line.bbox) - background) }));
  const highlighted = scored.reduce((winner, candidate) => (candidate.deviation > winner.deviation ? candidate : winner));
  // Without a visible highlight there is no honest way to name the active
  // list (MangaBuff shows none); never guess a category from glyph contrast.
  return highlighted.deviation >= 6 ? highlighted.name : undefined;
}

function averageLuminance(canvas: HTMLCanvasElement): number {
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  let sum = 0;
  const total = image.data.length / 4;
  for (let index = 0; index < image.data.length; index += 16) sum += image.data[index];
  return sum / Math.max(1, Math.floor(total / 4));
}

/**
 * Median gray level over a region (or its bbox part). The bbox of a text line
 * is background-dominated, so this tracks the row background, not the glyphs.
 */
function medianLuminance(canvas: HTMLCanvasElement, bbox?: { x0: number; y0: number; x1: number; y1: number }): number {
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const left = bbox ? Math.max(0, Math.floor(bbox.x0)) : 0;
  const top = bbox ? Math.max(0, Math.floor(bbox.y0)) : 0;
  const right = bbox ? Math.min(canvas.width, Math.ceil(bbox.x1)) : canvas.width;
  const bottom = bbox ? Math.min(canvas.height, Math.ceil(bbox.y1)) : canvas.height;
  if (right <= left || bottom <= top) return 0;
  const image = context.getImageData(left, top, right - left, bottom - top);
  const grays: number[] = [];
  for (let index = 0; index < image.data.length; index += 16) {
    grays.push(Math.round(image.data[index] * 0.299 + image.data[index + 1] * 0.587 + image.data[index + 2] * 0.114));
  }
  if (!grays.length) return 0;
  grays.sort((a, b) => a - b);
  return grays[Math.floor(grays.length / 2)];
}

/**
 * Counts the title text bands in a binarized crop (white background, black
 * glyphs). Edge columns are ignored because rounded card corners and adjacent
 * covers leave dark blobs there. Used only as a structural signal: when OCR
 * returns fewer lines than visible bands, a second pass with a different
 * threshold is worth trying. It never decides what the title says.
 */
export function countTitleBands(canvas: HTMLCanvasElement): number {
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const width = canvas.width;
  const height = canvas.height;
  const leftEdge = Math.round(width * 0.08);
  const rightEdge = Math.round(width * 0.92);
  const rows = new Float32Array(height);
  for (let y = 0; y < height; y += 1) {
    for (let x = leftEdge; x < rightEdge; x += 1) {
      if (image.data[(y * width + x) * 4] === 0) rows[y] += 1;
    }
  }
  const bands: { top: number; bottom: number }[] = [];
  let start = -1;
  for (let y = 0; y <= height; y += 1) {
    const active = y < height && rows[y] >= 3;
    if (active && start < 0) start = y;
    if (!active && start >= 0) {
      if (y - start >= 20) bands.push({ top: start, bottom: y });
      start = -1;
    }
  }
  const merged: { top: number; bottom: number }[] = [];
  for (const band of bands) {
    const last = merged.at(-1);
    // Only merge near-touching fragments of one glyph line (ё/й dots). The
    // gap between two real title lines is larger; merging those would hide a
    // dropped line from the second-pass trigger.
    if (last && band.top - last.bottom < 6) last.bottom = band.bottom;
    else merged.push({ ...band });
  }
  return merged.length;
}

type RegionResult = { text: string; cleaned: string; confidence: number; lines: number; threshold: number };

function countRecognizedLines(page: { blocks?: { paragraphs?: { lines?: { text: string }[] | null }[] | null }[] | null }): number {
  const lines = (page.blocks || []).flatMap((block) => (block.paragraphs || []).flatMap((paragraph) => paragraph.lines || []));
  return lines.filter((line) => /[\p{L}]/u.test(line.text)).length;
}

async function recognizeAtThreshold(worker: TextWorker, bitmap: ImageBitmap, region: Rect, threshold: number, metadataCut: number, metadataSide: "top" | "bottom", metadataBand?: { top: number; bottom: number }): Promise<RegionResult> {
  const result = await worker.recognize(titleCrop(bitmap, region, threshold, metadataCut, metadataSide, metadataBand), {}, { text: true, blocks: true });
  return {
    text: result.data.text,
    cleaned: cleanGridTitle(result.data.text),
    confidence: result.data.confidence,
    lines: countRecognizedLines(result.data),
    threshold,
  };
}

/**
 * The primary pass uses threshold 80. A region is suspicious when the cleaned
 * title is empty, confidence is low, or OCR found fewer lines than the
 * binarized image shows bands — all hints of a dropped or garbled line. Only
 * then do lower/higher thresholds get a chance; the winner is chosen by
 * confidence plus a completeness bonus per extra recognized line, never by
 * matching against any expected title.
 */
async function recognizeRegion(worker: TextWorker, bitmap: ImageBitmap, region: Rect, metadataCut: number, metadataSide: "top" | "bottom", metadataBand?: { top: number; bottom: number }): Promise<RegionResult> {
  const primary = await recognizeAtThreshold(worker, bitmap, region, 80, metadataCut, metadataSide, metadataBand);
  const bands = countTitleBands(titleCrop(bitmap, region, 80, metadataCut, metadataSide, metadataBand));
  const suspicious = !primary.cleaned || primary.confidence < 75 || primary.lines < bands;
  if (!suspicious) return primary;
  const alternates: RegionResult[] = [];
  for (const threshold of [60, 100]) alternates.push(await recognizeAtThreshold(worker, bitmap, region, threshold, metadataCut, metadataSide, metadataBand));
  const score = (result: RegionResult) => result.confidence + (result.lines - 1) * 12;
  const valid = [primary, ...alternates].filter((result) => result.cleaned);
  if (!valid.length) return primary;
  const best = valid.reduce((winner, candidate) => (score(candidate) > score(winner) ? candidate : winner));
  return score(best) > score(primary) + 3 ? best : primary;
}

// --- List rows (MangaLib "Список", MangaBuff) -------------------------------

const ROW_NOISE = [
  /^добавлено/i,
  /^последняя глава/i,
  /^начать\b/i,
  /^прочитано до/i,
  /неделю назад|дня? назад|месяц/i,
  // The volume metadata line ("3 том, 86 главы") — including its OCR-garbled
  // forms ("Зтом", "4 rom") — is never a title candidate.
  /^(?:\d+\s*|[зЗ3лЛ])(?:том[а-я]*|rom|tom|0m|m)\b/i,
  /^\d{2}\s*[.,]\s*\d{2}\s*[.,]\s*\d{4}/,
];

function cleanListLine(line: string): string {
  return line
    // A date column ("1 неделю назад") shares the baseline with the title on
    // MangaBuff; merged into one OCR line it would get the whole line dropped
    // as noise. Strip the trailing date fragment instead of losing the title.
    .replace(/\s*\d{1,2}\s*(?:недел\w*|дн\w*|месяц\w*|час\w*|год\w*|лет)\s*назад\b.*$/i, "")
    .replace(/\s*добавлено\s*(?:\d{1,2}\s*[.,]\s*\d{1,2}\s*[.,]\s*\d{2,4})?\s*$/i, "")
    .replace(/[|_\\]+/g, " ")
    .replace(/^[^\p{L}\p{N}(]+/u, "")
    .replace(/[^\p{L}\p{N}).…!?»,]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

type ListRow = { title: string; read: number; total: number };

function parseListRow(text: string): ListRow | undefined {
  const lines = text.split(/\r?\n/).map(cleanListLine).filter((line) => line.length >= 2 && /[\p{L}]{2}/u.test(line));
  const title = lines.find((line) => !ROW_NOISE.some((pattern) => pattern.test(line)));
  if (!title) return undefined;
  let read = 0;
  let total = 0;
  const start = /начать\s*(\d{1,5})\s*\/\s*(\d{1,6})/i.exec(text);
  const pair = /(\d{1,5})\s*\/\s*(\d{1,6})/.exec(text);
  // OCR misreads the volume word in dim grey metadata: "том" comes back as
  // "rom"/"tom"/"0m" and a leading digit as "З"/"Л". Only the chapter count
  // (group 2) is used, so the garbled volume number never affects the data.
  const volumes = /(?:\d{1,3}|[зЗ3лЛ])\s*(?:том[а-я]*|rom|tom|0m|m)\s*[,.]?\s*(\d{1,5})\s*гл/i.exec(text);
  const readUntil = /прочитано до\s*(\d{1,5})/i.exec(text);
  if (start) {
    read = Number(start[1]);
    total = Number(start[2]);
  } else if (pair) {
    // "Начать 0 / 26" can lose its first glyph to the thumbnail edge, leaving
    // a bare counter pair; any pair in a list row is the reading progress.
    read = Number(pair[1]);
    total = Number(pair[2]);
    if (read > total) read = 0;
  } else {
    if (volumes) total = Number(volumes[1]);
    if (readUntil) read = Number(readUntil[1]);
  }
  if (total && read > total) [read, total] = [0, total];
  return { title, read, total };
}

/**
 * MangaBuff renders black text on a white page; MangaLib renders white text
 * on a dark page. The crop measures the mean luminance and picks the glyph
 * polarity accordingly.
 */
function listRowCrop(bitmap: ImageBitmap, region: Rect): HTMLCanvasElement {
  const probe = rawCrop(bitmap, region, 1);
  const light = averageLuminance(probe) > 140;
  // Thresholds keep the grey metadata lines ("Начать 0/151", "Прочитано до
  // K") alongside the main title: dark themes use white text with noticeably
  // dimmer grey annotations (~140-160), light themes use black titles with
  // grey annotations.
  return cropCanvas(bitmap, region, 4, light ? (_r, _g, _b, gray) => gray < 205 : darkGlyph(160));
}

async function recognizeListRow(worker: TextWorker, bitmap: ImageBitmap, region: Rect): Promise<ListRow | undefined> {
  await worker.setParameters({ tessedit_pageseg_mode: 6 /* SINGLE_BLOCK */, tessedit_char_whitelist: "" });
  const result = await worker.recognize(listRowCrop(bitmap, region));
  return parseListRow(result.data.text);
}

// --- Main pipeline -----------------------------------------------------------

export async function recognizeScreenshots(files: File[], onProgress: (done: number, total: number, name: string) => void): Promise<OcrDocument[]> {
  const { createWorker, OEM, PSM } = await import("tesseract.js");
  const plans: RecognitionPlan[] = [];
  try {
    for (const file of files) {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height);
      // Desktop ReManga cards have a neutral title panel; mobile-style cards
      // draw the title straight on the background under the cover art; list
      // pages stack small thumbnails in a single column. Try the detectors in
      // that order, then fall back to full-page OCR.
      const panels = findTitleGrid(pixels.data, bitmap.width, bitmap.height);
      if (panels.length >= 2) {
        plans.push({ file, bitmap, canvas, layout: "panel", regions: panels, covers: panels.map(() => undefined), metadataCut: METADATA_CUT });
        continue;
      }
      const cards = findCardGrid(pixels.data, bitmap.width, bitmap.height);
      if (cards.bands.length >= 2) {
        const left = Math.min(...cards.covers.flatMap((cover) => (cover ? [cover.left] : [])));
        const sidebar = left > bitmap.width * 0.2
          ? { left: Math.round(bitmap.width * 0.01), top: Math.round(bitmap.height * 0.08), right: Math.round(left - bitmap.width * 0.02), bottom: Math.round(bitmap.height * 0.45) } as Rect
          : undefined;
        plans.push({ file, bitmap, canvas, layout: "cards", regions: cards.bands, covers: cards.covers, metadataCut: MOBILE_METADATA_CUT, sidebar });
        continue;
      }
      const list = findListRows(pixels.data, bitmap.width, bitmap.height);
      if (list.rows.length >= 3) {
        plans.push({ file, bitmap, canvas, layout: "list", regions: list.rows, covers: list.rows.map(() => undefined), metadataCut: METADATA_CUT, sidebar: list.sidebar });
        continue;
      }
      plans.push({ file, bitmap, canvas, regions: [], covers: [], metadataCut: METADATA_CUT });
    }
    const total = plans.reduce((sum, plan) => sum + Math.max(1, plan.regions.length), 0);
    let done = 0;
    onProgress(done, total, plans[0]?.file.name || "");

    // Russian-only recognition avoids Latin substitutions in Cyrillic card
    // labels. Full-page fallback still uses both local language models.
    const worker = await createWorker("rus", OEM.LSTM_ONLY, {
      workerPath: "/tesseract/worker.min.js",
      corePath: "/tesseract/tesseract-core-simd-lstm.wasm.js",
      langPath: "/tesseract",
      gzip: false,
      cacheMethod: "readOnly",
      errorHandler: () => undefined,
    });
    const documents: OcrDocument[] = [];
    try {
      let language = "rus";
      for (const plan of plans) {
        const entries: OcrDocument["entries"] = [];
        const aiCrops: Record<string, string> = {};
        if (plan.layout === "list") {
          if (language !== "rus") { await worker.reinitialize("rus", OEM.LSTM_ONLY); language = "rus"; }
          const category = plan.sidebar ? await recognizeSidebarCategory(worker, plan.bitmap, plan.sidebar) : undefined;
          for (const region of plan.regions) {
            onProgress(done, total, plan.file.name);
            const row = await recognizeListRow(worker, plan.bitmap, region);
            if (row) {
              const entry = createEntry({
                title: row.title, read: row.read, total: row.total, category,
                origins: [{ source: `OCR · ${plan.file.name}`, value: row.title, read: row.read, total: row.total }],
              });
              entries.push(entry);
              // Truncated titles keep a crop for the optional local-AI re-check.
              if (entry.truncated) aiCrops[normalizeTitle(entry.title)] = stackedCrop(plan.bitmap, region, 2).toDataURL("image/jpeg", 0.85);
            }
            done += 1;
            onProgress(done, total, plan.file.name);
          }
        } else if (plan.regions.length) {
          if (language !== "rus") { await worker.reinitialize("rus", OEM.LSTM_ONLY); language = "rus"; }
          await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, preserve_interword_spaces: "1", tessedit_char_whitelist: "" });
          // Page-level category: sidebar contrast (MangaLib tile view) or the
          // highlighted mobile tab pill (ReManga). Per-card badge pills win.
          let pageCategory = plan.sidebar ? await recognizeSidebarCategory(worker, plan.bitmap, plan.sidebar) : undefined;
          if (!pageCategory && plan.layout === "cards") pageCategory = await recognizeTabCategory(worker, plan.bitmap, plan.bitmap.width, plan.bitmap.height);
          await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, preserve_interword_spaces: "1", tessedit_char_whitelist: "" });
          for (let index = 0; index < plan.regions.length; index += 1) {
            const region = plan.regions[index];
            const cover = plan.covers[index];
            onProgress(done, total, plan.file.name);
            // The progress pass runs first: its digit-line position tells the
            // title pass where the metadata row sits. Cards without any digit
            // evidence (Senkuro) have no metadata row in the band, so nothing
            // is whitened and both title lines survive. ReManga panels always
            // carry the metadata row above the title, so they keep the ratio
            // cut regardless of digit evidence.
            const detected = await recognizeProgress(worker, plan.bitmap, region, plan.layout === "cards" ? 1 : 0.65);
            await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, preserve_interword_spaces: "1", tessedit_char_whitelist: "" });
            const metadataCut = plan.layout === "cards" && !detected.metadataBand && !detected.digitsFound ? 0 : plan.metadataCut;
            // Exact metadata-band whitening is verified for card bands; panels
            // keep the ratio cut that the desktop fixtures were validated with.
            const metadataBand = plan.layout === "cards" ? detected.metadataBand : undefined;
            const result = await recognizeRegion(worker, plan.bitmap, region, metadataCut, detected.side, metadataBand);
            const progress = detected.progress;
            let category = pageCategory;
            let read = progress?.read ?? 0;
            if (cover) {
              const badge = await recognizeBadgeCategory(worker, plan.bitmap, cover);
              await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, preserve_interword_spaces: "1", tessedit_char_whitelist: "" });
              if (badge) category = badge;
              const badgeRead = await recognizeBadgeRead(worker, plan.bitmap, cover);
              await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK, preserve_interword_spaces: "1", tessedit_char_whitelist: "" });
              if (badgeRead) read = badgeRead;
            }
            if (result.cleaned) {
              const entry = createEntry({
                title: result.cleaned, read, total: progress?.total ?? 0, category,
                origins: [{ source: `OCR · ${plan.file.name}`, value: result.cleaned, read, total: progress?.total ?? 0 }],
              });
              entries.push(entry);
              if (entry.truncated) aiCrops[normalizeTitle(entry.title)] = stackedCrop(plan.bitmap, region, 2).toDataURL("image/jpeg", 0.85);
            }
            done += 1;
            onProgress(done, total, plan.file.name);
          }
        } else {
          onProgress(done, total, plan.file.name);
          if (language !== "rus+eng") { await worker.reinitialize("rus+eng", OEM.LSTM_ONLY); language = "rus+eng"; }
          await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO, tessedit_char_whitelist: "" });
          const result = await worker.recognize(plan.canvas);
          const text = result.data.text.trim();
          entries.push(...entriesFromOcr(text, plan.file.name));
          documents.push({ id: crypto.randomUUID(), name: plan.file.name, previewUrl: URL.createObjectURL(plan.file), text, entries });
          done += 1;
          onProgress(done, total, plan.file.name);
          continue;
        }
        const uniqueEntries = mergeLibraries([entries]);
        documents.push({
          id: crypto.randomUUID(), name: plan.file.name, previewUrl: URL.createObjectURL(plan.file),
          text: uniqueEntries.map((entry) => entry.title).join("\n"), entries: uniqueEntries,
          ...(Object.keys(aiCrops).length ? { aiCrops } : {}),
        });
      }
    } finally {
      await worker.terminate();
    }
    onProgress(total, total, "");
    return documents;
  } finally {
    for (const plan of plans) plan.bitmap.close();
  }
}
