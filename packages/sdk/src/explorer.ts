import { getAddress, isAddressEqual, pad, parseAbiItem, type Address, type Hex } from "viem";
import { EXPLORER_URL, type Reader } from "./chain.ts";

/** The public RPC answers log queries for at most 100 blocks at a time. */
export const RECENT_BLOCKS = 90n;
export const recentStart = (latest: bigint) => (latest > RECENT_BLOCKS ? latest - RECENT_BLOCKS : 0n);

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
  /** The newest block the explorer has indexed. */
  indexedTo(): Promise<bigint>;
  /** Every event a contract emitted, oldest first, optionally by its first two topics. */
  logsOf(contract: Address, topics?: { topic0?: Hex; topic2?: Hex }): Promise<{ logs: RawLog[]; truncated: boolean }>;
}
export interface RawLog {
  topics: [Hex, ...Hex[]] | [];
  data: Hex;
  blockNumber: bigint;
  logIndex: number;
  transactionHash: Hex;
}

type Get = (path: string) => Promise<unknown>;
const getter = (base: string): Get => async (path) => {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`${base}${path}`, {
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
};

/** QMSScan reports a failed query as HTTP 200 with a null result, which must not read as "none". */
async function getLogs<T>(get: Get, query: URLSearchParams): Promise<T[]> {
  const body = (await get(`/api?${query}`)) as { result?: T[] | null; message?: string } | null;
  if (!Array.isArray(body?.result)) throw new Error(`QMSScan could not list events: ${body?.message ?? "no answer"}`);
  return body.result;
}

interface RawToken {
  token: { address_hash: string; symbol: string | null; name: string | null; decimals: string | null; type: string };
}

/** QMSScan, a Blockscout explorer. */
export function createQmsscan(url: string = EXPLORER_URL): Explorer {
  const get = getter(url.replace(/\/$/, ""));
  return {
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
      const logs = await getLogs<{ address: string; topics: (string | null)[] }>(get, query);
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
    async indexedTo() {
      const body = (await get("/api?module=block&action=eth_block_number")) as { result?: string } | null;
      if (!body?.result) throw new Error("QMSScan did not say how far it has indexed");
      return BigInt(body.result);
    },
    async nftCount(address) {
      const body = (await get(`/api/v2/addresses/${address}/nft?type=ERC-721%2CERC-1155`)) as {
        items: unknown[]; next_page_params: unknown;
      } | null;
      return { count: body?.items.length ?? 0, more: Boolean(body?.next_page_params) };
    },
    async logsOf(contract, { topic0, topic2 } = {}) {
      const query = new URLSearchParams({
        module: "logs", action: "getLogs", fromBlock: "0", toBlock: "latest", address: contract,
        ...(topic0 && { topic0 }), ...(topic2 && { topic2, topic0_2_opr: "and" }),
      });
      const rows = await getLogs<{ topics: (Hex | null)[]; data: Hex; blockNumber: Hex; logIndex: Hex; transactionHash: Hex }>(get, query);
      const logs = rows.map((log) => ({
        topics: log.topics.filter((topic) => topic !== null) as RawLog["topics"],
        data: log.data,
        blockNumber: BigInt(log.blockNumber),
        logIndex: Number(log.logIndex),
        transactionHash: log.transactionHash,
      }));
      return { logs, truncated: logs.length >= LOG_LIMIT };
    },
  };
}

const APPROVAL_EVENT = parseAbiItem("event Approval(address indexed owner, address indexed spender, uint256 value)");

/** The same questions answered by an RPC alone. Only for local chains, where every block can be read. */
export const rpcExplorer = (reader: Reader): Explorer => ({
  tokensOf: async () => [],
  approvalsOf: async (owner) => ({ pairs: await rpcApprovals(reader, owner, 0n), truncated: false }),
  indexedTo: () => reader.getBlockNumber({ cacheTime: 0 }),
  async outboundTx(address) {
    const latest = await reader.getBlockNumber({ cacheTime: 0 });
    for (let number = latest; number > 0n; number--) {
      const { transactions } = await reader.getBlock({ blockNumber: number, includeTransactions: true });
      const own = transactions.find(({ from }) => isAddressEqual(from, address));
      if (own) return own.hash;
    }
    return null;
  },
  nftCount: async () => ({ count: 0, more: false }),
  logsOf: async (contract, topics) => ({ logs: await rpcLogs(reader, contract, 0n, topics), truncated: false }),
});

/** Token and spender pairs this owner approved since a block. */
export async function rpcApprovals(reader: Reader, owner: Address, fromBlock: bigint) {
  const logs = await reader.getLogs({ event: APPROVAL_EVENT, args: { owner }, fromBlock, strict: true });
  return [...new Map(logs.map(({ address, args }) => {
    const pair = { token: getAddress(address), spender: args.spender };
    return [`${pair.token}:${pair.spender}`, pair];
  })).values()];
}

export async function rpcLogs(
  reader: Reader, address: Address, fromBlock: bigint, { topic0, topic2 }: { topic0?: Hex; topic2?: Hex } = {},
): Promise<RawLog[]> {
  const logs = await reader.getLogs({ address, fromBlock });
  return logs
    .filter(({ topics }) => (!topic0 || topics[0] === topic0) && (!topic2 || topics[2] === topic2))
    .map(({ topics, data, blockNumber, logIndex, transactionHash }) => ({ topics, data, blockNumber, logIndex, transactionHash }));
}
