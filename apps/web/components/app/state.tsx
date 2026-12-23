"use client";

import { QueryClient, QueryClientProvider, useQuery, type DefaultError, type UseQueryOptions } from "@tanstack/react-query";
import { createContext, use, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { isAddressEqual, type Address, type Hex } from "viem";
import { createConfig, http, injected, useConnection, WagmiProvider } from "wagmi";
import { readAccount } from "@/lib/qguard/account";
import { createReader, qmsTestnet } from "@/lib/qguard/chain";
import { checkNetwork, deployment, identityOf, isLive } from "@/lib/qguard/deployment";
import { accountsCreatedBy, readHistory, readProposals } from "@/lib/qguard/events";
import { qmsscan, rpcExplorer } from "@/lib/qguard/explorer";
import { observeTx, readHeads, type TxObservation, type TxState } from "@/lib/qguard/finality";
import { scanAccount } from "@/lib/qguard/scanner";
import * as storage from "@/lib/qguard/storage";

export const reader = createReader();
/** Local end-to-end runs have no QMSScan, so they read every block instead. */
export const explorer = process.env.NEXT_PUBLIC_MANIFEST ? rpcExplorer(reader) : qmsscan;
/** Null until QGuard is deployed; every write needs it. */
export const live = isLive(deployment) ? deployment : null;
export const identity = identityOf(deployment);

export const wagmi = createConfig({
  chains: [qmsTestnet],
  connectors: [injected()],
  transports: { [qmsTestnet.id]: http() },
  ssr: true,
});

/** 8 to 15 seconds suits the public RPC. Tests shorten it. */
export const POLL_MS = Number(process.env.NEXT_PUBLIC_POLL_MS) || 12_000;
const MAX_POLL_MS = 120_000;
/** Slows down while the network is failing instead of hammering it. */
const poll = (query: { state: { errorUpdateCount: number; status: string } }) =>
  query.state.status === "error" ? Math.min(POLL_MS * 2 ** Math.min(query.state.errorUpdateCount, 4), MAX_POLL_MS) : POLL_MS;

export const queryClient = new QueryClient({
  // The reader already retries, with backoff.
  defaultOptions: { queries: { retry: false, staleTime: POLL_MS / 2, refetchOnWindowFocus: true } },
});

interface Shared {
  /** Address typed into the scanner; the connected wallet when empty. */
  target: Address | null;
  setTarget: (address: Address | null) => void;
}
const SharedContext = createContext<Shared | null>(null);

export function useShared() {
  const shared = use(SharedContext);
  if (!shared) throw new Error("useShared needs AppState");
  return shared;
}

export function AppState({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<Address | null>(null);
  const shared = useMemo(() => ({ target, setTarget }), [target]);
  return (
    <WagmiProvider config={wagmi}>
      <QueryClientProvider client={queryClient}>
        <SharedContext value={shared}>{children}</SharedContext>
      </QueryClientProvider>
    </WagmiProvider>
  );
}

// ------------------------------------------------------------------ hydration

const never = () => () => {};
/**
 * False while a component takes over the static HTML. Next hydrates a page after
 * its layout, so by then the wallet or a query may already hold more than the
 * HTML shows. The hooks below start from the same empty state as the server.
 */
export const useHydrated = () => useSyncExternalStore(never, () => true, () => false);

export function useRead<T, E = DefaultError>(options: UseQueryOptions<T, E>) {
  const hydrated = useHydrated();
  return useQuery<T, E>(hydrated ? options : { queryKey: ["hydrating"], queryFn: options.queryFn, enabled: false });
}

// -------------------------------------------------------------------- browser

export const useSaved = () =>
  useSyncExternalStore(storage.subscribe, () => storage.load(identity), () => storage.EMPTY);

export const save = (change: (saved: storage.Saved) => storage.Saved) => storage.update(identity, change);

export const rememberAccount = (address: Address) =>
  save((saved) => ({
    ...saved, selected: address,
    accounts: saved.accounts.some((known) => isAddressEqual(known, address)) ? saved.accounts : [...saved.accounts, address],
  }));

// --------------------------------------------------------------------- wallet

const disconnected = { address: undefined, addresses: undefined, chainId: undefined, status: "disconnected" } as const;

export function useWallet() {
  const hydrated = useHydrated();
  const connection = useConnection();
  const { address, addresses, chainId, status } = hydrated ? connection : disconnected;
  return {
    address: address ?? null,
    addresses: addresses ?? [],
    connected: status === "connected",
    busy: status === "connecting" || status === "reconnecting",
    rightChain: chainId === qmsTestnet.id,
  };
}

export const holds = (addresses: readonly Address[], address: Address | null | undefined) =>
  Boolean(address && addresses.some((own) => isAddressEqual(own, address)));

// ---------------------------------------------------------------------- chain

export const useNetwork = () =>
  useRead({ queryKey: ["network", identity], queryFn: () => checkNetwork(reader, deployment), refetchInterval: 60_000 });

export const useHeads = () => useRead({ queryKey: ["heads"], queryFn: () => readHeads(reader), refetchInterval: poll });

/** Null when writing is allowed, otherwise why it is not. */
export function useWriteBlock(): string | null {
  const network = useNetwork();
  const { connected, rightChain } = useWallet();
  if (!live) return "QGuard is not deployed on QMS Testnet yet, so nothing can be sent.";
  if (network.data && network.data.status !== "ok") return networkProblem(network.data.status);
  if (!network.data) return "Checking the network.";
  if (!connected) return "Connect a wallet first.";
  if (!rightChain) return "Switch your wallet to QMS Testnet first.";
  return null;
}

export const networkProblem = (status: string) =>
  ({
    "not-deployed": "QGuard is not deployed on QMS Testnet yet. You can scan accounts, but creating an account and moving assets are not available.",
    "wrong-chain": "The RPC endpoint answers for a different chain. Sending is off.",
    "genesis-mismatch": "QMS Testnet was restarted, so the saved QGuard deployment no longer exists. Sending is off until it is deployed again.",
    "code-mismatch": "A QGuard contract does not have the expected code. Sending is off.",
    unreachable: "QMS Testnet is not answering. Data may be out of date, and sending is off.",
  })[status] ?? "The network could not be checked. Sending is off.";

export function useScan(address: Address | null) {
  const { tokens } = useSaved();
  return useRead({
    queryKey: ["scan", identity, address, tokens],
    queryFn: () => scanAccount({ reader, explorer, deployment, address: address!, extraTokens: tokens }),
    enabled: address !== null,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
}

/** `data` is null when the address holds no QGuard account. */
export const useAccountState = (address: Address | null) =>
  useRead({
    queryKey: ["account", identity, address],
    queryFn: () => readAccount(reader, live!, address!),
    enabled: live !== null && address !== null,
    refetchInterval: poll,
  });

export const useHistory = (address: Address | null) =>
  useRead({
    queryKey: ["history", identity, address],
    queryFn: () => readHistory(reader, explorer, address!),
    enabled: live !== null && address !== null,
    refetchInterval: POLL_MS * 2,
  });

export function useProposals(address: Address | null) {
  const account = useAccountState(address);
  const history = useHistory(address);
  const state = account.data;
  const events = history.data;
  return useRead({
    queryKey: [
      "proposals", identity, address, `${state?.keyEpoch}:${state?.guardianSetVersion}`, events?.events.length ?? 0,
    ],
    queryFn: () => readProposals(reader, state!, events!),
    enabled: Boolean(state && events),
    refetchInterval: poll,
    placeholderData: (previous) => previous,
  });
}

/** Accounts saved here, plus those the connected wallet created. */
export function useAccounts() {
  const saved = useSaved();
  const { address } = useWallet();
  const created = useRead({
    queryKey: ["created", identity, address],
    queryFn: () => accountsCreatedBy(reader, explorer, live!, address!),
    enabled: live !== null && address !== null,
    staleTime: 60_000,
  });
  const accounts = [...new Set([...saved.accounts, ...(created.data ?? [])])];
  const selected = saved.selected && accounts.includes(saved.selected) ? saved.selected : (accounts[0] ?? null);
  return { accounts, selected };
}

const settledStates: TxState[] = ["FINALIZED_SUCCESS", "FINALIZED_REVERTED"];
/** One definition, so a table of transactions and a single one share the same reads. */
export const observationQuery = (hash: Hex | null) => ({
  queryKey: ["tx", hash],
  queryFn: () => observeTx(reader, hash!),
  enabled: hash !== null,
  refetchInterval: (query: { state: { data?: TxObservation } }) =>
    query.state.data && settledStates.includes(query.state.data.state) ? POLL_MS * 5 : POLL_MS,
});
export const useObservation = (hash: Hex | null) => useRead(observationQuery(hash));

/** Everything an account shows, read again. Called when a transaction lands. */
export const refreshAll = () => queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== "tx" });
