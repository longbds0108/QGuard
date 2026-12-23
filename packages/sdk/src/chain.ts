import { createPublicClient, defineChain, http, type Chain, type PublicClient } from "viem";

export const RPC_URL = "https://rpc.testnet.qms.finance";
export const EXPLORER_URL = "https://testnet.qmsscan.io";
export const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11" as const;
export const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3" as const;

/** The chain object for wallets and clients. Other URLs are for local chains and your own node. */
export const defineQmsTestnet = ({ rpcUrl = RPC_URL, explorerUrl = EXPLORER_URL } = {}): Chain & { id: 19480 } =>
  defineChain({
    id: 19480,
    name: "QMS Testnet",
    testnet: true,
    nativeCurrency: { name: "QMS", symbol: "QMS", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
    blockExplorers: { default: { name: "QMSScan", url: explorerUrl } },
    contracts: { multicall3: { address: MULTICALL3, blockCreated: 0 } },
  });
export const qmsTestnet = defineQmsTestnet();

/** A viem public client. An interface, so that declarations can name it. */
export interface Reader extends PublicClient {}

/**
 * Reads retry with backoff, which is safe. Nothing here ever sends. A dead
 * endpoint is reported after about 35 seconds.
 */
export function createReader(url = RPC_URL, limits: { retryCount?: number; timeout?: number } = {}): Reader {
  return createPublicClient({
    chain: qmsTestnet,
    transport: http(url, { retryCount: 3, retryDelay: 400, timeout: 8_000, ...limits }),
    cacheTime: 2_000,
  }) as Reader;
}
