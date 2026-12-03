import { useEffect, useRef, useState } from "react";

const CHARS = "·<>/\\=+-?!" as const;

function frame(time: number, pointerX: number, pointerY: number): string {
  const columns = 42;
  const rows = 24;
  const output: string[] = [];
  const phase = time * 0.00022;
  const shadowX = Math.cos(phase) * 5 + pointerX * 2;
  const shadowY = Math.sin(phase * 0.8) * 2 + pointerY;
  for (let y = 0; y < rows; y += 1) {
    let line = "";
    for (let x = 0; x < columns; x += 1) {
      const dx = (x - columns / 2) * 0.56;
      const dy = y - rows / 2;
      const moon = dx * dx + dy * dy < 82;
      const shadowDx = dx - shadowX;
      const shadowDy = dy - shadowY;
      const shadow = shadowDx * shadowDx + shadowDy * shadowDy < 76;
      if (!moon) {
        const ray = Math.abs(Math.sqrt(dx * dx + dy * dy) - 10.5);
        line += ray < 0.35 && (x + y + Math.floor(time / 400)) % 3 === 0 ? "·" : " ";
      } else if (shadow) {
        line += (x + y + Math.floor(time / 260)) % 5 === 0 ? "." : " ";
      } else {
        const index = Math.abs((x * 7 + y * 11 + Math.floor(time / 180))) % CHARS.length;
        line += (x + y) % 4 === 0 ? CHARS[index] : "·";
      }
    }
    output.push(line);
  }
  return output.join("\n");
}

export function AsciiEclipse({ active = false }: { active?: boolean }) {
  const [text, setText] = useState(() => frame(0, 0, 0));
  const pointer = useRef({ x: 0, y: 0 });
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;
    let animation = 0;
    let last = 0;
    const onPointer = (event: PointerEvent) => {
      pointer.current = { x: (event.clientX / window.innerWidth - 0.5) * 2, y: (event.clientY / window.innerHeight - 0.5) * 2 };
    };
    const tick = (time: number) => {
      if (time - last > (active ? 90 : 180)) {
        setText(frame(time, pointer.current.x, pointer.current.y));
        last = time;
      }
      animation = requestAnimationFrame(tick);
    };
    window.addEventListener("pointermove", onPointer, { passive: true });
    animation = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(animation);
      window.removeEventListener("pointermove", onPointer);
    };
  }, [active]);
  return <pre className="ascii-eclipse" aria-hidden="true">{text}</pre>;
}
