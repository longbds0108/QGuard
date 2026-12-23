"use client";

import Link from "next/link";
import { useState } from "react";
import { isAddressEqual, type Address } from "viem";
import { Check, Minus } from "@/components/landing/icons";
import { explorerUrl, qmsTestnet } from "@/lib/qguard/chain";
import { explain } from "@/lib/qguard/errors";
import type { TxObservation } from "@/lib/qguard/finality";
import { formatAmount, formatTime, parseAmount, shorten } from "@/lib/qguard/format";
import {
  buildPlan, nextStep, planStatus, prepareStep, reconcileStep, verifyStep,
  type AssetVerification, type MigrationPlan, type MigrationStep, type PlanAsset, type PlanDraft, type StepStatus,
} from "@/lib/qguard/migration";
import { buildReport, reportToMarkdown } from "@/lib/qguard/report";
import type { Scan } from "@/lib/qguard/scanner";
import { load, withPlan } from "@/lib/qguard/storage";
import { useAction } from "./action";
import { AccountSelector } from "./account-bits";
import { ScanCoverage, tokenAmount } from "./scanner";
import { identity, live, POLL_MS, reader, save, useAccounts, useAccountState, useRead, useSaved, useScan, useWallet, useWriteBlock } from "./state";
import { AddressText, Badge, Empty, ExplorerLink, Freshness, Notice, PageHead, ReadError, Rows, Section, Skeleton } from "./ui";
import { WalletConnect } from "./wallet";

const QMS: PlanAsset = { kind: "native", token: null, symbol: "QMS", decimals: 18 };
const amountOf = ({ amount, asset }: Pick<MigrationStep, "amount" | "asset">) =>
  `${formatAmount(BigInt(amount), asset.decimals, asset.decimals)} ${asset.symbol}`;

