import { useMemo } from "react";

type Petal = { left: number; size: number; duration: number; delay: number; opacity: number; sway: number };

function seededRandom(seed: number): number {
  const value = Math.sin(seed * 9973.11) * 43758.5453;
  return value - Math.floor(value);
}

/** Gentle falling sakura petals over the whole page. Pure CSS animation,
 * pointer-events disabled, disabled entirely under prefers-reduced-motion.
 * `burst` (a changing token like a timestamp) adds a short lively shower of
 * extra petals — used when the guide panel is opened. */
export function Petals({ count = 14, burst = 0 }: { count?: number; burst?: number }) {
  const petals = useMemo<Petal[]>(() => Array.from({ length: count }, (_, index) => ({
    left: seededRandom(index + 1) * 100,
    size: 7 + seededRandom(index + 21) * 7,
    duration: 16 + seededRandom(index + 41) * 22,
    delay: -seededRandom(index + 61) * 28,
    opacity: 0.18 + seededRandom(index + 81) * 0.3,
    sway: 14 + seededRandom(index + 101) * 26,
  })), [count]);

  const burstPetals = useMemo<Petal[]>(() => (burst ? Array.from({ length: 12 }, (_, index) => ({
    left: seededRandom(burst + index + 3) * 100,
    size: 9 + seededRandom(burst + index + 17) * 9,
    duration: 2 + seededRandom(burst + index + 29) * 1.8,
    delay: -seededRandom(burst + index + 43) * 0.4,
    opacity: 0.5 + seededRandom(burst + index + 57) * 0.4,
    sway: 20 + seededRandom(burst + index + 71) * 42,
  })) : []), [burst]);

  if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return null;

  const render = (petal: Petal, key: string, className: string) => (
    <span
      key={key}
      className={className}
      style={{
        left: `${petal.left}%`,
        fontSize: petal.size,
        opacity: petal.opacity,
        animationDuration: `${petal.duration}s`,
        animationDelay: `${petal.delay}s`,
        "--petal-sway": `${petal.sway}px`,
      } as React.CSSProperties}
    >❀</span>
  );

  return (
    <div className="petals-layer" aria-hidden="true">
      {petals.map((petal, index) => render(petal, `p${index}`, "petal"))}
      {burstPetals.map((petal, index) => render(petal, `b${burst}-${index}`, "petal petal-burst"))}
    </div>
  );
}
