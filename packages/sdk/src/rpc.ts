import {
  BaseError, custom, http, HttpRequestError, TimeoutError, type Chain, type CustomTransport, type Hex,
} from "viem";

/**
 * Reads from several endpoints of one network. It never sends: a wallet does
 * that, and a transaction must not go out twice because one endpoint was slow.
 *
 * The first endpoint is the main one. The others only step in while it does not
 * answer or lags behind, and only after they proved to be on the same chain.
 */
export interface RpcEndpoint {
  url: string;
  /** Answers state and history, but not finality or gas estimates. */
  limited?: boolean;
}

/**
 * Checked against QMS Testnet on 2026-12-23. The first two are run by the same
 * operator, dRPC, so both can fail together. QMSScan is run separately.
 */
export const QMS_ENDPOINTS: readonly RpcEndpoint[] = [
  { url: "https://rpc.testnet.qms.finance" },
  { url: "https://qms-testnet.drpc.org" },
  { url: "https://testnet.qmsscan.io/api/eth-rpc", limited: true },
];

export interface RpcLimits {
  /** Extra rounds over the endpoints before a read fails. */
  retryCount?: number;
  /** First wait between rounds in milliseconds. It doubles each time. */
  retryDelay?: number;
  /** For one request to one endpoint, in milliseconds. */
  timeout?: number;
  /** How long an endpoint that keeps failing is left alone, in milliseconds. It doubles up to `maxCooldown`. */
  cooldown?: number;
  maxCooldown?: number;
}

export type EndpointProblem =
  | "unreachable" | "timeout" | "rate-limited"
  | "wrong-network" // another chain ID or genesis
  | "conflict" // another block at a height that is final
  | "stale";
export interface EndpointHealth {
  url: string;
  role: "main" | "backup";
  /** Null when nothing is wrong, or nothing was asked yet. */
  problem: EndpointProblem | null;
  /** When it will be asked again, in milliseconds. Null while it is in use. */
  retryAt: number | null;
  lastAnswerAt: number | null;
  latencyMs: number | null;
  latest: bigint | null;
  finalized: bigint | null;
}
export interface RpcHealth {
  /** The endpoint that gave the last answer. */
  active: string;
  /**
   * `conflict` means two endpoints of the same network show different final
   * blocks. Then none of them can be believed.
   */
  agreement: "agree" | "conflict" | "single-source";
  endpoints: EndpointHealth[];
}

type Request = { method: string; params?: unknown };
type RawBlock = { number: Hex; hash: Hex; timestamp: Hex } | null;
type Known = { number: bigint; hash: Hex };

interface Endpoint extends EndpointHealth {
  limited: boolean;
  send: (request: Request) => Promise<unknown>;
  failures: number;
  /** When the current row of failures began. */
  failingSince: number;
  /** When it was last left alone. An answer to an earlier question does not bring it back. */
  restedAt: number;
  /** One request is finding out whether a rested endpoint works again. */
  probing: boolean;
  cooldown: number;
  verifiedAt: number;
  verifying: Promise<void> | null;
}

/** Blocks come 10 seconds apart on average, with gaps of up to 69 seconds seen. */
const LAG_BLOCKS = 6n;
const MAX_HEAD_AGE_MS = 180_000;
const VERIFY_EVERY_MS = 30_000;
const COMPARE_EVERY_MS = 60_000;
/** A comparison does not wait longer than this for a slow endpoint. */
const COMPARE_WAIT_MS = 3_000;
/** An endpoint is left alone after this many failures in a row, over at least this long. */
const FAILURE_LIMIT = 4;
const FAILURE_SPAN_MS = 2_000;
const MAX_RETRY_AFTER_MS = 60_000;

const SENDS = /^(eth_send|eth_sign|personal_|wallet_|engine_|admin_|debug_|miner_|anvil_|hardhat_|evm_)/;

export class EndpointError extends BaseError {
  constructor(readonly problem: EndpointProblem, message: string) {
    super(message, { name: "EndpointError" });
  }
}