export function Migration() {
  const { address } = useWallet();
  const { plans } = useSaved();
  const { accounts, selected } = useAccounts();
  const [view, setView] = useState<string | null>(null);
  const plan = view === "new" ? undefined : plans.find(({ id }) => id === view) ?? (view === null ? plans.find((p) => planStatus(p) !== "VERIFIED") ?? plans[0] : undefined);

  return (
    <>
      <PageHead
        title="Migration"
        action={plan && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setView("new")}>New plan</button>}
      >
        Assets go straight from your wallet to your account, one transfer at a time. QGuard never holds them and needs no approval.
      </PageHead>
      {plan ? (
        <PlanView key={plan.id} plan={plan} />
      ) : !live ? (
        <Empty title="Migration is not available yet" action={<Link href="/app/scanner" className="btn btn-secondary btn-sm">Scan an account</Link>}>
          The QGuard contracts have to be deployed to QMS Testnet before there is an account to move assets to.
        </Empty>
      ) : !address ? (
        <Empty title="Connect the wallet you want to migrate" action={<WalletConnect />}>Its assets are read first. Nothing moves until you confirm each transfer.</Empty>
      ) : !selected ? (
        <Empty title="Create a QGuard account first" action={<Link href="/app/account" className="btn btn-primary btn-sm">Create account</Link>}>Assets can only move to an account that already exists on chain.</Empty>
      ) : (
        <>
          <div className="mb-4"><AccountSelector accounts={accounts} selected={selected} /></div>
          <NewPlan key={`${address}${selected}`} source={address} destination={selected} onStart={(id) => setView(id)} />
        </>
      )}
      {plans.length > (plan ? 1 : 0) && (
        <Section title="Other plans">
          <ul className="list">
            {plans.filter(({ id }) => id !== plan?.id).map((other) => (
              <li key={other.id} className="flex flex-wrap items-center justify-between gap-3">
                <span>{formatTime(other.createdAt)}, {other.steps.map(({ asset }) => asset.symbol).join(", ")}</span>
                <span className="flex items-center gap-4">
                  <PlanBadge plan={other} />
                  <button type="button" className="mini-link" onClick={() => setView(other.id)}>Open plan</button>
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

function PlanBadge({ plan }: { plan: MigrationPlan }) {
  const status = planStatus(plan);
  const [tone, label] = ({
    READY: ["wait", "Ready"], IN_PROGRESS: ["wait", "In progress"], PARTIAL: ["warn", "Partly done"],
    FAILED: ["bad", "Stopped"], VERIFIED: ["good", "Verified"],
  } as const)[status];
  return <Badge tone={tone}>{label}</Badge>;
}

// ------------------------------------------------------------------- new plan

function NewPlan({ source, destination, onStart }: { source: Address; destination: Address; onStart: (id: string) => void }) {
  const query = useScan(source);
  const account = useAccountState(destination);
  const [draft, setDraft] = useState<PlanDraft | null>(null);

  if (isAddressEqual(source, destination)) return <Notice tone="bad">The wallet and the destination are the same address.</Notice>;
  return (
    <>
      <div className="app-stack">
        <ReadError query={query} what="Your wallet's assets" />
        {account.data === null && <Notice tone="warn" title="The destination does not exist yet">Wait until the account creation lands, then plan the migration.</Notice>}
      </div>
      {draft ? (
        <ReviewPlan draft={draft} onBack={() => setDraft(null)} onStart={() => { save((saved) => withPlan(saved, draft.plan)); onStart(draft.plan.id); }} />
      ) : query.data ? (
        <ChooseAssets scan={query.data} destination={destination} ready={Boolean(account.data)} onDraft={setDraft} freshness={<Freshness query={query} />} />
      ) : query.isPending ? <Skeleton lines={5} /> : null}
    </>
  );
}

function ChooseAssets({ scan, destination, ready, onDraft, freshness }: { scan: Scan; destination: Address; ready: boolean; onDraft: (draft: PlanDraft) => void; freshness: React.ReactNode }) {
  const tokens = scan.tokens.filter(({ balance }) => balance !== 0n);
  const choices = [
    ...tokens.map((t) => ({
      id: t.address as string, balance: tokenAmount(t), held: t.balance,
      asset: { kind: "erc20", token: t.address, symbol: t.symbol, decimals: t.decimals ?? 0 } satisfies PlanAsset,
      problem: t.balance === null ? "Its balance could not be read." : t.decimals === null ? "It does not report its decimals." : null,
    })),
    { id: "native", balance: scan.native === null ? "Unknown" : formatAmount(scan.native, 18), held: scan.native, asset: QMS, problem: scan.native === null ? "Its balance could not be read." : scan.native === 0n ? "There is none to move." : null },
  ];
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const active = choices.filter(({ id, problem: p }) => !p && (chosen[id] ?? true));
  const amountError = (choice: (typeof choices)[number]) => {
    const text = amounts[choice.id]?.trim();
    if (!text) return null;
    const amount = parseAmount(text, choice.asset.decimals);
    if (!amount) return `Enter a positive amount with at most ${choice.asset.decimals} decimals.`;
    return amount > choice.held! ? "This is more than the balance." : null;
  };

  async function review() {
    setBusy(true);
    setProblem(null);
    try {
      onDraft(await buildPlan({
        reader, deployment: live!, source: scan.address, destination,
        assets: active.map(({ id, asset }) => ({ asset, amount: amounts[id]?.trim() ? parseAmount(amounts[id], asset.decimals)! : "max" })),
      }));
    } catch (error) {
      setProblem(explain(error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Section title="Choose what to move" aside={freshness}>
        <ul className="list">
          {choices.map((choice) => {
            const on = !choice.problem && (chosen[choice.id] ?? true);
            const error = amountError(choice);
            return (
              <li key={choice.id} className="grid gap-3 sm:grid-cols-[1fr_16rem] sm:items-center">
                <label className="flex items-center gap-3">
                  <input type="checkbox" className="checkbox" checked={on} disabled={Boolean(choice.problem)} onChange={(event) => setChosen({ ...chosen, [choice.id]: event.target.checked })} />
                  <span className="min-w-0">
                    <span className="block font-medium">{choice.asset.symbol}</span>
                    <span className="block text-sm break-all text-muted">Balance {choice.balance}{choice.problem && `. ${choice.problem}`}</span>
                  </span>
                </label>
                {on && (
                  <div>
                    <input
                      className="input" inputMode="decimal" autoComplete="off" aria-label={`Amount of ${choice.asset.symbol} to move`} aria-invalid={Boolean(error)}
                      placeholder={choice.id === "native" ? "Everything except gas" : "Full balance"}
                      value={amounts[choice.id] ?? ""} onChange={(event) => setAmounts({ ...amounts, [choice.id]: event.target.value })}
                    />
                    {error && <p className="field-error mt-1">{error}</p>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <div className="mt-6 grid gap-4">
          {problem && <Notice tone="bad" title="The plan could not be made">{problem}</Notice>}
          <div>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy || !ready || active.length === 0 || active.some((c) => amountError(c))} onClick={review}>
              {busy ? "Simulating transfers" : "Review plan"}
            </button>
          </div>
        </div>
      </Section>
      <Section title="What stays behind">
        <ul className="list">
          <li>
            <h3 className="font-medium">NFTs</h3>
            <p className="mt-1 text-muted">{scan.nfts === null ? "Could not be checked." : scan.nfts.count === 0 ? "None indexed by QMSScan." : `${scan.nfts.count}${scan.nfts.more ? " or more" : ""} found. QGuard cannot move them yet.`}</p>
          </li>
          <li><h3 className="font-medium">Staking, liquidity positions, collateral and debt</h3><p className="mt-1 text-muted">Not detected and not moved. Close them yourself first.</p></li>
          <li><h3 className="font-medium">Contract ownership and other roles</h3><p className="mt-1 text-muted">These stay with the old address until you transfer them.</p></li>
          <li><h3 className="font-medium">Approvals</h3><p className="mt-1 text-muted">{scan.approvals.length === 0 ? "None found within coverage." : `${scan.approvals.length} found.`} Moving tokens does not cancel them.</p></li>
        </ul>
      </Section>
    </>
  );
}

function ReviewPlan({ draft, onBack, onStart }: { draft: PlanDraft; onBack: () => void; onStart: () => void }) {
  const { plan, gasLimits, fees, reserve, warnings } = draft;
  const blocked = useWriteBlock();
  return (
    <Section title="Review the plan">
      <Rows rows={[
        ["From", <AddressText key="s" value={plan.source} full />],
        ["To", <AddressText key="d" value={plan.destination} full />],
        ["Network", `QMS Testnet, chain ${qmsTestnet.id}`],
        ["Balances read at", <>block <ExplorerLink kind="block" value={plan.snapshot.number}>{plan.snapshot.number}</ExplorerLink></>],
        ["Valid until", formatTime(plan.expiresAt)],
        ["Kept for gas", `${formatAmount(reserve, 18, 9)} QMS, the highest possible fees plus 25%`],
      ]} />
      <div className="table-wrap mt-6">
        <table className="table">
          <thead><tr><th>Order</th><th>Transfer</th><th className="num">Highest fee</th></tr></thead>
          <tbody>
            {plan.steps.map((step, i) => (
              <tr key={step.id}>
                <td data-label="Order">{i + 1}</td>
                <td data-label="Transfer" className="break-all">{amountOf(step)}</td>
                <td data-label="Highest fee" className="num">{formatAmount(gasLimits[i] * fees.maxFeePerGas, 18, 9)} QMS</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="mt-5 grid gap-1 text-sm text-muted">{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-primary btn-sm" disabled={Boolean(blocked)} onClick={onStart}>Start migration</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onBack}>Change plan</button>
        <span className="text-muted">{blocked ?? "You still confirm every transfer."}</span>
      </div>
    </Section>
  );
}

// ------------------------------------------------------------------ execution

const statusText: Record<StepStatus, string> = {
  pending: "Not sent", signing: "Waiting for your wallet", submitted: "Sent, not in a block yet", mined: "In a block, waiting for finality",
  finalized: "Final, checking amounts", verified: "Verified", rejected: "Declined in your wallet", failed: "Failed",
  replaced: "Replaced in your wallet", unknown: "Unknown",
};
const markOf = (status: StepStatus) =>
  status === "verified" ? "done" : ["failed", "rejected", "replaced", "unknown"].includes(status) ? "stopped" : status === "pending" ? "next" : "active";

const sameStep = (a: MigrationStep, b: MigrationStep) => a.status === b.status && a.txHash === b.txHash && a.nonce === b.nonce;

/** Replaces one step, unless something else changed it in the meantime. */
const putStep = (planId: string, before: MigrationStep | null, after: MigrationStep) =>
  save((saved) => {
    const plan = saved.plans.find(({ id }) => id === planId);
    const stored = plan?.steps.find(({ id }) => id === after.id);
    if (!plan || !stored || (before && !sameStep(stored, before))) return saved;
    return withPlan(saved, { ...plan, steps: plan.steps.map((step) => (step.id === after.id ? after : step)) });
  });

function PlanView({ plan }: { plan: MigrationPlan }) {
  const open = useAction();
  const { address } = useWallet();
  const blocked = useWriteBlock();
  const [asking, setAsking] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const status = planStatus(plan);

  const progress = useRead({
    queryKey: ["migration", plan.id, plan.steps.map((s) => `${s.status}${s.txHash ?? ""}`).join()],
    enabled: !asking,
    refetchInterval: status === "VERIFIED" ? POLL_MS * 5 : POLL_MS,
    placeholderData: (previous) => previous,
    queryFn: async () => {
      const observations: Record<string, TxObservation | null> = {};
      const verifications: AssetVerification[] = [];
      for (const step of plan.steps) {
        const { step: now, observation } = await reconcileStep(reader, plan, step);
        const verification = await verifyStep(reader, plan, now, observation);
        observations[step.id] = observation;
        verifications.push(verification);
        // A failed check after finality is kept visible instead of "verified".
        const next: MigrationStep =
          verification.verdict === "verified" ? { ...now, status: "verified", detail: verification.reason }
          : now.status === "verified" ? { ...now, status: "finalized" } : now;
        if (!sameStep(next, step) || next.detail !== step.detail) putStep(plan.id, step, next);
      }
      return { observations, verifications };
    },
  });

  const next = nextStep(plan);
  const isSource = Boolean(address && isAddressEqual(address, plan.source));
  const stale = live && (plan.genesisHash !== live.genesisHash || plan.instanceId !== live.instanceId);
  const reason = stale ? "This plan belongs to an earlier deployment." : blocked ?? (isSource ? null : `Connect ${shorten(plan.source)} to continue this plan.`);

  async function review(step: MigrationStep) {
    setProblem(null);
    setPreparing(true);
    const prepare = async () => {
      const ready = await prepareStep(reader, live!, plan, step);
      if (!ready.ok) throw new Error(ready.reason);
      return ready;
    };
    try {
      const ready = await prepare();
      open({
        title: `Move ${step.asset.symbol} to your QGuard account`,
        rows: [
          ["From", <AddressText key="f" value={plan.source} full />],
          ["To", <AddressText key="t" value={plan.destination} full />],
          ["Amount", amountOf(step)],
          ...(step.asset.token ? [["Token contract", <AddressText key="c" value={step.asset.token} full />] as [string, React.ReactNode]] : []),
        ],
        note: step.asset.token
          ? "Your wallet will show a call to the token contract. That is the transfer itself; the recipient is inside it."
          : undefined,
        sender: plan.source, account: plan.destination,
        label: `Migrate ${step.asset.symbol}`, confirm: `Move ${step.asset.symbol}`,
        request: () => ready.request,
        quote: prepare,
        beforeSend: (nonce) => {
          // Another tab may have moved on since this dialog opened.
          const stored = load(identity).plans.find(({ id }) => id === plan.id);
          if (!stored || nextStep(stored)?.id !== step.id) throw new Error("This transfer was already started in another tab.");
          setAsking(true);
          putStep(plan.id, null, { ...step, status: "signing", detail: "", nonce, txHash: undefined });
        },
        onSent: (txHash, nonce) => {
          putStep(plan.id, null, { ...step, status: "submitted", detail: "", nonce, txHash });
          setAsking(false);
        },
        onProblem: ({ kind, message }) => {
          // Only a clear refusal proves nothing was sent. Anything else is looked up by nonce.
          if (kind === "rejected") putStep(plan.id, null, { ...step, status: "rejected", detail: message, nonce: undefined, txHash: undefined });
          setAsking(false);
        },
      });
    } catch (error) {
      setProblem(explain(error).message);
    } finally {
      setPreparing(false);
    }
  }

  return (
    <>
      <Section title="Progress" aside={<PlanBadge plan={plan} />}>
        <div className="mb-6 grid gap-1 text-sm">
          <span className="flex flex-wrap items-baseline gap-x-3"><span className="text-muted">From</span><AddressText value={plan.source} /></span>
          <span className="flex flex-wrap items-baseline gap-x-3"><span className="text-muted">To</span><AddressText value={plan.destination} /></span>
        </div>
        <div className="app-stack"><ReadError query={progress} what="Progress" /></div>
        <ol className="stepper">
          {plan.steps.map((step, i) => (
            <li key={step.id} data-state={markOf(step.status)}>
              <span className="flow-node" aria-hidden>
                {step.status === "verified" ? <Check className="size-4" /> : markOf(step.status) === "stopped" ? <Minus className="size-4" /> : i + 1}
              </span>
              <h3 className="font-medium break-all">{amountOf(step)}</h3>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-4">
                <span>{statusText[step.status]}</span>
                {step.txHash && <ExplorerLink kind="tx" value={step.txHash} />}
              </p>
              {step.detail && <p className="mt-1 text-sm text-muted">{step.detail}</p>}
              {step.status === "unknown" && !step.txHash && !asking && (
                <button type="button" className="btn btn-secondary btn-sm mt-3" onClick={() => putStep(plan.id, step, { ...step, status: "pending", detail: "", nonce: undefined })}>
                  My wallet shows nothing pending
                </button>
              )}
              {next?.id === step.id && (
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <button type="button" className="btn btn-primary btn-sm" disabled={Boolean(reason) || preparing || asking} onClick={() => review(step)}>
                    {preparing ? "Checking" : step.status === "pending" ? "Review transfer" : "Try again"}
                  </button>
                  {reason && <span className="text-muted">{reason}</span>}
                </div>
              )}
            </li>
          ))}
        </ol>
        {problem && <div className="mt-5"><Notice tone="bad" title="This transfer cannot be sent now">{problem} If it keeps happening, make a new plan for what is left.</Notice></div>}
        <div className="mt-5"><Freshness query={progress} /></div>
      </Section>
      {progress.data && plan.steps.some(({ txHash }) => txHash) && <Report plan={plan} {...progress.data} />}
    </>
  );
}

// --------------------------------------------------------------------- report

function download(name: string, type: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  URL.revokeObjectURL(url);
}

const verdicts = {
  verified: ["good", "Verified"], failed: ["bad", "Failed"], unsupported: ["warn", "Unsupported"], unknown: ["warn", "Not enough data"], pending: ["wait", "Not finished"],
} as const;

function Report({ plan, observations, verifications }: { plan: MigrationPlan; observations: Record<string, TxObservation | null>; verifications: AssetVerification[] }) {
  const scan = useScan(plan.source);
  const account = useAccountState(plan.destination);
  const report = buildReport({
    plan, observations, verifications, account: account.data ?? null,
    approvals: scan.data && scan.data.coverage.some(({ item, status }) => item === "Token approvals" && status !== "unavailable") ? scan.data.approvals : null,
    coverage: scan.data?.coverage ?? [], rpcUrl: `${qmsTestnet.rpcUrls.default.http[0]} and ${explorerUrl}`,
  });
  const name = `qguard-report-${plan.id.slice(2, 10)}`;
  const tone = { VERIFIED: "good", PARTIAL: "warn", FAILED: "bad", INCOMPLETE: "wait" } as const;
  const label = { VERIFIED: "Verified", PARTIAL: "Partly verified", FAILED: "Failed", INCOMPLETE: "Not finished" };
  return (
    <>
      <Section title="Report" aside={<Badge tone={tone[report.status]}>{label[report.status]}</Badge>}>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Asset</th><th>Result</th><th>Why</th><th className="num">Fee paid</th></tr></thead>
            <tbody>
              {report.assets.map((asset, i) => {
                const fee = report.transactions.find(({ hash }) => hash === plan.steps[i].txHash)?.feePaidWei;
                const [assetTone, text] = verdicts[asset.verdict];
                return (
                  <tr key={plan.steps[i].id}>
                    <td data-label="Asset">{asset.asset}</td>
                    <td data-label="Result"><Badge tone={assetTone}>{text}</Badge></td>
                    <td data-label="Why" className="text-muted">{asset.reason}</td>
                    <td data-label="Fee paid" className="num">{fee ? `${formatAmount(BigInt(fee), 18, 9)} QMS` : "None"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="mt-6">
          <Rows rows={[
            ["Finalized block seen", report.finalizedBlock ? <ExplorerLink key="b" kind="block" value={report.finalizedBlock.number}>{report.finalizedBlock.number}</ExplorerLink> : "Not enough data"],
            ["Evidence", "Read from the public RPC. Anyone can check it again, but it is not an independent cryptographic proof."],
            ["Approvals left on the source", report.remainingKnownApprovals === null ? "Not enough data" : `${report.remainingKnownApprovals.length} known`],
            ["Destination key", `${report.authentication.type}, not quantum-resistant`],
            ...(report.missing.length ? [["Missing data", report.missing.join(", ")] as [string, string]] : []),
          ]} />
        </div>
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => download(`${name}.json`, "application/json", JSON.stringify(report, null, 2))}>Download JSON</button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => download(`${name}.md`, "text/markdown", reportToMarkdown(report))}>Download Markdown</button>
        </div>
      </Section>
      {report.status === "VERIFIED" && (
        <Notice title="The old key still works">
          Anything left in {shorten(plan.source)}, or sent there later, is still controlled by the old key. Stop using it for new funds and revoke approvals you do not need.
        </Notice>
      )}
      {scan.data && <Section title="What was checked" className="mt-7"><ScanCoverage coverage={scan.data.coverage} /></Section>}
    </>
  );
}
