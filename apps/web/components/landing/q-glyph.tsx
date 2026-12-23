/** Flat drawings of the same mark, 100 units across and centered on 0,0. */
export const RING =
  "M48 15V-30L30-48H-30L-48-30V30L-30 48H15V33H-24L-33 24V-24L-24-33H24L33-24V15Z";
export const SEALED =
  "M30-48H-30L-48-30V30L-30 48H30L48 30V-30ZM24-33L33-24V24L24 33H-24L-33 24V-24L-24-33Z";
export const CARTRIDGE = "M17 17H41L53 29V53H29L17 41Z";
export const OCTAGON = "M30-48H-30L-48-30V30L-30 48H30L48 30V-30Z";

const dots: Array<[number, number]> = [];
for (let row = -3; row <= 3; row++) {
  for (let col = -3; col <= 3; col++) {
    const x = (col + (row % 2 ? 0.5 : 0)) * 8.4;
    const y = row * 7.4;
    if (Math.abs(x) < 27 && Math.abs(x) + Math.abs(y) < 43) {
      dots.push([Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
    }
  }
}

export function Dots({ lit = false }: { lit?: boolean }) {
  return (
    <g fill={lit ? "var(--color-teal)" : "var(--color-steel)"}>
      {dots.map(([x, y]) => (
        <circle key={`${x},${y}`} cx={x} cy={y} r="1.5" />
      ))}
    </g>
  );
}

const line = { strokeWidth: 1.5, vectorEffect: "non-scaling-stroke" } as const;

export function SealedRing() {
  return (
    <path d={SEALED} fillRule="evenodd" fill="url(#metal-dull)" stroke="var(--color-steel)" {...line} />
  );
}

export function OpenRing() {
  return <path d={RING} fill="url(#metal)" stroke="#f1f5f9" {...line} />;
}

export function Cartridge({
  dashed = false,
  className,
}: {
  dashed?: boolean;
  className?: string;
}) {
  return (
    <path
      d={CARTRIDGE}
      className={className}
      fill={dashed ? "none" : "url(#metal-teal)"}
      stroke={dashed ? "var(--color-muted)" : "#8ff3db"}
      strokeDasharray={dashed ? "4 4" : undefined}
      {...line}
    />
  );
}

/** Shared paint for every glyph on the page. Render once. */
export function GlyphPaint() {
  const stops = {
    metal: ["#f4f8fb", "#8ba9c0"],
    "metal-dull": ["#6b8296", "#3d5366"],
    "metal-teal": ["#5fe9c8", "#1fa384"],
  };
  return (
    <svg width="0" height="0" className="absolute" aria-hidden>
      {Object.entries(stops).map(([id, [from, to]]) => (
        <linearGradient key={id} id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={from} />
          <stop offset="1" stopColor={to} />
        </linearGradient>
      ))}
    </svg>
  );
}
