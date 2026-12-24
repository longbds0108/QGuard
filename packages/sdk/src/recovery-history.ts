import {
  decodeEventLog, decodeFunctionData, encodeAbiParameters, hashTypedData, isAddressEqual, keccak256,
  type Address, type ContractEventArgsFromTopics, type ContractEventName, type Hex,
} from "viem";
import type { Reader } from "./chain.ts";
import type { RecoveryDeployment } from "./deployment.ts";
import { logsOf } from "./events.ts";
import type { Explorer } from "./explorer.ts";
import { readMany, type ReadCall, type ReadResult } from "./read.ts";
import { accountAbiV2 } from "./recovery-abi.ts";
import type { RecoveryAccountState } from "./recovery-account.ts";
import { changePolicy, type PolicyChange } from "./typed-data.ts";

/** What accounts of version 2 did, and what is still open. Everything here is read from the chain. */

type EventName = ContractEventName<typeof accountAbiV2>;
/** Check `name` first; TypeScript then knows the fields of `args`. */
export type RecoveryAccountEvent = {
  [N in EventName]: {
    name: N;
    args: ContractEventArgsFromTopics<typeof accountAbiV2, N, true>;
    blockNumber: bigint;
    logIndex: number;
    transactionHash: Hex;
  };
}[EventName];

export interface RecoveryHistory {
  /** Oldest first. */
  events: RecoveryAccountEvent[];
  truncated: boolean;
  /** Says which blocks are missing, when the explorer failed or is behind. */
  problem: string | null;
}

export async function readRecoveryHistory(reader: Reader, explorer: Explorer, account: Address): Promise<RecoveryHistory> {
  const { logs, ...rest } = await logsOf(reader, explorer, account);
  const events = logs.flatMap(({ topics, data, ...place }): RecoveryAccountEvent[] => {
    try {
      const { eventName, args } = decodeEventLog({ abi: accountAbiV2, topics: topics as [Hex, ...Hex[]], data });
      return [{ name: eventName, args, ...place } as unknown as RecoveryAccountEvent];
    } catch {
      return [];
    }
  });
  return { events, ...rest };
}
const only = <N extends EventName>(history: RecoveryHistory, name: N) =>
  history.events.filter((event): event is Extract<RecoveryAccountEvent, { name: N }> => event.name === name);

const valueOf = <T>(result: ReadResult<unknown>, what: string): T => {
  if (!result.ok) throw new Error(`${what} could not be read`);
  return result.value as T;
};

// ------------------------------------------------------------------ recoveries

export type RecoveryStatus =
  | "collecting" // guardians below the threshold
  | "needs-veto-key" // guardians agreed; the veto key has not confirmed
  | "waiting" // both agreed; the delay runs
  | "ready" // anyone may execute it
  | "executed"
  | "cancelled" // refused by the veto key, or withdrawn by guardians
  | "expired"
  | "stale"; // the key, the guardians or the veto key changed since

export interface RecoveryRequest {
  id: Hex;
  status: RecoveryStatus;
  newValidator: Address;
  newConfig: Hex;
  approvedBy: Address[];
  approvals: bigint;
  /** Guardians who voted to withdraw it. */
  withdrawnBy: Address[];
  /** Unix seconds, or null. */
  approvedAt: bigint | null;
  confirmedAt: bigint | null;
  /** Unix seconds, or null while somebody still has to agree. */
  executableAt: bigint | null;
  /** True if `executableAt` counts on nobody showing life, not on the veto key's agreement. */
  byGuardiansAlone: boolean;
  expiry: bigint;
  proposedTx: Hex;
  executedTx: Hex | null;
}

const cancelBallot = (id: Hex) => keccak256(encodeAbiParameters([{ type: "string" }, { type: "bytes32" }], ["CANCEL", id]));

/** Every recovery ever asked for, newest first, as the chain has it now. */
export async function readRecoveryRequests(reader: Reader, account: RecoveryAccountState, history: RecoveryHistory): Promise<RecoveryRequest[]> {
  const proposed = only(history, "RecoveryProposed");
  if (proposed.length === 0) return [];
  const executed = new Map(only(history, "RecoveryExecuted").map(({ args, transactionHash }) => [args.proposalId, transactionHash]));
  const { number, timestamp } = await reader.getBlock({ blockTag: "latest" });
  const { address, guardians } = account;
  const read = (functionName: string, ...args: unknown[]): ReadCall => ({ address, abi: accountAbiV2, functionName, args });
  const { results } = await readMany(reader, proposed.flatMap(({ args: { proposalId: id } }) => [
    read("recoveryProposal", id), read("recoveryApprovals", id), read("recoveryExecutableAt", id),
    ...guardians.map((guardian) => read("hasApprovedRecovery", id, guardian)),
    // Votes to withdraw are kept in the same table, under a key derived from the proposal.
    ...guardians.map((guardian) => read("hasApprovedRecovery", cancelBallot(id), guardian)),
  ]), number);
  const size = 3 + 2 * guardians.length;
  const never = 2n ** 256n - 1n;
  return proposed.map(({ args: { proposalId: id }, transactionHash }, i): RecoveryRequest => {
    const [details, approvals, at, ...votes] = results.slice(i * size, (i + 1) * size);
    const p = valueOf<{
      newValidator: Address; newConfig: Hex; guardianSetVersion: bigint; keyEpoch: bigint; expiry: bigint; approvedAt: bigint; confirmedAt: bigint; closed: boolean;
    }>(details, "A recovery");
    const executableAt = valueOf<bigint>(at, "A recovery");
    const voted = (from: number) => guardians.filter((_, g) => valueOf<boolean>(votes[from + g], "A guardian's vote"));
    const status = ((): RecoveryStatus => {
      if (executed.has(id)) return "executed";
      if (p.closed) return "cancelled";
      if (p.keyEpoch !== account.keyEpoch || p.guardianSetVersion !== account.guardianSetVersion) return "stale";
      if (timestamp > p.expiry) return "expired";
      if (!p.approvedAt) return "collecting";
      if (executableAt !== never && timestamp >= executableAt) return "ready";
      return p.confirmedAt ? "waiting" : "needs-veto-key";
    })();
    return {
      id, status, newValidator: p.newValidator, newConfig: p.newConfig, approvals: valueOf<bigint>(approvals, "The approvals"), expiry: p.expiry,
      approvedBy: voted(0), withdrawnBy: voted(guardians.length), approvedAt: p.approvedAt || null, confirmedAt: p.confirmedAt || null,
      executableAt: executableAt === never ? null : executableAt, byGuardiansAlone: executableAt !== never && !p.confirmedAt,
      proposedTx: transactionHash, executedTx: executed.get(id) ?? null,
    };
  }).reverse();
}