/** What went wrong with the endpoint, or null if it answered and the answer is an error. */
function problemOf(error: unknown): EndpointProblem | null {
  if (error instanceof EndpointError) return error.problem;
  if (error instanceof TimeoutError) return "timeout";
  if (error instanceof HttpRequestError) return error.status === 429 ? "rate-limited" : "unreachable";
  const { code, message = "" } = (error ?? {}) as { code?: number; message?: string };
  if (/revert/i.test(message)) return null;
  // Asked just as a block arrives, a node can name a block whose state it does not have yet.
  if (/BlockOutOfRange|header not found|unknown block|block not found/i.test(message)) return "unreachable";
  if (code === 429 || code === -32005) return "rate-limited";
  if (code === -32603 || /temporary internal error|timeout on the free tier/i.test(message)) return "unreachable";
  return error instanceof BaseError || typeof code === "number" ? null : "unreachable";
}

function retryAfterMs(error: unknown): number | null {
  const value = error instanceof HttpRequestError ? error.headers?.get("retry-after") : null;
  if (!value) return null;
  const ms = /^\d+$/.test(value) ? Number(value) * 1_000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_RETRY_AFTER_MS) : null;
}

const within = <T,>(ms: number, work: Promise<T>): Promise<T | null> => {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<null>((done) => (timer = setTimeout(done, ms, null)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

const tagOf = ({ method, params }: Request): unknown => {
  const list: unknown[] = Array.isArray(params) ? params : [];
  if (method === "eth_getBlockByNumber") return list[0];
  return ["eth_getTransactionCount", "eth_getBalance", "eth_getCode", "eth_call"].includes(method) ? list[1] : undefined;
};

export class RpcPool {
  readonly #endpoints: Endpoint[];
  readonly #limits: Required<RpcLimits>;
  readonly #genesisHash: Hex | null;
  readonly #chainId: number;
  readonly #inFlight = new Map<string, Promise<unknown>>();
  #active: Endpoint;
  /** The highest blocks any accepted endpoint showed. */
  #latest: Known | null = null;
  #finalized: Known | null = null;
  #finalizedBlock: unknown = null;
  #compared: { at: number; result: Promise<RpcHealth["agreement"]> } | null = null;

  constructor(endpoints: readonly RpcEndpoint[], options: { chain: Chain; genesisHash: Hex | null; limits?: RpcLimits }) {
    if (endpoints.length === 0) throw new Error("At least one RPC endpoint is needed.");
    this.#limits = { retryCount: 3, retryDelay: 400, timeout: 8_000, cooldown: 10_000, maxCooldown: 120_000, ...options.limits };
    this.#genesisHash = options.genesisHash;
    this.#chainId = options.chain.id;
    this.#endpoints = endpoints.map(({ url, limited = false }, index) => {
      const { request } = http(url, { retryCount: 0, timeout: this.#limits.timeout })({ chain: options.chain });
      return {
        url, limited, role: index === 0 ? "main" : "backup", send: request as Endpoint["send"],
        problem: null, retryAt: null, lastAnswerAt: null, latencyMs: null, latest: null, finalized: null,
        failures: 0, failingSince: 0, restedAt: 0, probing: false, cooldown: this.#limits.cooldown, verifiedAt: 0, verifying: null,
      };
    });
    this.#active = this.#endpoints[0];
  }

  /** What the last answers showed. Asks nothing. */
  health(): Omit<RpcHealth, "agreement"> {
    return {
      active: this.#active.url,
      endpoints: this.#endpoints.map(({ url, role, problem, retryAt, lastAnswerAt, latencyMs, latest, finalized }) => ({
        url, role, problem, retryAt, lastAnswerAt, latencyMs, latest, finalized,
      })),
    };
  }

  /** True while only backups can answer. Reading goes on, but nothing should be sent. */
  get mainIsDown() {
    return this.#endpoints.length > 1 && this.#endpoints[0].retryAt !== null;
  }

  /** Asks every endpoint for its chain and heads, and compares their final blocks. */
  async check(): Promise<RpcHealth> {
    const agreement = await this.#compare();
    return { ...this.health(), agreement };
  }

  /** The result of the last comparison, repeated at most once a minute. */
  agreement(): Promise<RpcHealth["agreement"]> {
    if (!this.#compared || Date.now() - this.#compared.at > COMPARE_EVERY_MS) return this.#compare();
    return this.#compared.result;
  }

  request = ({ method, params = [] }: Request): Promise<unknown> => {
    if (SENDS.test(method)) {
      return Promise.reject(new Error(`This connection only reads, so it does not pass on ${method}.`));
    }
    // The same question asked twice at the same moment is sent once.
    const key = JSON.stringify([method, params]);
    const running = this.#inFlight.get(key);
    if (running) return running;
    const answer = this.#run({ method, params }).finally(() => this.#inFlight.delete(key));
    this.#inFlight.set(key, answer);
    return answer;
  };

  #candidates(request: Request): Endpoint[] {
    const tag = tagOf(request);
    // Another node may not know a transaction that is still waiting. Counting it as
    // absent could lead to a second transfer, so only the main endpoint answers this.
    if (tag === "pending") return [this.#endpoints[0]];
    const needsFull = tag === "finalized" || tag === "safe" || request.method === "eth_estimateGas";
    return this.#endpoints.filter(({ limited }) => !(limited && needsFull));
  }

  async #run(request: Request): Promise<unknown> {
    const able = this.#candidates(request);
    const startedAt = Date.now();
    let last: unknown;
    for (let round = 0; ; round++) {
      const now = Date.now();
      const ready = able.filter(({ retryAt, probing }) => retryAt === null || (retryAt <= now && !probing));
      // With nothing else left, the one that is due first gets a single try.
      const resting = ready.length === 0;
      const order = resting ? [able.reduce((a, b) => ((b.retryAt ?? 0) < (a.retryAt ?? 0) ? b : a))] : ready;
      for (const endpoint of order) {
        try {
          if (endpoint.role === "backup") await this.#admit(endpoint);
          return await this.#ask(endpoint, request);
        } catch (error) {
          if (!problemOf(error)) throw error;
          last = error;
        }
      }
      // A read that began before the endpoints were rested still gets all its rounds.
      if (round >= this.#limits.retryCount || (resting && round === 0)) throw last;
      const wait = this.#limits.retryDelay * 2 ** round;
      // The random part only adds: a limited endpoint never gets the next try early.
      await new Promise((done) => setTimeout(done, wait * (1 + Math.random() / 2)));
      if (Date.now() - startedAt > this.#limits.timeout * (this.#limits.retryCount + 1)) throw last;
    }
  }

  async #ask(endpoint: Endpoint, request: Request): Promise<unknown> {
    const startedAt = Date.now();
    const probe = endpoint.retryAt !== null;
    if (probe) endpoint.probing = true;
    try {
      const answer = await this.#accept(endpoint, request, await endpoint.send(request));
      this.#answered(endpoint, startedAt);
      this.#active = endpoint;
      return answer;
    } catch (error) {
      const problem = problemOf(error);
      if (problem) this.#failed(endpoint, problem, startedAt, retryAfterMs(error));
      else this.#answered(endpoint, startedAt);
      throw error;
    } finally {
      if (probe) endpoint.probing = false;
    }
  }

  #answered(endpoint: Endpoint, startedAt: number) {
    if (endpoint.retryAt !== null && startedAt <= endpoint.restedAt) return;
    Object.assign(endpoint, {
      problem: null, retryAt: null, failures: 0, cooldown: this.#limits.cooldown,
      lastAnswerAt: Date.now(), latencyMs: Date.now() - startedAt,
    });
  }

  #failed(endpoint: Endpoint, problem: EndpointProblem, startedAt: number, retryAfter: number | null = null) {
    const now = Date.now();
    if (endpoint.failures === 0) endpoint.failingSince = startedAt;
    endpoint.failures += 1;
    endpoint.problem = problem;
    const wrong = problem === "wrong-network" || problem === "conflict" || problem === "stale";
    const rest = wrong || problem === "timeout" || retryAfter !== null
      || (endpoint.failures >= FAILURE_LIMIT && now - endpoint.failingSince >= FAILURE_SPAN_MS);
    // Requests that fail together count once.
    if (!rest || (endpoint.retryAt !== null && endpoint.retryAt > now)) return;
    endpoint.restedAt = now;
    endpoint.retryAt = now + (retryAfter ?? endpoint.cooldown);
    endpoint.cooldown = Math.min(endpoint.cooldown * 2, this.#limits.maxCooldown);
    endpoint.verifiedAt = 0;
  }

  /** Looks at the heads in an answer before anyone may use it. */
  async #accept(endpoint: Endpoint, request: Request, answer: unknown): Promise<unknown> {
    const tag = tagOf(request);
    if (request.method !== "eth_getBlockByNumber" || (tag !== "latest" && tag !== "finalized")) return answer;
    const block = answer as RawBlock;
    if (!block?.number || !block.hash) throw new EndpointError("unreachable", "The endpoint sent no block.");
    const seen = { number: BigInt(block.number), hash: block.hash };
    endpoint[tag] = seen.number;

    const best = tag === "latest" ? this.#latest : this.#finalized;
    if (best && seen.number < best.number) {
      const behind = best.number - seen.number;
      if (behind > LAG_BLOCKS) {
        // A restarted network also starts from a low block. Then the old heads mean nothing.
        if (endpoint.role === "main" && (await this.#restarted(endpoint))) {
          this.#latest = null;
          this.#finalized = null;
          this.#finalizedBlock = null;
          return this.#accept(endpoint, request, answer);
        }
        throw new EndpointError("stale", `The endpoint is ${behind} blocks behind.`);
      }
      // Finality does not go backwards. Another node behind the same address can be a block late.
      return tag === "finalized" ? this.#finalizedBlock : answer;
    }
    if (tag === "finalized") {
      if (best && seen.number === best.number && seen.hash !== best.hash) {
        throw new EndpointError("conflict", "The endpoint shows another block at a height that is final.");
      }
      this.#finalized = seen;
      this.#finalizedBlock = answer;
    } else {
      this.#latest = seen;
      const age = Date.now() - Number(block.timestamp) * 1_000;
      if (endpoint.role === "main" && age > MAX_HEAD_AGE_MS && this.#endpoints.length > 1) {
        // Either the chain pauses, or this endpoint stopped following it. The others know.
        await this.agreement();
        if (endpoint.problem === "stale") throw new EndpointError("stale", "The endpoint stopped following the chain.");
      }
    }
    return answer;
  }

  async #restarted(endpoint: Endpoint) {
    const genesis = (await endpoint.send({ method: "eth_getBlockByNumber", params: ["0x0", false] }).catch(() => null)) as RawBlock;
    return Boolean(this.#genesisHash && genesis?.hash && genesis.hash !== this.#genesisHash);
  }

  /** A backup answers only after it showed the same chain, the same final blocks and a current head. */
  #admit(endpoint: Endpoint): Promise<void> {
    if (Date.now() - endpoint.verifiedAt < VERIFY_EVERY_MS) return Promise.resolve();
    endpoint.verifying ??= this.#verify(endpoint).finally(() => (endpoint.verifying = null));
    return endpoint.verifying;
  }

  async #verify(endpoint: Endpoint): Promise<void> {
    const startedAt = Date.now();
    const known = this.#finalized;
    const block = (tag: string) => endpoint.send({ method: "eth_getBlockByNumber", params: [tag, false] }) as Promise<RawBlock>;
    try {
      const [chainId, genesis, latest, finalized, atKnown] = await Promise.all([
        endpoint.send({ method: "eth_chainId", params: [] }) as Promise<Hex>,
        block("0x0"), block("latest"),
        endpoint.limited ? null : block("finalized"),
        known ? block(`0x${known.number.toString(16)}`) : null,
      ]);
      if (Number(chainId) !== this.#chainId || !this.#genesisHash || genesis?.hash !== this.#genesisHash) {
        throw new EndpointError("wrong-network", "The endpoint is on another network.");
      }
      if (!latest) throw new EndpointError("unreachable", "The endpoint sent no block.");
      endpoint.latest = BigInt(latest.number);
      endpoint.finalized = finalized ? BigInt(finalized.number) : null;
      if (known && atKnown && atKnown.hash !== known.hash) {
        throw new EndpointError("conflict", "The endpoint shows another block at a height that is final.");
      }
      const behind = this.#latest !== null && endpoint.latest + LAG_BLOCKS < this.#latest.number;
      if (behind || (known && !atKnown) || Date.now() - Number(latest.timestamp) * 1_000 > MAX_HEAD_AGE_MS) {
        throw new EndpointError("stale", "The endpoint is behind the chain.");
      }
      this.#answered(endpoint, startedAt);
      endpoint.verifiedAt = Date.now();
    } catch (error) {
      const failure = problemOf(error) ? error : new EndpointError("unreachable", "The endpoint could not show its chain.");
      this.#failed(endpoint, problemOf(failure)!, startedAt, retryAfterMs(failure));
      throw failure;
    }
  }

  #compare(): Promise<RpcHealth["agreement"]> {
    const result = this.#compareNow();
    this.#compared = { at: Date.now(), result };
    return result;
  }

  async #compareNow(): Promise<RpcHealth["agreement"]> {
    if (this.#endpoints.length === 1) return "single-source";
    const main = this.#endpoints[0];
    const read = (endpoint: Endpoint, tag: string) =>
      endpoint.send({ method: "eth_getBlockByNumber", params: [tag, false] }) as Promise<RawBlock>;

    const heads = await Promise.all(this.#endpoints.map(async (endpoint) => {
      const startedAt = Date.now();
      try {
        const answers = await within(COMPARE_WAIT_MS, Promise.all([
          endpoint.send({ method: "eth_chainId", params: [] }) as Promise<Hex>, read(endpoint, "0x0"), read(endpoint, "latest"),
          endpoint.limited ? null : read(endpoint, "finalized"),
        ]));
        // Too slow to take part. Its own requests decide whether it is still used.
        if (!answers) return null;
        const [chainId, genesis, latest, finalized] = answers;
        if (Number(chainId) !== this.#chainId || !genesis || (this.#genesisHash && genesis.hash !== this.#genesisHash)) {
          throw new EndpointError("wrong-network", "The endpoint is on another network.");
        }
        if (!latest) throw new EndpointError("unreachable", "The endpoint sent no block.");
        this.#answered(endpoint, startedAt);
        endpoint.latest = BigInt(latest.number);
        endpoint.finalized = finalized ? BigInt(finalized.number) : null;
        return { endpoint, latest: endpoint.latest, finalized: endpoint.finalized };
      } catch (error) {
        const problem = problemOf(error) ?? "unreachable";
        // The app must see for itself that the main endpoint is on another network, so it stays in use.
        if (endpoint === main && problem === "wrong-network") main.problem = problem;
        else this.#failed(endpoint, problem, startedAt, retryAfterMs(error));
        return null;
      }
    }));

    const reached = heads.filter((head) => head !== null);
    const newest = reached.reduce((max, { latest }) => (latest > max ? latest : max), 0n);
    const newestFinal = reached.reduce((max, { finalized }) => (finalized !== null && finalized > max ? finalized : max), 0n);
    const current = reached.filter(({ endpoint, latest, finalized }) => {
      // Finality that stands still at one endpoint only is that endpoint's fault, not the network's.
      if (latest + LAG_BLOCKS >= newest && (finalized === null || finalized + LAG_BLOCKS >= newestFinal)) return true;
      this.#failed(endpoint, "stale", Date.now());
      return false;
    });
    const finals = current.flatMap(({ finalized }) => (finalized === null ? [] : [finalized]));
    if (current.length < 2 || finals.length === 0) return "single-source";

    // The highest block every endpoint calls final must be the same one everywhere.
    const height = finals.reduce((min, n) => (n < min ? n : min));
    const blocks = await Promise.all(current.map(({ endpoint }) => within(COMPARE_WAIT_MS, read(endpoint, `0x${height.toString(16)}`)).catch(() => null)));
    const hashes = blocks.flatMap((block) => (block?.hash ? [block.hash] : []));
    if (hashes.length < 2) return "single-source";
    return new Set(hashes).size === 1 ? "agree" : "conflict";
  }
}

const pools = new WeakMap<object, RpcPool>();

/** A viem transport over a pool. */
export function poolTransport(pool: RpcPool): CustomTransport {
  // The pool retries by itself.
  return custom({ request: pool.request as never }, { key: "qguard", name: "QGuard RPC", retryCount: 0 });
}
/** Lets `rpcPoolOf` find the pool behind a client. */
export const rememberPool = (reader: object, pool: RpcPool) => void pools.set(reader, pool);
/** Null for a viem client made elsewhere. */
export const rpcPoolOf = (reader: object): RpcPool | null => pools.get(reader) ?? null;
