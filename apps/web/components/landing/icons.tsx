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

/** The same drawing as app/icon.svg, favicon.ico and apple-icon.png. */
export const LogoMark = ({ className }: IconProps) => (
  <svg viewBox="146 161 960 960" aria-hidden className={className}>
    <path
      fill="#36D2B0"
      fillRule="evenodd"
      d="M585.3 181.5A80 80 0 0 1 666.7 181.5L1015.7 387.8A80 80 0 0 1 1055 456.7L1055 804.6A80 80 0 0 1 1016.1 873.3L877 956.5L1031 1111L800.5 1111L711.5 1026L619.5 1081.7A75 75 0 0 1 542.3 1082L236.1 899.8A80 80 0 0 1 197 831L197 456.7A80 80 0 0 1 236.3 387.8zM627.5 347L362 503V787L599 929.5L888 764V501z"
    />
    <path fill="#03655F" d="M627.5 435L433.5 546.5V712Q433.5 764.5 480 794L627.5 889z" />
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
