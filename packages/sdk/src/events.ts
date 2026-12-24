import { decodeEventLog, pad, toEventSelector, type Address, type Hex } from "viem";
import { accountAbi, factoryAbi } from "./abi.ts";
import type { Reader } from "./chain.ts";
import type { LiveDeployment, RecoveryDeployment } from "./deployment.ts";
import { recentStart, rpcLogs, type Explorer, type RawLog } from "./explorer.ts";
import { readMany, type ReadCall } from "./read.ts";

/**
 * Explorer history plus the newest blocks from the RPC, so an event shows up
 * before QMSScan has indexed it.
 */
export async function logsOf(reader: Reader, explorer: Explorer, contract: Address, topics?: { topic0?: Hex; topic2?: Hex }) {
  const latest = await reader.getBlockNumber({ cacheTime: 0 });
  const recentFrom = recentStart(latest);
  const [history, indexed, recent] = await Promise.all([
    explorer.logsOf(contract, topics).then(
      (value) => ({ ...value, failed: false }),
      () => ({ logs: [] as RawLog[], truncated: false, failed: true }),
    ),
    explorer.indexedTo().catch(() => null),
    rpcLogs(reader, contract, recentFrom, topics),
  ]);
  const unique = new Map([...history.logs, ...recent].map((log) => [`${log.transactionHash}:${log.logIndex}`, log]));
  const logs = [...unique.values()].sort((a, b) =>
    a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1,
  );
  const problem = history.failed
    ? `QMSScan did not answer. Only blocks from ${recentFrom} on were read.`
    : indexed === null
      ? "QMSScan did not say how far it has indexed, so some events may be missing."
      : indexed + 1n < recentFrom
        ? `QMSScan is behind. Blocks ${indexed + 1n} to ${recentFrom - 1n} were not read.`
        : null;
  return { logs, truncated: history.truncated, problem };
}

export interface AccountEvent {
  name: string;
  args: Record<string, unknown>;
  blockNumber: bigint;
  logIndex: number;
  transactionHash: Hex;
}
export interface AccountHistory {
  events: AccountEvent[];
  truncated: boolean;
  /** Says which blocks are missing, when QMSScan failed or is behind. */
  problem: string | null;
}

export async function readHistory(reader: Reader, explorer: Explorer, account: Address): Promise<AccountHistory> {
  const { logs, ...rest } = await logsOf(reader, explorer, account);
  const events = logs.flatMap(({ topics, data, ...place }): AccountEvent[] => {
    try {
      const { eventName, args } = decodeEventLog({ abi: accountAbi, topics: topics as [Hex, ...Hex[]], data });
      return [{ name: eventName, args: args as unknown as Record<string, unknown>, ...place }];
    } catch {
      return [];
    }
  });
  return { events, ...rest };
}

/** Accounts this wallet created through the factory. */
export async function accountsCreatedBy(reader: Reader, explorer: Explorer, d: LiveDeployment | RecoveryDeployment, creator: Address): Promise<Address[]> {
  const created = factoryAbi.find((item) => item.type === "event" && item.name === "AccountCreated")!;
  const { logs } = await logsOf(reader, explorer, d.contracts.factory.address, {
    topic0: toEventSelector(created as never), topic2: pad(creator.toLowerCase() as Hex),
  });
  return logs.map(({ topics, data }) => {
    const { args } = decodeEventLog({ abi: factoryAbi, eventName: "AccountCreated", topics: topics as [Hex, ...Hex[]], data });
    return args.account;
  });
}

export type ProposalStatus = "collecting" | "waiting" | "ready" | "executed" | "cancelled" | "expired" | "stale";

export interface Proposal {
  id: Hex;
  newValidator: Address;
  newConfig: Hex;
  approvals: bigint;
  approvedBy: Address[];
  executeAfter: bigint;
  expiry: bigint;
  proposedTx: Hex;
  status: ProposalStatus;
}

export async function readProposals(
  reader: Reader,
  account: { address: Address; keyEpoch: bigint; guardianSetVersion: bigint; guardians: readonly Address[] },
  history: AccountHistory,
): Promise<Proposal[]> {
  const proposed = history.events.filter(({ name }) => name === "RecoveryProposed");
  const executed = new Set(history.events.filter(({ name }) => name === "RecoveryExecuted").map(({ args }) => args.proposalId));
  const { number, timestamp } = await reader.getBlock({ blockTag: "latest" });
  const { address, guardians } = account;
  const perProposal = 2 + guardians.length;
  const { results } = await readMany(
    reader,
    proposed.flatMap(({ args: { proposalId } }): ReadCall[] => [
      { address, abi: accountAbi, functionName: "recoveryProposal", args: [proposalId] },
      { address, abi: accountAbi, functionName: "recoveryApprovals", args: [proposalId] },
      ...guardians.map((guardian) => ({ address, abi: accountAbi, functionName: "hasApprovedRecovery", args: [proposalId, guardian] })),
    ]),
    number,
  );
  return proposed
    .map(({ args, transactionHash }, i): Proposal => {
      const [details, approvals, ...votes] = results.slice(i * perProposal, (i + 1) * perProposal);
      if (!details.ok || !approvals.ok) throw new Error("A recovery proposal could not be read");
      const p = details.value as {
        newValidator: Address; newConfig: Hex; guardianSetVersion: bigint; keyEpoch: bigint;
        expiry: bigint; executeAfter: bigint; closed: boolean;
      };
      const id = args.proposalId as Hex;
      const status: ProposalStatus = executed.has(id)
        ? "executed"
        : p.closed
          ? "cancelled"
          : p.keyEpoch !== account.keyEpoch || p.guardianSetVersion !== account.guardianSetVersion
            ? "stale"
            : timestamp > p.expiry
              ? "expired"
              : p.executeAfter === 0n
                ? "collecting"
                : timestamp < p.executeAfter
                  ? "waiting"
                  : "ready";
      return {
        id, status, newValidator: p.newValidator, newConfig: p.newConfig, executeAfter: p.executeAfter, expiry: p.expiry,
        approvals: approvals.value as bigint, proposedTx: transactionHash,
        approvedBy: guardians.filter((_, g) => votes[g].ok && (votes[g] as { value: unknown }).value === true),
      };
    })
    .reverse();
}
