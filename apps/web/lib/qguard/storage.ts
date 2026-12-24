import type { Address, Hex } from "viem";
import type { AccountMove, MigrationPlan } from "qguard-sdk";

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
/** What was chosen when a version 2 account was created, to compare with the chain. Amounts as text, for JSON. */
export interface ChosenSetup {
  account: Address;
  signer: Address;
  vetoKey: Address;
  guardians: Address[];
  threshold: string;
  recoveryDelay: string;
  lossRecoveryDelay: string;
}
export interface Saved {
  accounts: Address[];
  selected: Address | null;
  tokens: Address[];
  plans: MigrationPlan[];
  sent: SentTx[];
  setups: ChosenSetup[];
  moves: AccountMove[];
}

export const EMPTY: Saved = { accounts: [], selected: null, tokens: [], plans: [], sent: [], setups: [], moves: [] };
const listeners = new Set<() => void>();
const cache = new Map<string, { text: string | null; value: Saved }>();

const stored = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
// The deployment identity is part of the key, so nothing survives a testnet reset.
const keyOf = (identity: string) => `qguard:v1:${identity}`;

/** Fields of the wrong shape are dropped one by one, so one bad field cannot stop the app. */
function clean(raw: unknown): Saved {
  const saved = (typeof raw === "object" && raw !== null ? raw : {}) as Partial<Record<keyof Saved, unknown>>;
  const list = <T,>(value: unknown, ok: (item: never) => boolean) => (Array.isArray(value) ? value.filter((item) => item && ok(item as never)) : []) as T[];
  const text = (value: unknown) => typeof value === "string";
  return {
    accounts: list(saved.accounts, text), tokens: list(saved.tokens, text),
    selected: text(saved.selected) ? (saved.selected as Address) : null,
    plans: list(saved.plans, (plan: MigrationPlan) => text(plan.id) && Array.isArray(plan.steps)),
    sent: list(saved.sent, (tx: SentTx) => text(tx.hash) && text(tx.label)),
    setups: list(saved.setups, (setup: ChosenSetup) => [setup.account, setup.signer, setup.vetoKey].every(text) && Array.isArray(setup.guardians)
      && [setup.threshold, setup.recoveryDelay, setup.lossRecoveryDelay].every((value) => text(value) && /^\d+$/.test(value))),
    moves: list(saved.moves, (move: AccountMove) => text(move.id) && text(move.source) && Array.isArray(move.batches)),
  };
}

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
    if (text) value = clean(JSON.parse(text));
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
    // Private mode or full storage: keep it for this visit. load() compares with
    // what is really stored, so that text is remembered, not the one that failed.
    cache.set(key, { text: stored(key), value });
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

export const withMove = (saved: Saved, move: AccountMove): Saved => ({
  ...saved,
  moves: saved.moves.some(({ id }) => id === move.id) ? saved.moves.map((old) => (old.id === move.id ? move : old)) : [move, ...saved.moves],
});

export const withPlan = (saved: Saved, plan: MigrationPlan): Saved => ({
  ...saved,
  plans: saved.plans.some(({ id }) => id === plan.id)
    ? saved.plans.map((existing) => (existing.id === plan.id ? plan : existing))
    : [plan, ...saved.plans],
});
