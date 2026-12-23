import { formatUnits, type Hex } from "viem";
import type { AccountState } from "./account.ts";
import type { Coverage, KnownApproval } from "./scanner.ts";
import { planStatus, type AssetVerification, type MigrationPlan } from "./migration.ts";
import type { TxObservation } from "./finality.ts";

export interface MigrationReport {
  schemaVersion: "1.1";
  chainId: number;
  genesisHash: Hex;
  instanceId: Hex;
  /** NODE_VERIFIED needs an independently synced node, which QGuard does not run. */
  evidenceLevel: "RPC_OBSERVED";
  dataSource: string;
  observedAt: string | null;
  planId: Hex;
  source: string;
  destination: string;
  status: "VERIFIED" | "PARTIAL" | "FAILED" | "INCOMPLETE";
  finalizedBlock: { number: string; hash: Hex } | null;
  assets: {
    asset: string; token: string | null; decimals: number; amountRaw: string; amount: string;
    verdict: AssetVerification["verdict"]; reason: string; balances: AssetVerification["balances"];
  }[];
  transactions: {
    asset: string; hash: Hex; blockNumber: string | null; blockHash: Hex | null;
    receiptStatus: "success" | "reverted" | "unknown";
    canonicalityStatus: TxObservation["canonicality"];
    finality: TxObservation["state"]; feePaidWei: string | null;
  }[];
  remainingKnownApprovals: { token: string; symbol: string; spender: string; amount: string; via: string }[] | null;
  authentication: { type: "ECDSA" | "unknown"; quantumResistant: false; keyEpoch: string | null; frozen: boolean | null };
  coverage: { complete: boolean; items: Coverage[]; limitations: string[] };
  /** Gates without data. A report with any of these is not a full verification. */
  missing: string[];
  generatedAt: string;
}

export const LIMITATIONS = [
  "Read from an RPC endpoint. This can be checked again by anyone, but it is not an independent cryptographic proof.",
  "The source account's key keeps working. Anything left there, or sent there later, is still controlled by it.",
  "Approvals granted by the source account are not cancelled by moving tokens.",
  "Accounts use ECDSA. They are not quantum-resistant.",
];

export function buildReport({
  plan, observations, verifications, account, approvals, coverage, rpcUrl, now = new Date(),
}: {
  plan: MigrationPlan;
  observations: Record<string, TxObservation | null>;
  verifications: AssetVerification[];
  account: AccountState | null;
  approvals: KnownApproval[] | null;
  coverage: Coverage[];
  rpcUrl: string;
  now?: Date;
}): MigrationReport {
  const byStep = new Map(verifications.map((v) => [v.stepId, v]));
  const seen = Object.values(observations).filter((o): o is TxObservation => o !== null);
  const finalized = seen.map((o) => o.finalized).filter((f) => f !== null).sort((a, b) => Number(b.number - a.number))[0];

  const missing: string[] = [];
  if (!finalized) missing.push("finalizedBlock");
  for (const step of plan.steps) {
    const observation = observations[step.id];
    if (!step.txHash) continue;
    if (!observation?.receipt) missing.push(`receiptStatus:${step.id}`);
    else if (observation.canonicality === "unknown") missing.push(`canonicalityStatus:${step.id}`);
  }
  if (approvals === null) missing.push("remainingKnownApprovals");
  if (!account) missing.push("destinationAccount");

  const verdicts = plan.steps.map(({ id }) => byStep.get(id)?.verdict ?? "unknown");
  const verified = verdicts.filter((v) => v === "verified").length;
  const status =
    verified === plan.steps.length && !missing.some((m) => /finalizedBlock|receipt|canonical|destination/.test(m))
      ? "VERIFIED"
      : verified > 0 ? "PARTIAL"
      : planStatus(plan) === "FAILED" ? "FAILED" : "INCOMPLETE";

  return {
    schemaVersion: "1.1", chainId: plan.chainId, genesisHash: plan.genesisHash, instanceId: plan.instanceId,
    evidenceLevel: "RPC_OBSERVED", dataSource: rpcUrl,
    observedAt: seen.map((o) => o.observedAt).sort().at(-1) ?? null,
    planId: plan.id, source: plan.source, destination: plan.destination, status,
    finalizedBlock: finalized ? { number: `${finalized.number}`, hash: finalized.hash } : null,
    assets: plan.steps.map((step) => {
      const v = byStep.get(step.id);
      return {
        asset: step.asset.symbol, token: step.asset.token, decimals: step.asset.decimals, amountRaw: step.amount,
        amount: formatUnits(BigInt(step.amount), step.asset.decimals),
        verdict: v?.verdict ?? "unknown", reason: v?.reason ?? "Not enough data.", balances: v?.balances ?? null,
      };
    }),
    transactions: plan.steps.filter((s) => s.txHash).map((step) => {
      const o = observations[step.id];
      return {
        asset: step.asset.symbol, hash: step.txHash!,
        blockNumber: o?.receipt ? `${o.receipt.blockNumber}` : null, blockHash: o?.receipt?.blockHash ?? null,
        receiptStatus: o?.receipt?.status ?? "unknown", canonicalityStatus: o?.canonicality ?? "unknown",
        finality: o?.state ?? "UNKNOWN",
        feePaidWei: o?.receipt ? `${o.receipt.gasUsed * o.receipt.effectiveGasPrice}` : null,
      };
    }),
    remainingKnownApprovals: approvals?.map(({ token, symbol, spender, amount, unlimited, via }) => ({
      token, symbol, spender, via, amount: unlimited ? "unlimited" : amount === null ? "unknown" : `${amount}`,
    })) ?? null,
    authentication: {
      type: account?.signer ? "ECDSA" : "unknown", quantumResistant: false,
      keyEpoch: account ? `${account.keyEpoch}` : null, frozen: account ? account.freeze !== "none" : null,
    },
    coverage: {
      complete: coverage.length > 0 && coverage.every(({ status: s }) => s === "complete"),
      items: coverage, limitations: LIMITATIONS,
    },
    missing, generatedAt: now.toISOString(),
  };
}

