type IconProps = { className?: string };

const base = {
  viewBox: "0 0 20 20",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

export const LogoMark = ({ className }: IconProps) => (
  <svg viewBox="0 0 28 28" fill="none" aria-hidden className={className}>
    <path
      d="M19.4 24H8.6L3 18.4V8.6L8.6 3h10.8L25 8.6v8.2"
      stroke="currentColor"
      strokeWidth="3.4"
    />
    <path d="M17.6 17.6h5.2l3.9 3.9v5.2h-5.2l-3.9-3.9z" className="fill-teal" />
  </svg>
);

export const External = ({ className = "size-4" }: IconProps) => (
  <svg {...base} className={className}>
    <path d="M8 5H5v10h10v-3M11.5 4H16v4.5M16 4l-7 7" />
  </svg>
);
export const Check = ({ className = "size-4" }: IconProps) => (
  <svg {...base} className={className}>
    <path d="m4.5 10.5 3.5 3.5 7.5-8" />
  </svg>
);
export const Clock = ({ className = "size-4" }: IconProps) => (
  <svg {...base} className={className}>
    <circle cx="10" cy="10" r="6.5" />
    <path d="M10 6.5V10l2.2 1.6" />
  </svg>
);
export const Minus = ({ className = "size-4" }: IconProps) => (
  <svg {...base} className={className}>
    <path d="M5.5 10h9" />
  </svg>
);
export const Alert = ({ className = "size-4" }: IconProps) => (
  <svg {...base} className={className}>
    <path d="M10 5.5v5.5M10 14.2v.1" />
  </svg>
);
export const Menu = ({ className = "size-5" }: IconProps) => (
  <svg {...base} className={className}>
    <path d="M3 6.5h14M3 13.5h14" />
  </svg>
);
export const Close = ({ className = "size-5" }: IconProps) => (
  <svg {...base} className={className}>
    <path d="m5 5 10 10M15 5 5 15" />
  </svg>
);
export const Rotate = ({ className = "size-4" }: IconProps) => (
  <svg {...base} className={className}>
    <path d="M15.5 8A6 6 0 0 0 4.8 7M4.5 12a6 6 0 0 0 10.7 1M4.5 3.8V7h3.2M15.5 16.2V13h-3.2" />
  </svg>
);
