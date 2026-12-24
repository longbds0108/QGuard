import { erc20Abi, type Address, type Hex } from "viem";
import { isMoveVerified, unmoved, type AccountMove, type BatchStatus } from "./account-move.ts";
import type { Reader } from "./chain.ts";
import type { RecoveryDeployment } from "./deployment.ts";
import { formatAmount } from "./format.ts";
import type { PlanAsset } from "./migration.ts";
import { readMany } from "./read.ts";
import { readRecoveryAccount, type RecoveryAccountState } from "./recovery-account.ts";

/** What is where after a move, read at one final block. A balance that cannot be read is null, never zero. */
export interface MoveBalances {
  block: { number: string; hash: Hex };
  assets: { asset: PlanAsset; planned: string; source: string | null; destination: string | null }[];
}

export async function readMoveBalances(reader: Reader, move: AccountMove): Promise<MoveBalances> {
  const block = await reader.getBlock({ blockTag: "finalized" });
  const planned = new Map<string, { asset: PlanAsset; amount: bigint }>();
  for (const { status, items } of move.batches) {
    if (status === "superseded") continue;
    for (const { asset, amount } of items) {
      const key = asset.token?.toLowerCase() ?? "native";
      planned.set(key, { asset, amount: (planned.get(key)?.amount ?? 0n) + BigInt(amount) });
    }
  }
  // Batches that never ran count with nothing planned, so that what is left behind still shows.
  for (const { asset } of unmoved(move)) {
    const key = asset.token?.toLowerCase() ?? "native";
    if (!planned.has(key)) planned.set(key, { asset, amount: 0n });
  }
  const list = [...planned.values()];
  const tokens = list.filter(({ asset }) => asset.kind === "erc20");
  const { results } = await readMany(reader, tokens.flatMap(({ asset }) => [move.source, move.destination].map((who) => (
    { address: asset.token!, abi: erc20Abi, functionName: "balanceOf", args: [who] }))), block.number);
  const native = async (address: Address) => reader.getBalance({ address, blockNumber: block.number }).then(String, () => null);
  const held = async (asset: PlanAsset, side: 0 | 1) => {
    if (asset.kind === "native") return native(side ? move.destination : move.source);
    const result = results[tokens.findIndex((token) => token.asset === asset) * 2 + side];
    return result.ok ? String(result.value) : null;
  };
  return {
    block: { number: block.number.toString(), hash: block.hash },
    assets: await Promise.all(list.map(async ({ asset, amount }) => (
      { asset, planned: amount.toString(), source: await held(asset, 0), destination: await held(asset, 1) }))),
  };
}

export interface MoveReport {
  schemaVersion: "1.0";
  kind: "qguard-account-move";
  createdAt: string;
  chainId: number;
  genesisHash: Hex;
  source: Address;
  destination: Address;
  /**
   * VERIFIED: every batch is final and every amount arrived. INCOMPLETE: something did not
   * move, or arrived in another amount. OPEN: something can still run or could not be read.
   */
  status: "VERIFIED" | "INCOMPLETE" | "OPEN";
  /** Planned, but not at the destination. */
  missing: { asset: string; amount: string; reason: string }[];
  batches: { nonce: string; status: BatchStatus; detail: string; txHash: Hex | null; items: { asset: string; amount: string }[] }[];
  balances: { asset: string; source: string; destination: string }[] | null;
  balancesAtBlock: string | null;
  destinationAccount: { owner: Address | null; vetoKey: Address; guardians: readonly Address[]; threshold: string; freeze: string } | null;
  notChecked: string[];
  notice: string;
}

/** Says VERIFIED only if every planned asset arrived. Pass null for what could not be read. */
export function buildMoveReport({ move, balances, account }: {
  move: AccountMove; balances: MoveBalances | null; account: RecoveryAccountState | null;
}): MoveReport {
  const text = (asset: PlanAsset, amount: string) => formatAmount(BigInt(amount), asset.decimals, asset.decimals);
  const missing = move.batches.filter(({ status }) => status !== "verified").flatMap(({ status, detail, items }) =>
    items.map(({ asset, amount }) => ({ asset: asset.symbol, amount: text(asset, amount), reason: detail || status })));
  const ended = move.batches.every(({ status }) => ["verified", "superseded", "failed"].includes(status));
  return {
    schemaVersion: "1.0", kind: "qguard-account-move", createdAt: new Date().toISOString(), chainId: move.chainId, genesisHash: move.genesisHash,
    source: move.source, destination: move.destination,
    status: isMoveVerified(move) ? "VERIFIED" : ended ? "INCOMPLETE" : "OPEN",
    missing,
    batches: move.batches.map(({ nonce, status, detail, txHash, items }) => (
      { nonce, status, detail, txHash: txHash ?? null, items: items.map(({ asset, amount }) => ({ asset: asset.symbol, amount: text(asset, amount) })) })),
    balances: balances && balances.assets.map(({ asset, source, destination }) => (
      { asset: asset.symbol, source: source === null ? "unknown" : text(asset, source), destination: destination === null ? "unknown" : text(asset, destination) })),
    balancesAtBlock: balances?.block.number ?? null,
    destinationAccount: account && {
      owner: account.signer, vetoKey: account.vetoKey, guardians: account.guardians, threshold: account.threshold.toString(), freeze: account.freeze,
    },
    notChecked: ["NFTs", "Staked positions, liquidity and debt", "Roles and ownership in other contracts", "Tokens no explorer has indexed"],
    notice: "Read from public RPC endpoints and written by QGuard. Not an audit. Version 2 accounts are an unaudited prototype and are not quantum-resistant.",
  };
}

export function moveReportToMarkdown(report: MoveReport): string {
  const table = (head: string[], rows: string[][]) =>
    [head, head.map(() => "---"), ...rows].map((row) => `| ${row.map((cell) => cell.replaceAll("|", "\\|")).join(" | ")} |`).join("\n");
  return [
    "# Move to a version 2 account", "",
    `**Status: ${report.status}**`, "",
    table(["", ""], [
      ["From", report.source], ["To", report.destination], ["Chain", `${report.chainId}, genesis ${report.genesisHash}`], ["Created", report.createdAt],
    ]), "",
    ...(report.missing.length > 0 ? ["## Did not arrive", "", table(["Asset", "Amount", "Why"], report.missing.map((m) => [m.asset, m.amount, m.reason])), ""] : []),
    "## Batches", "",
    table(["Nonce", "Assets", "Status", "Transaction"], report.batches.map((b) => (
      [b.nonce, b.items.map(({ asset, amount }) => `${amount} ${asset}`).join(", "), b.status, b.txHash ?? "none"]))), "",
    `## Balances${report.balancesAtBlock ? ` at final block ${report.balancesAtBlock}` : ""}`, "",
    report.balances ? table(["Asset", "Old account", "New account"], report.balances.map((b) => [b.asset, b.source, b.destination])) : "Could not be read.", "",
    "## Not checked", "", ...report.notChecked.map((item) => `- ${item}`), "", report.notice, "",
  ].join("\n");
}

/** Reads what the report needs. What cannot be read is said to be unknown. */
export async function reportAccountMove(reader: Reader, to: RecoveryDeployment, move: AccountMove): Promise<MoveReport> {
  const [balances, account] = await Promise.all([
    readMoveBalances(reader, move).catch(() => null), readRecoveryAccount(reader, to, move.destination).catch(() => null),
  ]);
  return buildMoveReport({ move, balances, account });
}
