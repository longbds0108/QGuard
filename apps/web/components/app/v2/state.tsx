"use client";

import { useSyncExternalStore } from "react";
import { isAddressEqual, type Address } from "viem";
import {
  accountsCreatedBy, checkNetwork, identifyAccount, identityOf, networkProblem, QGuardError, readFreezeVotes, readPolicyChanges, readRecoveryAccount,
  readRecoveryHistory, readRecoveryRequests, readStateFinality, recoveryOperations, type AccountState, type KnownDeployment, type RecoveryAccountSetup,
  type RecoveryAccountState,
} from "qguard-sdk";
import { recoveryDeployment } from "@/lib/qguard/config";
import * as storage from "@/lib/qguard/storage";
import { explorer, live, POLL_MS, reader, useRead, useWallet, useWriteBlock } from "../state";

/** Null on the public site: the contracts are a prototype and not deployed. Every write needs it. */
export const recovery = recoveryDeployment;
/** Its own place in the browser's storage, so accounts of the two versions never mix. */
export const v2Identity = recovery ? identityOf(recovery) : "v2:none";
const known: KnownDeployment[] = [live, recovery].filter((d) => d !== null);

// -------------------------------------------------------------------- browser

export const useSavedV2 = () =>
  useSyncExternalStore(storage.subscribe, () => storage.load(v2Identity), () => storage.EMPTY);
export const saveV2 = (change: (saved: storage.Saved) => storage.Saved) => storage.update(v2Identity, change);
export const rememberV2 = (address: Address) =>
  saveV2((saved) => ({
    ...saved, selected: address,
    accounts: saved.accounts.some((other) => isAddressEqual(other, address)) ? saved.accounts : [...saved.accounts, address],
  }));

const setupOf = (chosen: storage.ChosenSetup): RecoveryAccountSetup => ({
  signer: chosen.signer, vetoKey: chosen.vetoKey, guardians: chosen.guardians, threshold: BigInt(chosen.threshold),
  recoveryDelay: BigInt(chosen.recoveryDelay), lossRecoveryDelay: BigInt(chosen.lossRecoveryDelay),
});
export const rememberSetup = (account: Address, setup: RecoveryAccountSetup) =>
  saveV2((saved) => ({
    ...saved,
    setups: [
      {
        account, signer: setup.signer, vetoKey: setup.vetoKey, guardians: [...setup.guardians], threshold: setup.threshold.toString(),
        recoveryDelay: setup.recoveryDelay.toString(), lossRecoveryDelay: setup.lossRecoveryDelay.toString(),
      },
      ...saved.setups.filter((other) => !isAddressEqual(other.account, account)),
    ].slice(0, 20),
  }));
/** What was chosen in this browser when the account was created, or null if it was made elsewhere. */
export function useChosenSetup(account: Address | null): RecoveryAccountSetup | null {
  const chosen = useSavedV2().setups.find((other) => account && isAddressEqual(other.account, account));
  return chosen ? setupOf(chosen) : null;
}

// ---------------------------------------------------------------------- chain

/** Null when writing to version 2 accounts is allowed, otherwise why it is not. */
export function useV2Block(): string | null {
  const base = useWriteBlock();
  const network = useRead({
    queryKey: ["network", v2Identity], queryFn: () => checkNetwork(reader, recovery!), enabled: recovery !== null, refetchInterval: 60_000,
  });
  if (!recovery) return "Recovery V2 is not deployed on QMS Testnet, so nothing can be sent.";
  if (base) return base;
  if (!network.data) return "Checking the contracts.";
  return network.data.status === "ok" ? null : networkProblem(network.data.status);
}

/** Version 1, version 2 or neither, from the code on chain. */
export const useIdentity = (address: Address | null) =>
  useRead({
    queryKey: ["identity", v2Identity, address], queryFn: () => identifyAccount(reader, known, address!),
    enabled: address !== null && known.length > 0, refetchInterval: ({ state }) => (state.data?.status === "recognized" ? false : POLL_MS),
  });

/** `data` is null when there is no version 2 account at the address. */
export const useRecoveryAccount = (address: Address | null) =>
  useRead({
    queryKey: ["v2-account", v2Identity, address],
    queryFn: () => readRecoveryAccount(reader, recovery!, address!).catch((error) => {
      if (error instanceof QGuardError && error.code === "NOT_A_QGUARD_ACCOUNT") return null;
      throw error;
    }),
    enabled: recovery !== null && address !== null, refetchInterval: POLL_MS,
  });

export const useRecoveryHistory = (address: Address | null) =>
  useRead({
    queryKey: ["v2-history", v2Identity, address], queryFn: () => readRecoveryHistory(reader, explorer, address!),
    enabled: recovery !== null && address !== null, refetchInterval: POLL_MS * 2,
  });

/** Changes when the account does, so what is derived from it is read again. */
const versionKey = (account: RecoveryAccountState) => `${account.keyEpoch}:${account.guardianSetVersion}:${account.freeze}`;

/** `data.requests` newest first. `problem` says which blocks could not be searched. */
export function useRecoveryRequests(account: RecoveryAccountState) {
  const history = useRecoveryHistory(account.address);
  const query = useRead({
    queryKey: ["v2-requests", v2Identity, account.address, versionKey(account), history.data?.events.length ?? 0],
    queryFn: () => readRecoveryRequests(reader, account, history.data!), enabled: Boolean(history.data), refetchInterval: POLL_MS,
    placeholderData: (previous) => previous,
  });
  return { history, query };
}
export function usePolicyChanges(account: RecoveryAccountState) {
  const history = useRecoveryHistory(account.address);
  const query = useRead({
    queryKey: ["v2-changes", v2Identity, account.address, versionKey(account), history.data?.events.length ?? 0],
    queryFn: () => readPolicyChanges(reader, recovery!, account, history.data!), enabled: Boolean(history.data), refetchInterval: POLL_MS * 2,
    placeholderData: (previous) => previous,
  });
  return { history, query };
}
export const useFreezeVotes = (account: RecoveryAccountState) =>
  useRead({
    queryKey: ["v2-votes", v2Identity, account.address, account.blockNumber.toString()], queryFn: () => readFreezeVotes(reader, account),
    placeholderData: (previous) => previous,
  });

/** Whether the key, the guardians and the freeze shown are already final. */
export const useStateFinality = (account: AccountState) =>
  useRead({
    queryKey: ["state-finality", account.address, account.blockNumber.toString()], queryFn: () => readStateFinality(reader, account),
    placeholderData: (previous) => previous,
  });

export function useV2Accounts() {
  const saved = useSavedV2();
  const { address } = useWallet();
  const created = useRead({
    queryKey: ["created", v2Identity, address], queryFn: () => accountsCreatedBy(reader, explorer, recovery!, address!),
    enabled: recovery !== null && address !== null, staleTime: 60_000,
  });
  const accounts = [...new Set([...saved.accounts, ...(created.data ?? [])])];
  return { accounts, selected: saved.selected && accounts.includes(saved.selected) ? saved.selected : (accounts[0] ?? null) };
}

/** Reads the account and the chain's clock again right before something is signed. */
export async function freshContext(account: RecoveryAccountState) {
  const state = await readRecoveryAccount(reader, recovery!, account.address);
  return { state, context: await recoveryOperations.signingContext(reader, recovery!, state) };
}
