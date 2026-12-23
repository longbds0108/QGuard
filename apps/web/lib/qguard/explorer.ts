import { getAddress, pad, type Address, type Hex } from "viem";
import { explorerUrl } from "./chain";

const APPROVAL = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
/** Blockscout returns at most this many logs per request. */
export const LOG_LIMIT = 1000;

export interface ExplorerToken {
  address: Address;
  symbol: string | null;
  name: string | null;
  decimals: number | null;
}
export interface Explorer {
  /** ERC-20 contracts the explorer has indexed for this holder. */
  tokensOf(address: Address): Promise<ExplorerToken[]>;
  approvalsOf(owner: Address): Promise<{ pairs: { token: Address; spender: Address }[]; truncated: boolean }>;
  /** A transaction sent by this address, newest page only. */
  outboundTx(address: Address): Promise<Hex | null>;
  nftCount(address: Address): Promise<{ count: number; more: boolean }>;
}

async function get(path: string): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`${explorerUrl}${path}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) return response.json();
    if (response.status === 404) return null;
    if (attempt >= 2 || (response.status !== 429 && response.status < 500)) {
      throw new Error(`QMSScan answered ${response.status}`);
    }
    await new Promise((done) => setTimeout(done, 600 * 2 ** attempt + Math.random() * 300));
  }
}

interface RawToken {
  token: { address_hash: string; symbol: string | null; name: string | null; decimals: string | null; type: string };
}

export const qmsscan: Explorer = {
  async tokensOf(address) {
    const rows = ((await get(`/api/v2/addresses/${address}/token-balances`)) ?? []) as RawToken[];
    return rows
      .filter(({ token }) => token.type === "ERC-20")
      .map(({ token }) => ({
        address: getAddress(token.address_hash),
        symbol: token.symbol,
        name: token.name,
        decimals: token.decimals === null ? null : Number(token.decimals),
      }));
  },
  async approvalsOf(owner) {
    const query = new URLSearchParams({
      module: "logs", action: "getLogs", fromBlock: "0", toBlock: "latest",
      topic0: APPROVAL, topic1: pad(owner.toLowerCase() as Hex), topic0_1_opr: "and",
    });
    const body = (await get(`/api?${query}`)) as { result: { address: string; topics: (string | null)[] }[] | null } | null;
    const logs = body?.result ?? [];
    const pairs = new Map<string, { token: Address; spender: Address }>();
    for (const { address, topics } of logs) {
      // ERC-721 uses the same event with a fourth topic.
      if (!topics[2] || topics[3]) continue;
      const pair = { token: getAddress(address), spender: getAddress(`0x${topics[2].slice(26)}`) };
      pairs.set(`${pair.token}:${pair.spender}`, pair);
    }
    return { pairs: [...pairs.values()], truncated: logs.length >= LOG_LIMIT };
  },
  async outboundTx(address) {
    const body = (await get(`/api/v2/addresses/${address}/transactions?filter=from`)) as {
      items: { hash: Hex; from: { hash: string } }[];
    } | null;
    const own = body?.items.find(({ from }) => from.hash.toLowerCase() === address.toLowerCase());
    return own?.hash ?? null;
  },
  async nftCount(address) {
    const body = (await get(`/api/v2/addresses/${address}/nft?type=ERC-721%2CERC-1155`)) as {
      items: unknown[]; next_page_params: unknown;
    } | null;
    return { count: body?.items.length ?? 0, more: Boolean(body?.next_page_params) };
  },
};
