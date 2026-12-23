/**
 * Every outbound destination used on the landing page.
 * A `null` value means the destination does not exist yet: the UI hides the
 * link (GitHub) or explains the status (app) instead of linking to a dead page.
 */
export const site = {
  name: "QGuard",
  title: "QGuard | Quantum Migration Infrastructure",
  description:
    "Prepare your blockchain accounts for the post-quantum transition with secure migration, modular authentication, and verifiable on-chain protection.",

  /** Set to "/app" once the dApp routes ship. */
  appUrl: null as string | null,
  /** Set to the public QGuard repository once it exists. */
  githubUrl: null as string | null,
  /** QMS developer docs until QGuard publishes its own. */
  docsUrl: "https://docs.qms.finance/for-developers/",

  qms: {
    rpcUrl: "https://rpc.testnet.qms.finance",
    chainId: 19480,
    faucet: "https://faucet.testnet.qms.finance",
    status: "https://status.testnet.qms.finance",
    releases: "https://docs.qms.finance/overview/releases/",
    discord: "https://discord.com/invite/qmsnetwork",
    telegram: "https://t.me/QMSNetworkOfficial",
    x: "https://x.com/QMSnetwork",
  },
} as const;

export const navItems = [
  { label: "Product", href: "#product" },
  { label: "How It Works", href: "#how-it-works" },
  { label: "Security", href: "#security" },
  { label: "Developers", href: "#developers" },
] as const;