/** Token names are chosen by strangers, so they may not add markup. */
const cell = (value: string) => value.replace(/[|\n\r]/g, " ").replace(/[\\`*_[\]()#~!]/g, "\\$&").replaceAll("<", "&lt;");

export function reportToMarkdown(r: MigrationReport): string {
  const none = "Not enough data";
  return `# QGuard migration report

Status: **${r.status}**

| | |
|---|---|
| Source | \`${r.source}\` |
| Destination | \`${r.destination}\` |
| Chain | ${r.chainId}, genesis \`${r.genesisHash}\` |
| Deployment instance | \`${r.instanceId}\` |
| Plan | \`${r.planId}\` |
| Finalized block seen | ${r.finalizedBlock ? `${r.finalizedBlock.number} \`${r.finalizedBlock.hash}\`` : none} |
| Evidence level | ${r.evidenceLevel}, from ${r.dataSource} |
| Observed at | ${r.observedAt ?? none} |
| Destination key | ${r.authentication.type}, epoch ${r.authentication.keyEpoch ?? "unknown"}, not quantum-resistant |

## Assets

| Asset | Amount | Result | Why |
|---|---|---|---|
${r.assets.map((a) => `| ${cell(a.asset)} | ${a.amount} | ${a.verdict} | ${cell(a.reason)} |`).join("\n")}

## Transactions

${r.transactions.length === 0 ? "None." : `| Asset | Hash | Block | Receipt | Canonical | Finality | Fee (wei) |
|---|---|---|---|---|---|---|
${r.transactions.map((t) => `| ${cell(t.asset)} | \`${t.hash}\` | ${t.blockNumber ?? "unknown"} | ${t.receiptStatus} | ${t.canonicalityStatus} | ${t.finality} | ${t.feePaidWei ?? "unknown"} |`).join("\n")}`}

## Approvals still open on the source

${r.remainingKnownApprovals === null ? `${none}.` : r.remainingKnownApprovals.length === 0 ? "None found within coverage." : r.remainingKnownApprovals.map((a) => `- ${cell(a.symbol)} \`${a.token}\`: ${a.amount} to \`${a.spender}\` (${a.via})`).join("\n")}

## Coverage

${r.coverage.items.map((c) => `- ${c.item}: ${c.status}. ${c.detail}`).join("\n") || `${none}.`}
${r.missing.length ? `\nMissing data: ${r.missing.join(", ")}\n` : ""}
## Limits

${r.coverage.limitations.map((l) => `- ${l}`).join("\n")}

Generated ${r.generatedAt}
`;
}
