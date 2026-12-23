import "server-only";
import { headers } from "next/headers";
import { createReader } from "./chain";
import { checkNetwork, deployment, networkProblem, type NetworkCheck } from "./deployment";
import { checkAddress, addressMessages } from "./format";
import type { Address } from "viem";

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfter?: number) {
    super(message);
  }
}

const WINDOW_MS = 60_000;
const MAX_CLIENTS = 10_000;
const hits = new Map<string, { count: number; resets: number }>();

/**
 * Per instance and per client address. The address comes from a proxy header,
 * so this protects the public RPC from accidents, not from a determined caller.
 */
async function limit(cost: number, perMinute = 60) {
  const incoming = await headers();
  const client = incoming.get("x-forwarded-for")?.split(",")[0].trim() || incoming.get("x-real-ip") || "local";
  const now = Date.now();
  if (hits.size > MAX_CLIENTS) hits.clear();
  const entry = hits.get(client);
  const current = entry && entry.resets > now ? entry : { count: 0, resets: now + WINDOW_MS };
  current.count += cost;
  hits.set(client, current);
  if (current.count > perMinute) {
    throw new ApiError(429, "Too many requests. Try again in a minute.", Math.ceil((current.resets - now) / 1000));
  }
}

export const reader = createReader();

const CHECK_MS = 30_000;
let checked: { at: number; result: Promise<NetworkCheck> } | null = null;
/**
 * After a testnet restart the manifest describes contracts that are gone, so
 * nothing may be answered from it. A good result is reused for a short while.
 */
export async function requireNetwork() {
  if (!checked || Date.now() - checked.at > CHECK_MS) checked = { at: Date.now(), result: checkNetwork(reader, deployment) };
  const { status } = await checked.result;
  if (status === "ok" || status === "not-deployed") return;
  checked = null;
  throw new ApiError(status === "unreachable" ? 502 : 503, networkProblem(status));
}

export const json = (value: unknown, init?: ResponseInit) =>
  new Response(JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v)), {
    ...init,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...init?.headers },
  });

const TIMEOUT_MS = 45_000;

/** Applies the rate limit, a deadline, and one error format to a route. */
export async function handle(cost: number, run: () => Promise<unknown>): Promise<Response> {
  await headers();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await limit(cost);
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ApiError(504, "QMS Testnet took too long to answer.")), TIMEOUT_MS);
    });
    return json(await Promise.race([run(), late]));
  } catch (error) {
    if (error instanceof ApiError) {
      return json({ error: error.message }, {
        status: error.status, headers: error.retryAfter ? { "retry-after": `${error.retryAfter}` } : undefined,
      });
    }
    console.error(error);
    return json({ error: "QMS Testnet could not be read." }, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}

export function requireAddress(value: unknown, name = "address"): Address {
  const result = checkAddress(typeof value === "string" ? value : "");
  if ("problem" in result) throw new ApiError(400, `${name}: ${addressMessages[result.problem]}`);
  return result.address;
}
