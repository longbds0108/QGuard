import { createPublicClient, defineChain, type Chain, type Hex, type PublicClient } from "viem";
import { manifest } from "./manifest.ts";
import { poolTransport, QMS_ENDPOINTS, rememberPool, RpcPool, type RpcEndpoint, type RpcLimits } from "./rpc.ts";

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
 * A client that only reads. Without a URL it uses the known QMS endpoints and
 * moves on to the next when one fails; with a URL it uses that one alone.
 * Backups must show `genesisHash` before they are used.
 */
export function createReader(
  source: string | readonly RpcEndpoint[] = QMS_ENDPOINTS, limits: RpcLimits & { genesisHash?: Hex } = {},
): Reader {
  const { genesisHash = manifest.genesisHash, ...rest } = limits;
  const pool = new RpcPool(typeof source === "string" ? [{ url: source }] : source, { chain: qmsTestnet, genesisHash, limits: rest });
  const reader = createPublicClient({ chain: qmsTestnet, transport: poolTransport(pool), cacheTime: 2_000 }) as Reader;
  rememberPool(reader, pool);
  return reader;
}
