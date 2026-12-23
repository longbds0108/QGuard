import type { Address, Hex } from "viem";
import type { MigrationPlan } from "./migration";

/**
 * What this browser remembers. Public data only: addresses, plans and
 * transaction hashes. Keys and signatures are never written here.
 */
export interface SentTx {
  hash: Hex;
  label: string;
  from: Address;
  account: Address | null;
  sentAt: string;
}
export interface Saved {
  accounts: Address[];
  selected: Address | null;
  tokens: Address[];
  plans: MigrationPlan[];
  sent: SentTx[];
}

export const EMPTY: Saved = { accounts: [], selected: null, tokens: [], plans: [], sent: [] };
const listeners = new Set<() => void>();
const cache = new Map<string, { text: string | null; value: Saved }>();

// The deployment identity is part of the key, so nothing survives a testnet reset.
const keyOf = (identity: string) => `qguard:v1:${identity}`;

export function load(identity: string): Saved {
  const key = keyOf(identity);
  let text: string | null = null;
  try {
    text = localStorage.getItem(key);
  } catch {
    return cache.get(key)?.value ?? EMPTY;
  }
  const hit = cache.get(key);
  if (hit && hit.text === text) return hit.value;
  let value = EMPTY;
  try {
    if (text) value = { ...EMPTY, ...(JSON.parse(text) as Partial<Saved>) };
  } catch {
    // Unreadable data is treated as absent. The chain still has the history.
  }
  cache.set(key, { text, value });
  return value;
}

/** Always starts from what is stored now, so two tabs do not overwrite each other. */
export function update(identity: string, change: (saved: Saved) => Saved) {
  const value = change(load(identity));
  const key = keyOf(identity);
  const text = JSON.stringify(value);
  try {
    localStorage.setItem(key, text);
    cache.set(key, { text, value });
  } catch {
    // Private mode or full storage: keep it for this visit.
    cache.set(key, { text: load(identity) === EMPTY ? null : text, value });
  }
  listeners.forEach((notify) => notify());
}

export function subscribe(notify: () => void) {
  listeners.add(notify);
  window.addEventListener("storage", notify);
  return () => {
    listeners.delete(notify);
    window.removeEventListener("storage", notify);
  };
}

export const withPlan = (saved: Saved, plan: MigrationPlan): Saved => ({
  ...saved,
  plans: saved.plans.some(({ id }) => id === plan.id)
    ? saved.plans.map((existing) => (existing.id === plan.id ? plan : existing))
    : [plan, ...saved.plans],
});
