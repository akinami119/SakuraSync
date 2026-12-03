const PETAL = "M24 26 C19 24 15 18 16.5 11.5 C17.5 7.5 20.5 5 22.5 5.6 C23.4 5.9 24 6.8 24 6.8 C24 6.8 24.6 5.9 25.5 5.6 C27.5 5 30.5 7.5 31.5 11.5 C33 18 29 24 24 26 Z";
const ANGLES = [0, 72, 144, 216, 288];

/** SakuraSync blossom mark: five notched petals around a stamen cluster. */
export function SakuraLogo() {
  return (
    <svg viewBox="0 0 48 48" className="h-9 w-9" aria-hidden="true">
      <g fill="var(--sakura)">
        {ANGLES.map((angle) => <path key={angle} transform={`rotate(${angle} 24 24)`} d={PETAL} />)}
      </g>
      <circle cx="24" cy="24" r="3.1" fill="var(--sakura-strong)" />
      <g fill="var(--sakura-strong)">
        <circle cx="24" cy="19.6" r="1" />
        <circle cx="28.2" cy="22.9" r="1" />
        <circle cx="26.6" cy="27.6" r="1" />
        <circle cx="21.4" cy="27.6" r="1" />
        <circle cx="19.8" cy="22.9" r="1" />
      </g>
    </svg>
  );
}
