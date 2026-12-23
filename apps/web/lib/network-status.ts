"use client";

import { useSyncExternalStore } from "react";
import { site } from "./site";

export type NetworkStatus =
  | { state: "loading" }
  | { state: "live"; latest: number; finalized: number }
  | { state: "unavailable" };

const POLL_MS = 15_000;
const RETRY_MS = 60_000;
const TIMEOUT_MS = 8_000;

const initial: NetworkStatus = { state: "loading" };
let current: NetworkStatus = initial;
let timer: ReturnType<typeof setTimeout> | undefined;
let inFlight = false;
const listeners = new Set<() => void>();

function publish(next: NetworkStatus) {
  current = next;
  listeners.forEach((notify) => notify());
}

type RpcReply = { id: number; result?: unknown };

function blockNumber(reply?: RpcReply): number {
  const value = (reply?.result as { number?: string } | null)?.number;
  const parsed = value ? Number.parseInt(value, 16) : NaN;
  if (!Number.isFinite(parsed)) throw new Error("Missing block number");
  return parsed;
}

/** Read-only: chain ID plus the latest and finalized heads, in one request. */
async function readHeads(): Promise<NetworkStatus> {
  const call = (id: number, method: string, params: unknown[]) => ({
    jsonrpc: "2.0",
    id,
    method,
    params,
  });
  const response = await fetch(site.qms.rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify([
      call(1, "eth_chainId", []),
      call(2, "eth_getBlockByNumber", ["latest", false]),
      call(3, "eth_getBlockByNumber", ["finalized", false]),
    ]),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`RPC responded ${response.status}`);

  const replies = (await response.json()) as RpcReply[];
  const byId = (id: number) => replies.find((reply) => reply.id === id);
  if (Number(byId(1)?.result) !== site.qms.chainId) {
    throw new Error("Unexpected chain ID");
  }
  return {
    state: "live",
    latest: blockNumber(byId(2)),
    finalized: blockNumber(byId(3)),
  };
}

async function poll() {
  clearTimeout(timer);
  if (inFlight || listeners.size === 0 || document.hidden) return;
  inFlight = true;
  let delay = POLL_MS;
  try {
    publish(await readHeads());
  } catch {
    // Never keep showing old heads as if they were current.
    publish({ state: "unavailable" });
    delay = RETRY_MS;
  } finally {
    inFlight = false;
  }
  if (listeners.size > 0) timer = setTimeout(poll, delay);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener("visibilitychange", poll);
    void poll();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", poll);
    }
  };
}

export function useNetworkStatus(): NetworkStatus {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => initial,
  );
}
