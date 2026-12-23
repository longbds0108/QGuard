import { createPublicClient, defineChain, http, type PublicClient } from "viem";

const rpcUrl = process.env.NEXT_PUBLIC_RPC_URL || "https://rpc.testnet.qms.finance";
export const explorerUrl = (
  process.env.NEXT_PUBLIC_EXPLORER_URL || "https://testnet.qmsscan.io"
).replace(/\/$/, "");

export const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11" as const;
export const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3" as const;

/** The one chain object used by the wallet, the reader and the API routes. */
export const qmsTestnet = defineChain({
  id: 19480,
  name: "QMS Testnet",
  testnet: true,
  nativeCurrency: { name: "QMS", symbol: "QMS", decimals: 18 },
  rpcUrls: { default: { http: [rpcUrl] } },
  blockExplorers: { default: { name: "QMSScan", url: explorerUrl } },
  contracts: { multicall3: { address: MULTICALL3, blockCreated: 0 } },
});

export type Reader = PublicClient;

/**
 * Reads retry with backoff, which is safe. Nothing here ever sends. A dead
 * endpoint is reported after about 35 seconds.
 */
export function createReader(url = rpcUrl, limits: { retryCount?: number; timeout?: number } = {}): Reader {
  return createPublicClient({
    chain: qmsTestnet,
    transport: http(url, { retryCount: 3, retryDelay: 400, timeout: 8_000, ...limits }),
    cacheTime: 2_000,
  }) as Reader;
}

export const explorerLink = {
  tx: (hash: string) => `${explorerUrl}/tx/${hash}`,
  address: (address: string) => `${explorerUrl}/address/${address}`,
  block: (number: string | bigint) => `${explorerUrl}/block/${number}`,
};
