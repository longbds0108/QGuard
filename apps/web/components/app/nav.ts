import {
  ArrowRightLeft, BookOpen, Coins, Gauge, History, KeyRound, LayoutDashboard, LifeBuoy, MoveRight, ScanSearch, Settings, ShieldCheck, Siren, Snowflake, UserPlus,
  WalletCards,
  type LucideIcon,
} from "lucide-react";

interface NavItem {
  label: string;
  icon: LucideIcon;
  /** Null while the page does not exist: shown as such, never as a link. */
  href: string | null;
}
export const navigation: { title: string; items: NavItem[] }[] = [
  {
    title: "Workspace",
    items: [
      { label: "Overview", href: "/app", icon: LayoutDashboard },
      { label: "Scanner", href: "/app/scanner", icon: ScanSearch },
      { label: "Migration", href: "/app/migration", icon: ArrowRightLeft },
      { label: "Assets", href: "/app/assets", icon: Coins },
    ],
  },
  {
    title: "Account",
    items: [
      { label: "Smart Account", href: "/app/account", icon: WalletCards },
      { label: "Security", href: "/app/security", icon: ShieldCheck },
      { label: "Recovery", href: "/app/recovery", icon: LifeBuoy },
      { label: "Activity", href: "/app/activity", icon: History },
    ],
  },
  {
    title: "Recovery V2, experimental",
    items: [
      { label: "Account Security", href: "/app/v2", icon: Gauge },
      { label: "Create V2 Account", href: "/app/v2/create", icon: UserPlus },
      { label: "Keys and Guardians", href: "/app/v2/guardians", icon: KeyRound },
      { label: "Recovery Center", href: "/app/v2/recovery", icon: Siren },
      { label: "Emergency Freeze", href: "/app/v2/freeze", icon: Snowflake },
      { label: "Move to V2", href: "/app/v2/move", icon: MoveRight },
    ],
  },
  {
    title: "Resources",
    items: [
      { label: "Documentation", href: "/docs", icon: BookOpen },
      { label: "Settings", href: null, icon: Settings },
    ],
  },
];

export const docsSections = [
  ["introduction", "Introduction"],
  ["getting-started", "Getting started"],
  ["network", "QMS network"],
  ["account", "Account architecture"],
  ["migration", "Migration flow"],
  ["authentication", "Authentication"],
  ["security", "Security and recovery"],
  ["recovery-v2", "Recovery V2, experimental"],
  ["integration", "Developer integration"],
  ["limits", "Limitations"],
] as const;