// ----------------------------------------------------- changes that collect votes

export type PolicyChangeStatus =
  | "collecting"
  | "applied"
  | "expired"
  | "void" // another change, a new key or a recovery came first
  | "unknown"; // sent through another contract, so its content is not visible

export interface PolicyChangeRequest {
  hash: Hex;
  status: PolicyChangeStatus;
  /** What it changes and the owner's signature, taken from the first vote and checked against the hash. */
  change: PolicyChange | null;
  deadline: bigint | null;
  ownerSignature: Hex | null;
  approvedBy: Address[];
  firstTx: Hex;
}

/** The hash the owner key signs and guardians vote on. */
export const policyChangeHash = (d: RecoveryDeployment, account: RecoveryAccountState, change: PolicyChange, deadline: bigint): Hex =>
  hashTypedData(changePolicy({
    account: account.address, chainId: d.chainId, instanceId: d.instanceId, nonce: account.nonce, keyEpoch: account.keyEpoch, deadline, version: "2",
  }, change, account.guardianSetVersion));

/**
 * Policy changes that guardians have voted on, newest first. The chain keeps only
 * their hash, so the content comes from the first guardian's transaction. It is
 * shown only if it gives that hash. Changes sent by the veto key apply at once
 * and never collect votes, so they are not in this list.
 */
export async function readPolicyChanges(
  reader: Reader, d: RecoveryDeployment, account: RecoveryAccountState, history: RecoveryHistory,
): Promise<PolicyChangeRequest[]> {
  const votes = only(history, "PolicyChangeApproved");
  const hashes = [...new Set(votes.map(({ args }) => args.changeHash))];
  if (hashes.length === 0) return [];
  const applying = new Set(only(history, "GuardiansUpdated").map(({ transactionHash }) => transactionHash));
  const { timestamp } = await reader.getBlock({ blockTag: "latest" });
  const requests = await Promise.all(hashes.map(async (hash): Promise<PolicyChangeRequest> => {
    const own = votes.filter(({ args }) => args.changeHash === hash);
    const base = { hash, approvedBy: own.map(({ args }) => args.guardian), firstTx: own[0].transactionHash };
    const applied = own.some(({ transactionHash }) => applying.has(transactionHash));
    const { to, input } = await reader.getTransaction({ hash: own[0].transactionHash });
    const content = to && isAddressEqual(to, account.address) ? contentOf(input) : null;
    if (!content) return { ...base, status: applied ? "applied" : "unknown", change: null, deadline: null, ownerSignature: null };
    const current = policyChangeHash(d, account, content.change, content.deadline) === hash;
    const status = applied ? "applied" : !current ? "void" : timestamp > content.deadline ? "expired" : "collecting";
    return { ...base, status, ...content };
  }));
  return requests.reverse();
}

function contentOf(input: Hex): Pick<PolicyChangeRequest, "change" | "deadline" | "ownerSignature"> & { change: PolicyChange; deadline: bigint } | null {
  try {
    const { functionName, args } = decodeFunctionData({ abi: accountAbiV2, data: input });
    if (functionName !== "approvePolicyChange") return null;
    const [guardians, threshold, vetoKey, deadline, ownerSignature] = args;
    return { change: { guardians, threshold, vetoKey }, deadline, ownerSignature };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- freeze votes

export interface FreezeVotes {
  /** Votes count together for seven days. Older ones are already left out. */
  freeze: Address[];
  unfreeze: Address[];
}
export async function readFreezeVotes(reader: Reader, { address, guardians, blockNumber }: RecoveryAccountState): Promise<FreezeVotes> {
  const { results } = await readMany(reader, [true, false].flatMap((freeze) =>
    guardians.map((guardian): ReadCall => ({ address, abi: accountAbiV2, functionName: "hasVotedFreeze", args: [freeze, guardian] }))), blockNumber);
  const by = (from: number) => guardians.filter((_, i) => valueOf<boolean>(results[from + i], "A freeze vote"));
  return { freeze: by(0), unfreeze: by(guardians.length) };
}
