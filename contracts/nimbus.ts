export type ProgressStrategy = "firstN" | "byNumbers" | "allRead" | "skip";

/**
 * Canonical bookmark lists recognized across the supported sites (ReManga,
 * Senkuro, MangaLib, MangaBuff). OCR and the parsers assign one of these
 * names; titles whose bookmark could not be read stay in DEFAULT_CATEGORY.
 */
export const BOOKMARK_ORDER = ["Читаю", "В планах", "Буду читать", "Любимое", "Прочитано", "Брошено", "Отложено"] as const;

export const DEFAULT_CATEGORY = "Сортировка";

/**
 * Orders category names for review and export: canonical bookmarks first (in
 * BOOKMARK_ORDER), unknown custom categories after them, the unclassified
 * "Сортировка" bucket always last.
 */
export function sortCategories(names: Iterable<string>): string[] {
  const unique = [...new Set([...names].map((name) => name.trim()).filter(Boolean))];
  const known = BOOKMARK_ORDER.filter((bookmark) => unique.includes(bookmark));
  const customs = unique.filter((name) => !BOOKMARK_ORDER.includes(name as typeof BOOKMARK_ORDER[number]) && name !== DEFAULT_CATEGORY)
    .sort((a, b) => a.localeCompare(b, "ru"));
  return [...known, ...customs, ...(unique.includes(DEFAULT_CATEGORY) ? [DEFAULT_CATEGORY] : [])];
}

export type ReadingHistory = {
  lastReadAt?: number;
  lastChapter?: number;
  readDuration?: number;
};

export type EntryOrigin = {
  source: string;
  value: string;
  read: number;
  total: number;
};

export type LibraryEntry = {
  id: string;
  category: string;
  title: string;
  altTitles: string[];
  read: number;
  total: number;
  readChapters: number[];
  truncated: boolean;
  site?: string;
  slug?: string;
  url?: string;
  isNsfw: boolean;
  history?: ReadingHistory;
  origins: EntryOrigin[];
};

export type SourceChapter = {
  id: string;
  slug: string;
  number: number;
  volume: number;
  name: string;
  branchId?: string;
  createdAt?: string;
  updatedAt?: string;
  url?: string;
  realUrl?: string;
  read?: boolean;
  lastReadAt?: number;
};

export type SourceManga = {
  source: string;
  sourceId: string;
  id: string;
  slug: string;
  title: string;
  titles: string[];
  cover?: string;
  url: string;
  realUrl?: string;
  isNsfw: boolean;
  chapters: SourceChapter[];
  matchedBy?: string[];
};

export type MatchStatus = "matched" | "not_found" | "error" | "manual";

export type MatchResult = {
  entryId: string;
  status: MatchStatus;
  selected?: SourceManga;
  candidates: SourceManga[];
  error?: string;
  strategy: ProgressStrategy;
  resolved: boolean;
  confirmed?: boolean;
};

export type BackupSource = {
  id: string;
  name: string;
  lang: string;
  extension: number;
  isNsfw: boolean;
  installed: boolean;
};

export type BackupSummary = {
  name: string;
  version?: number;
  checksumValid: boolean;
  sources: BackupSource[];
  entries: LibraryEntry[];
  existingCount: number;
  buffer: ArrayBuffer;
};

export type BuildReport = {
  added: number;
  merged: number;
  skipped: number;
  chapters: number;
  readChapters: number;
  categories: number;
  integrity: string;
  checksum: string;
  size: number;
};

export function normalizeTitle(value: string): string {
  return (value || "")
    .toLocaleLowerCase()
    .replace(/ё/g, "е")
    .replace(/[…‥]/g, "")
    .replace(/&/g, " and ")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

export function titleSimilarity(a: string, b: string): number {
  const left = normalizeTitle(a);
  const right = normalizeTitle(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (left.length < 2 || right.length < 2) return 0;
  const grams = new Map<string, number>();
  for (let i = 0; i < left.length - 1; i += 1) {
    const gram = left.slice(i, i + 2);
    grams.set(gram, (grams.get(gram) || 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < right.length - 1; i += 1) {
    const gram = right.slice(i, i + 2);
    const count = grams.get(gram) || 0;
    if (count > 0) {
      grams.set(gram, count - 1);
      overlap += 1;
    }
  }
  return (2 * overlap) / (left.length + right.length - 2);
}

export function entryTitles(entry: Pick<LibraryEntry, "title" | "altTitles">): string[] {
  return [...new Set([entry.title, ...entry.altTitles].map((title) => title.trim()).filter(Boolean))];
}

export function chapterNumber(value: unknown): number {
  const parsed = Number.parseFloat(String(value ?? 0).replace(",", "."));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function latestChapterDate(manga: SourceManga): number {
  return Math.max(0, ...manga.chapters.map((chapter) => {
    const value = chapter.updatedAt || chapter.createdAt;
    const timestamp = value ? Date.parse(value) : 0;
    return Number.isFinite(timestamp) ? timestamp : 0;
  }));
}

export function compareSourceFreshness(a: SourceManga, b: SourceManga): number {
  const aDate = latestChapterDate(a);
  const bDate = latestChapterDate(b);
  if (aDate > 0 && bDate > 0 && aDate !== bDate) return bDate - aDate;
  return b.chapters.length - a.chapters.length;
}

export function hasLargeDiscrepancy(entry: LibraryEntry, manga: SourceManga): boolean {
  const count = manga.chapters.length;
  const countDifference = Math.abs(count - entry.total);
  return (entry.total > 0 && countDifference >= 10 && countDifference / entry.total > 0.25)
    || entry.read > count;
}

// A match is ready for the build step when the user (or the auto-confirm
// heuristic) has explicitly confirmed the candidate and, if the chapter list
// looks inconsistent, a progress strategy has been chosen.
export function isMatchReady(entry: LibraryEntry, match?: MatchResult): boolean {
  if (!match?.selected) return true;
  if (!match.confirmed) return false;
  return !hasLargeDiscrepancy(entry, match.selected) || match.resolved;
}

export function createEntry(partial: Partial<LibraryEntry> & Pick<LibraryEntry, "title">): LibraryEntry {
  const read = Math.max(0, Number(partial.read) || 0);
  const total = Math.max(0, Number(partial.total) || 0);
  return {
    id: partial.id || crypto.randomUUID(),
    category: partial.category?.trim() || DEFAULT_CATEGORY,
    title: partial.title.trim(),
    altTitles: partial.altTitles || [],
    read,
    total,
    readChapters: partial.readChapters || [],
    truncated: partial.truncated ?? /[…‥]|\.\.\.$/.test(partial.title.trim()),
    site: partial.site,
    slug: partial.slug,
    url: partial.url,
    isNsfw: partial.isNsfw ?? partial.category === "18+",
    history: partial.history,
    origins: partial.origins || [{ source: partial.site || "Импорт", value: partial.title, read, total }],
  };
}
