/** Every outbound destination used on the landing page. */
export const site = {
  name: "QGuard",
  title: "QGuard | Quantum Migration Infrastructure",
  description:
    "Prepare your blockchain accounts for the post-quantum transition with secure migration, modular authentication, and verifiable on-chain protection.",

  githubUrl: "https://github.com/longbds0108/QGuard",

  qms: {
    rpcUrl: "https://rpc.testnet.qms.finance",
    chainId: 19480,
    docs: "https://docs.qms.finance/for-developers/",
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
