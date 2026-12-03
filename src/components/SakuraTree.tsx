import { useEffect, useState } from "react";

const COLS = 34;
const ROWS = 13;

type Cell = { ch: string; cls: "bloom" | "branch" | "petal" };
type Grid = (Cell | null)[][];

/** Hanging blossom strands, willow-style: each strand drops from the canopy,
 * swaying gently like a weeping sakura / willow curtain. */
const STRANDS = [
  { x: 3, len: 6, phase: 0.0 },
  { x: 6, len: 9, phase: 1.3 },
  { x: 10, len: 7, phase: 2.6 },
  { x: 13, len: 10, phase: 0.7 },
  { x: 17, len: 8, phase: 1.9 },
  { x: 20, len: 11, phase: 3.1 },
  { x: 24, len: 8, phase: 0.4 },
  { x: 27, len: 9, phase: 2.1 },
  { x: 30, len: 6, phase: 1.0 },
  { x: 32, len: 4, phase: 2.8 },
] as const;

const CANOPY = { cx: 17.5, cy: 1.7, rx: 15.5, ry: 2.3 } as const;

/**
 * Animated ASCII weeping sakura: a wide blossom canopy on top with thin
 * flower strands hanging down like willow branches, swaying softly while
 * loose petals drift through the frame. Respects prefers-reduced-motion.
 */
function frame(time: number): Grid {
  const grid: Grid = Array.from({ length: ROWS }, () => Array<Cell | null>(COLS).fill(null));
  const shimmer = Math.floor(time / 200);

  // Wide blossom canopy along the top
  const x0 = Math.max(0, Math.floor(CANOPY.cx - CANOPY.rx - 1));
  const x1 = Math.min(COLS - 1, Math.ceil(CANOPY.cx + CANOPY.rx + 1));
  const y0 = Math.max(0, Math.floor(CANOPY.cy - CANOPY.ry - 1));
  const y1 = Math.min(ROWS - 1, Math.ceil(CANOPY.cy + CANOPY.ry + 1));
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const dx = (x - CANOPY.cx) / CANOPY.rx;
      const dy = (y - CANOPY.cy) / CANOPY.ry;
      const distance = dx * dx + dy * dy;
      if (distance > 1) continue;
      const hash = (x * 7 + y * 13 + shimmer) % 11;
      const edge = distance > 0.8;
      if (edge && hash > 4) continue; // airy ragged edge
      const ch = edge ? "*" : hash < 3 ? "*" : hash < 7 ? "#" : "@";
      grid[y][x] = { ch, cls: "bloom" };
    }
  }

  // Willow strands: flowers hanging from the canopy, swaying with the wind
  for (const strand of STRANDS) {
    const top = 3;
    const bottom = Math.min(ROWS - 1, top + strand.len);
    for (let y = top; y <= bottom; y += 1) {
      const sway = Math.round(Math.sin(time / 1100 + strand.phase + y * 0.45) * 1.1);
      const x = strand.x + sway;
      if (x < 0 || x >= COLS) continue;
      const hash = (x * 5 + y * 11 + shimmer) % 10;
      if (!grid[y][x] && y === top) grid[y][x] = { ch: "|", cls: "branch" }; // stem where the strand attaches
      const tip = y === bottom;
      const ch = tip ? "·" : hash < 4 ? "*" : hash < 7 ? "#" : "@";
      grid[y][x] = { ch, cls: tip ? "petal" : "bloom" };
      // occasional extra fluff beside the strand makes it look like a flower string
      if (!tip && hash > 7 && x + 1 < COLS && !grid[y][x + 1]) grid[y][x + 1] = { ch: "*", cls: "bloom" };
    }
  }

  // Falling petals drift through empty cells
  for (let k = 0; k < 7; k += 1) {
    const px = (k * 11 + Math.floor(time / 320)) % COLS;
    const py = (k * 5 + Math.floor(time / 240)) % ROWS;
    if (!grid[py][px]) grid[py][px] = { ch: "·", cls: "petal" };
  }
  return grid;
}

export function SakuraTree() {
  const [cells, setCells] = useState(() => frame(0));
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let animation = 0;
    let last = 0;
    const tick = (time: number) => {
      if (time - last > 160) { setCells(frame(time)); last = time; }
      animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animation);
  }, []);
  return (
    <pre className="ascii-tree" aria-hidden="true">
      {cells.map((row, rowIndex) => (
        <span key={rowIndex} className="ascii-row">
          {row.map((cell, colIndex) => cell
            ? <span key={colIndex} className={`ascii-${cell.cls}`}>{cell.ch}</span>
            : <span key={colIndex}> </span>)}
        </span>
      ))}
    </pre>
  );
}
