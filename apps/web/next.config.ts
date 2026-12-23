import type { NextConfig } from "next";

const RPC = "https://rpc.testnet.qms.finance";
// The landing page always shows the public testnet, also when the app points at a local chain.
// The app falls back to other public endpoints unless it is pointed at one of its own.
const own = process.env.NEXT_PUBLIC_RPC_URL && process.env.NEXT_PUBLIC_RPC_URL !== RPC;
const backups = own ? [process.env.NEXT_PUBLIC_RPC_BACKUP_URL || RPC] : ["https://qms-testnet.drpc.org", "https://testnet.qmsscan.io"];
const reads = new Set([RPC, ...backups, process.env.NEXT_PUBLIC_RPC_URL || RPC, process.env.NEXT_PUBLIC_EXPLORER_URL || "https://testnet.qmsscan.io"].map((url) => new URL(url).origin));
// Next inlines its own start-up scripts, so script-src needs 'unsafe-inline'. What the
// policy does limit: where the page may load code from, and where it may send data.
const policy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  `connect-src 'self' ${[...reads].join(" ")}${process.env.NODE_ENV === "development" ? " ws:" : ""}`,
  "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'",
].join("; ");

const nextConfig: NextConfig = {
  // End-to-end runs build beside the normal output instead of over it.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  cacheComponents: true,
  partialPrefetching: true,
  // Other sites must not be able to frame a page that asks for signatures.
  headers: async () => [
    {
      source: "/(.*)",
      headers: [
        { key: "Content-Security-Policy", value: policy },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      ],
    },
  ],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
