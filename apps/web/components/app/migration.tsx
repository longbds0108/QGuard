"use client";

import { ArrowRightLeft, Check, Download, Minus, Plus, Wallet, WalletCards } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { isAddressEqual, type Address } from "viem";
import { explorerUrl, qmsTestnet } from "@/lib/qguard/chain";
import { explain, provesNothingSent } from "@/lib/qguard/errors";
import type { TxObservation } from "@/lib/qguard/finality";
import { formatAmount, formatTime, parseAmount, shorten } from "@/lib/qguard/format";
import {
  askedStep, buildPlan, nextStep, planStatus, prepareStep, reconcileStep, reopenedStep, sentStep, settleStep, verifyStep,
  type AssetVerification, type MigrationPlan, type MigrationStep, type PlanAsset, type PlanDraft, type StepStatus,
} from "@/lib/qguard/migration";
import { buildReport, reportToMarkdown } from "@/lib/qguard/report";
import type { Scan } from "@/lib/qguard/scanner";
import { load, withPlan } from "@/lib/qguard/storage";
import { useAction } from "./action";
import { AccountSelector } from "./account-bits";
import { PlanBadge, StepBadge } from "./migration-status";
import { approvalsKnown, ScanCoverage, tokenAmount } from "./scanner";
import { holds, identity, live, POLL_MS, reader, refreshBalances, rememberSent, save, useAccounts, useAccountState, useRead, useSaved, useScan, useWallet, useWriteBlock } from "./state";
import {
  AccountAddress, DataTable, Disclosure, EmptyState, ErrorState, ExplorerLink, Freshness, LoadingSkeleton, Notice, PageHeader, Panel, Rows, Spinner, StatusBadge,
  Token, TokenIcon,
} from "./ui";
import { WalletConnect } from "./wallet";

const QMS: PlanAsset = { kind: "native", token: null, symbol: "QMS", decimals: 18 };
const amountOf = ({ amount, asset }: Pick<MigrationStep, "amount" | "asset">) =>
  `${formatAmount(BigInt(amount), asset.decimals, asset.decimals)} ${asset.symbol}`;

const wizardSteps = [
  "Select source account", "Create or select destination", "Select assets", "Review migration plan", "Execute migration", "Verify migration",
];
/** `current` counts from 1. Past the last step, everything is done. */
function Wizard({ current }: { current: number }) {
  return (
    <div className="surface">
      <ol className="wizard" aria-label="Migration steps">
        {wizardSteps.map((label, i) => (
          <li key={label} data-state={i + 1 < current ? "done" : i + 1 === current ? "now" : "next"} aria-current={i + 1 === current ? "step" : undefined}>
            <span className="node" aria-hidden>{i + 1 < current ? <Check /> : i + 1}</span>
            <span className="wizard-label">{label}{i + 1 < current && <span className="sr-only"> (done)</span>}</span>
          </li>
        ))}
      </ol>
      {current <= wizardSteps.length && <p className="border-t border-line px-4 py-3 text-sm sm:hidden" aria-hidden>Step {current} of {wizardSteps.length}: {wizardSteps[current - 1]}</p>}
    </div>
  );
}

export function Migration() {
  const { address } = useWallet();
  const { plans } = useSaved();
  const { selected } = useAccounts();
  const [view, setView] = useState<string | null>(null);
  const plan = view === "new" ? undefined : plans.find(({ id }) => id === view) ?? (view === null ? plans.find((p) => planStatus(p) !== "VERIFIED") ?? plans[0] : undefined);
  const others = plans.filter(({ id }) => id !== plan?.id);

  return (
    <>
      <PageHeader title="Migration" action={plan && <button type="button" className="btn btn-secondary" onClick={() => setView("new")}><Plus aria-hidden />New plan</button>}>
        Assets go straight from your wallet to your smart account, one transfer at a time.
      </PageHeader>
      <div className="stack">
        {plan ? (
          <PlanView key={plan.id} plan={plan} />
        ) : !live ? (
          <>
            <Wizard current={1} />
            <div className="surface"><EmptyState icon={ArrowRightLeft} title="Migration is not available yet" action={<Link href="/app/scanner" className="btn btn-secondary">Scan an account</Link>}>
              The QGuard contracts have to be deployed to QMS Testnet before there is an account to move assets to.
            </EmptyState></div>
          </>
        ) : !address ? (
          <>
            <Wizard current={1} />
            <div className="surface"><EmptyState icon={Wallet} title="Connect the wallet you want to migrate" action={<WalletConnect />}>Its assets are read first. Nothing moves until you confirm each transfer.</EmptyState></div>
          </>
        ) : !selected ? (
          <>
            <Wizard current={2} />
            <div className="surface"><EmptyState icon={WalletCards} title="Create a smart account first" action={<Link href="/app/account" className="btn btn-primary">Create or open an account</Link>}>Assets can only move to an account that already exists on chain.</EmptyState></div>
          </>
        ) : (
          <NewPlan key={`${address}${selected}`} source={address} destination={selected} onStart={(id) => setView(id)} />
        )}
        {others.length > 0 && (
          <Panel title="Other plans" flush>
            <DataTable
              label="Other plans" rows={others} rowKey={({ id }) => id}
              columns={[
                { header: "Created", cell: ({ createdAt }) => formatTime(createdAt) },
                { header: "Assets", cell: ({ steps }) => steps.map(({ asset }) => asset.symbol).join(", ") },
                { header: "Destination", cell: ({ destination }) => <ExplorerLink kind="address" value={destination} /> },
                { header: "Status", cell: (other) => <PlanBadge plan={other} /> },
                { header: "Actions", cell: ({ id }) => <button type="button" className="mini-link" onClick={() => setView(id)}>Open plan</button> },
              ]}
            />
          </Panel>
        )}
      </div>
    </>
  );
}

/** The same facts beside every step, so a change is easy to spot. */
const Summary = ({ rows, children }: { rows: [string, ReactNode][]; children?: ReactNode }) => (
  <div className="aside-sticky">
    <Panel title="Transaction summary"><Rows rows={rows} />{children && <div className="mt-5 grid gap-3 border-t border-line pt-5">{children}</div>}</Panel>
  </div>
);

// ------------------------------------------------------------------- new plan

function NewPlan({ source, destination, onStart }: { source: Address; destination: Address; onStart: (id: string) => void }) {
  const query = useScan(source);
  const account = useAccountState(destination);
  const [draft, setDraft] = useState<PlanDraft | null>(null);

  if (isAddressEqual(source, destination)) return <Notice tone="bad">The wallet and the destination are the same address.</Notice>;
  return (
    <>
      <Wizard current={account.data === null ? 2 : draft ? 4 : 3} />
      <ErrorState query={query} what="Your wallet's assets" />
      <ErrorState query={account} what="The destination" />
      {account.data === null && <Notice tone="warn" title="The destination does not exist yet">Wait until the account creation lands, then plan the migration.</Notice>}
      {draft ? (
        <ReviewPlan draft={draft} native={query.data?.native ?? null} onBack={() => setDraft(null)} onStart={() => { save((saved) => withPlan(saved, draft.plan)); onStart(draft.plan.id); }} />
      ) : query.data ? (
        <ChooseAssets scan={query.data} destination={destination} ready={Boolean(account.data)} onDraft={setDraft} freshness={<Freshness query={query} />} />
      ) : query.isPending ? <div className="surface surface-body"><LoadingSkeleton lines={6} /></div> : null}
    </>
  );
}

function ChooseAssets({ scan, destination, ready, onDraft, freshness }: { scan: Scan; destination: Address; ready: boolean; onDraft: (draft: PlanDraft) => void; freshness: ReactNode }) {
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

  const unread = choices.filter((c) => c.problem && c.held !== 0n).map((c) => c.asset.symbol);
  const nfts = scan.nfts?.count ? `${scan.nfts.count}${scan.nfts.more ? " or more" : ""} NFTs` : null;
  return (
    <div className="grid-main">
      <div className="stack">
        <Panel title="Select assets" aside={freshness}>
          <ul className="list">
            {choices.map((choice) => {
              const on = !choice.problem && (chosen[choice.id] ?? true);
              const error = amountError(choice);
              return (
                <li key={choice.id} className="grid gap-3 sm:grid-cols-[1fr_16rem] sm:items-center">
                  <label className="flex items-center gap-3">
                    <input type="checkbox" className="checkbox" checked={on} disabled={Boolean(choice.problem)} onChange={(event) => setChosen({ ...chosen, [choice.id]: event.target.checked })} />
                    <TokenIcon symbol={choice.asset.symbol} native={choice.id === "native"} />
                    <span className="min-w-0">
                      <span className="block font-medium">{choice.asset.symbol}</span>
                      <span className="block text-sm break-all text-muted">Balance {choice.balance}{choice.problem && `. ${choice.problem}`}</span>
                    </span>
                  </label>
                  {on && (
                    <div className="grid gap-1">
                      <input
                        className="input" inputMode="decimal" autoComplete="off" aria-label={`Amount of ${choice.asset.symbol} to move`} aria-invalid={Boolean(error)}
                        placeholder={choice.id === "native" ? "Everything except gas" : "Full balance"}
                        value={amounts[choice.id] ?? ""} onChange={(event) => setAmounts({ ...amounts, [choice.id]: event.target.value })}
                      />
                      {error && <p className="field-error">{error}</p>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {problem && <div className="mt-5"><Notice tone="bad" title="The plan could not be made">{problem}</Notice></div>}
        </Panel>
        <Panel title="What stays behind" flush>
          <Disclosure summary={<>NFTs<span className="flex-1 text-right text-sm text-muted">{scan.nfts === null ? "Unknown" : nfts ?? "None observed"}</span></>}>
            <p className="text-muted">{scan.nfts === null ? "Could not be checked." : nfts ? "QGuard cannot move them yet." : "None indexed by QMSScan."}</p>
          </Disclosure>
          <Disclosure summary={<>Approvals<span className="flex-1 text-right text-sm text-muted">{approvalsKnown(scan) ? `${scan.approvals.length} observed` : "Unknown"}</span></>}>
            <p className="text-muted">Moving tokens does not cancel them. Revoke those you no longer use.</p>
          </Disclosure>
          <Disclosure summary={<>Staking, liquidity and debt<span className="flex-1 text-right text-sm text-muted">Not checked</span></>}>
            <p className="text-muted">Not detected and not moved. Close these positions yourself first.</p>
          </Disclosure>
          <Disclosure summary={<>Contract ownership and roles<span className="flex-1 text-right text-sm text-muted">Not checked</span></>}>
            <p className="text-muted">These stay with the old address until you transfer them.</p>
          </Disclosure>
        </Panel>
      </div>
      <Summary rows={[
        ["Source", <AccountAddress key="s" value={scan.address} />],
        ["Destination", <DestinationPicker key="d" destination={destination} />],
        ["Selected assets", active.length ? active.map(({ asset }) => asset.symbol).join(", ") : "None"],
        ["Unsupported or unread", [...unread, ...(nfts ? [nfts] : [])].join(", ") || "None observed"],
        ["Required signatures", `${active.length}, one per transfer`],
        ["Network fee", "Estimated in the review"],
      ]}>
        <button type="button" className="btn btn-primary w-full" disabled={busy || !ready || active.length === 0 || active.some((c) => amountError(c))} onClick={review}>
          {busy ? <><Spinner />Simulating transfers</> : "Review plan"}
        </button>
      </Summary>
    </div>
  );
}

function DestinationPicker({ destination }: { destination: Address }) {
  const { accounts } = useAccounts();
  return <span className="grid gap-2"><AccountAddress value={destination} /><AccountSelector accounts={accounts} selected={destination} /></span>;
}

function ReviewPlan({ draft, native, onBack, onStart }: { draft: PlanDraft; native: bigint | null; onBack: () => void; onStart: () => void }) {
  const { plan, gasLimits, fees, reserve, warnings } = draft;
  const blocked = useWriteBlock();
  const highestFee = gasLimits.reduce((sum, gas) => sum + gas * fees.maxFeePerGas, 0n);
  const leaving = plan.steps.filter(({ asset }) => !asset.token).reduce((sum, { amount }) => sum + BigInt(amount), 0n);
  const left = native === null ? null : native - leaving - highestFee;
  // Accounts someone only guards can be opened here too, so say whose key will control the assets.
  const { addresses } = useWallet();
  const key = useAccountState(plan.destination).data?.signer;
  return (
    <div className="grid-main">
      <Panel title="Review migration plan" flush>
        <DataTable
          label="Planned transfers" rows={plan.steps.map((step, i) => ({ step, i }))} rowKey={({ step }) => step.id}
          columns={[
            { header: "Transfers, in this order", cell: ({ step }) => <span className="token wrap-anywhere"><TokenIcon symbol={step.asset.symbol} native={!step.asset.token} />{amountOf(step)}</span> },
            { header: "Contract", cell: ({ step }) => (step.asset.token ? <ExplorerLink kind="address" value={step.asset.token} /> : "None, native") },
            { header: "Highest fee", align: "right", nowrap: true, cell: ({ i }) => `${formatAmount(gasLimits[i] * fees.maxFeePerGas, 18, 9)} QMS` },
          ]}
        />
        <div className="surface-body border-t border-line">
          <Rows rows={[
            ["Balances read at", <>block <ExplorerLink kind="block" value={plan.snapshot.number}>{plan.snapshot.number}</ExplorerLink></>],
            ["Valid until", formatTime(plan.expiresAt)],
            ["Kept for gas", `${formatAmount(reserve, 18, 9)} QMS, the highest possible fees plus 25%`],
          ]} />
          {warnings.length > 0 && (
            <div className="mt-5"><Notice tone="warn" title="Know before you start"><ul className="grid gap-1">{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></Notice></div>
          )}
        </div>
      </Panel>
      <Summary rows={[
        ["Source", <AccountAddress key="s" value={plan.source} full />],
        ["Destination", <AccountAddress key="d" value={plan.destination} full />],
        ["Destination key", key ? <AccountAddress key="k" value={key} /> : "Unknown"],
        ["Network", `QMS Testnet, chain ${qmsTestnet.id}`],
        ["Selected assets", plan.steps.map(({ asset }) => asset.symbol).join(", ")],
        ["Estimated network fee", `At most ${formatAmount(highestFee, 18, 9)} QMS`],
        ["QMS left in the source", left === null ? "Unknown" : `At least ${formatAmount(left > 0n ? left : 0n, 18, 9)} QMS`],
        ["Required signatures", `${plan.steps.length}, one per transfer`],
      ]}>
        {!holds(addresses, key) && (
          <Notice tone="warn" title="Check who controls the destination">
            Your wallet has not shared {key ? shorten(key) : "its key"} here. Continue only if you hold that key, because only it can move the assets again.
          </Notice>
        )}
        <button type="button" className="btn btn-primary w-full" disabled={Boolean(blocked)} onClick={onStart}>Start migration</button>
        <button type="button" className="btn btn-secondary w-full" onClick={onBack}>Change plan</button>
        <p className="text-sm text-muted">{blocked ?? "You still confirm every transfer."}</p>
      </Summary>
    </div>
  );
}

// ------------------------------------------------------------------ execution

const markOf = (status: StepStatus) =>
  status === "verified" ? "done" : ["failed", "rejected", "replaced", "unknown"].includes(status) ? "stopped" : status === "pending" ? "next" : "active";

const sameStep = (a: MigrationStep, b: MigrationStep) =>
  a.status === b.status && a.txHash === b.txHash && a.nonce === b.nonce && a.nonceSeen === b.nonceSeen && a.resendable === b.resendable;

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
        const next = settleStep(now, verification);
        if (!sameStep(next, step) || next.detail !== step.detail) putStep(plan.id, step, next);
        const landed = (s: MigrationStep) => ["mined", "finalized", "verified", "failed"].includes(s.status);
        if (landed(next) && !landed(step)) void refreshBalances();
        // Found without the wallet's answer, so nothing else has recorded it yet.
        if (next.txHash && !step.txHash) rememberSent({ hash: next.txHash, label: `Migrate ${step.asset.symbol}`, from: plan.source, account: plan.destination, sentAt: new Date().toISOString() });
      }
      return { observations, verifications };
    },
  });

  const sourceScan = useScan(plan.source);
  const next = nextStep(plan);
  const isSource = Boolean(address && isAddressEqual(address, plan.source));
  const stale = live && (plan.genesisHash !== live.genesisHash || plan.instanceId !== live.instanceId);
  const reason = stale ? "This plan belongs to an earlier deployment." : blocked ?? (isSource ? null : `Connect ${shorten(plan.source)} to continue this plan.`);

  async function review(step: MigrationStep) {
    setProblem(null);
    setPreparing(true);
    const prepare = async () => {
      const ready = await prepareStep(reader, live!, plan, step);
      if (!ready.ok) {
        if (ready.landed) putStep(plan.id, step, { ...step, status: "submitted", txHash: ready.landed });
        throw new Error(ready.reason);
      }
      return ready;
    };
    try {
      const ready = await prepare();
      open({
        title: `Move ${step.asset.symbol} to your QGuard account`,
        rows: [
          ["From", <AccountAddress key="f" value={plan.source} full />],
          ["To", <AccountAddress key="t" value={plan.destination} full />],
          ["Amount", amountOf(step)],
          ...(step.asset.token ? [["Token contract", <AccountAddress key="c" value={step.asset.token} full />] as [string, ReactNode]] : []),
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
          putStep(plan.id, null, askedStep(step, nonce));
        },
        onSent: (txHash, nonce) => {
          putStep(plan.id, null, sentStep(step, nonce, txHash));
          setAsking(false);
        },
        onProblem: (failure) => {
          // Only a clear refusal proves nothing was sent. Anything else is searched for on chain.
          if (provesNothingSent(failure)) putStep(plan.id, null, { ...reopenedStep(step), status: "rejected", detail: failure.message, nonce: undefined });
          setAsking(false);
        },
      });
    } catch (error) {
      setProblem(explain(error).message);
    } finally {
      setPreparing(false);
    }
  }

  const sent = plan.steps.every(({ status: s }) => s === "finalized" || s === "verified");
  const doneSteps = plan.steps.filter((step) => step.status === "verified");
  const openSteps = plan.steps.filter((step) => step.status !== "verified");
  const observations = Object.values(progress.data?.observations ?? {});
  const paid = observations.reduce((sum, o) => sum + (o?.receipt ? o.receipt.gasUsed * o.receipt.effectiveGasPrice : 0n), 0n);
  return (
    <>
      <Wizard current={status === "VERIFIED" ? 7 : sent ? 6 : 5} />
      {status === "PARTIAL" && (
        <Notice tone="warn" title={`Partial: ${doneSteps.length} of ${plan.steps.length} transfers are done`}>
          Still to do: {openSteps.map(amountOf).join(", ")}.
        </Notice>
      )}
      <ErrorState query={progress} what="Progress" />
      <div className="grid-main">
        <div className="stack">
          <Panel title="Transfers" aside={<Freshness query={progress} />}>
            <ol className="transfers">
              {plan.steps.map((step, i) => (
                <li key={step.id} data-state={markOf(step.status)}>
                  <span className="node" aria-hidden>
                    {step.status === "verified" ? <Check /> : markOf(step.status) === "stopped" ? <Minus /> : i + 1}
                  </span>
                  <div className="grid justify-items-start gap-2">
                    <h3 className="font-medium wrap-anywhere">{amountOf(step)}</h3>
                    <p className="flex flex-wrap items-center gap-x-4 gap-y-1"><StepBadge status={step.status} />{step.txHash && <ExplorerLink kind="tx" value={step.txHash} />}</p>
                    {step.detail && <p className="text-sm text-muted">{step.detail}</p>}
                    {step.resendable && !asking && (
                      <button type="button" className="btn btn-secondary" onClick={() => putStep(plan.id, step, reopenedStep(step))}>
                        My wallet shows nothing pending
                      </button>
                    )}
                    {next?.id === step.id && (
                      <div className="flex flex-wrap items-center gap-3">
                        <button type="button" className="btn btn-primary" disabled={Boolean(reason) || preparing || asking} onClick={() => review(step)}>
                          {preparing ? <><Spinner />Checking</> : step.status === "pending" ? "Review transfer" : "Try again"}
                        </button>
                        {reason && <span className="text-sm text-muted">{reason}</span>}
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ol>
            {problem && <div className="mt-5"><Notice tone="bad" title="This transfer cannot be sent now">{problem} If it keeps happening, make a new plan for what is left.</Notice></div>}
          </Panel>
          {progress.data && plan.steps.some(({ txHash }) => txHash) && <Report plan={plan} {...progress.data} />}
        </div>
        <Summary rows={[
          ["Status", <PlanBadge key="p" plan={plan} />],
          ["Source", <AccountAddress key="s" value={plan.source} />],
          ["Destination", <AccountAddress key="d" value={plan.destination} />],
          ["Selected assets", plan.steps.map(({ asset }) => asset.symbol).join(", ")],
          ["Verified", `${doneSteps.length} of ${plan.steps.length} transfers`],
          ["Signatures left", `${plan.steps.filter((s) => markOf(s.status) === "next" || s.status === "rejected").length}`],
          ["Network fees paid", !progress.data ? "Reading" : `${formatAmount(paid, 18, 9)} QMS`],
          ["QMS left in the source", sourceScan.data ? (sourceScan.data.native === null ? "Unknown" : `${formatAmount(sourceScan.data.native, 18, 9)} QMS`) : sourceScan.isError ? "Unknown" : "Reading"],
          ["Plan valid until", formatTime(plan.expiresAt)],
        ]} />
      </div>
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
  verified: ["good", "Verified"], failed: ["bad", "Failed"], unsupported: ["warn", "Unsupported"], unknown: ["warn", "Not enough data"], pending: ["neutral", "Not finished"],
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
  const tone = { VERIFIED: "good", PARTIAL: "warn", FAILED: "bad", INCOMPLETE: "neutral" } as const;
  const label = { VERIFIED: "Verified", PARTIAL: "Partly verified", FAILED: "Failed", INCOMPLETE: "Not finished" };
  return (
    <>
      <Panel
        title="Verification report"
        aside={<StatusBadge tone={tone[report.status]}>{label[report.status]}</StatusBadge>} flush
      >
        <DataTable
          label="Verification report" rows={report.assets.map((asset, i) => ({ asset, step: plan.steps[i] }))} rowKey={({ step }) => step.id}
          columns={[
            { header: "Asset", cell: ({ asset, step }) => <Token symbol={asset.asset} native={!step.asset.token} /> },
            { header: "Result", cell: ({ asset }) => <StatusBadge tone={verdicts[asset.verdict][0]}>{verdicts[asset.verdict][1]}</StatusBadge> },
            { header: "Why", cell: ({ asset }) => <span className="text-sm text-muted">{asset.reason}</span> },
            {
              header: "Fee paid", align: "right", nowrap: true, cell: ({ step }) => {
                const fee = report.transactions.find(({ hash }) => hash === step.txHash)?.feePaidWei;
                return fee ? `${formatAmount(BigInt(fee), 18, 9)} QMS` : "None";
              },
            },
          ]}
        />
        <div className="surface-body border-t border-line">
          <Rows rows={[
            ["Finalized block seen", report.finalizedBlock ? <ExplorerLink key="b" kind="block" value={report.finalizedBlock.number}>{report.finalizedBlock.number}</ExplorerLink> : "Not enough data"],
            ["Evidence", "Read from the public RPC. Anyone can check it again, but it is not an independent cryptographic proof."],
            ["Approvals left on the source", report.remainingKnownApprovals === null ? "Not enough data" : `${report.remainingKnownApprovals.length} known`],
            ["Destination key", `${report.authentication.type}, not quantum-resistant`],
            ...(report.missing.length ? [["Missing data", report.missing.join(", ")] as [string, string]] : []),
          ]} />
          <div className="mt-6 flex flex-wrap gap-3">
            <button type="button" className="btn btn-secondary" onClick={() => download(`${name}.json`, "application/json", JSON.stringify(report, null, 2))}><Download aria-hidden />Download JSON</button>
            <button type="button" className="btn btn-secondary" onClick={() => download(`${name}.md`, "text/markdown", reportToMarkdown(report))}><Download aria-hidden />Download Markdown</button>
          </div>
        </div>
      </Panel>
      {report.status === "VERIFIED" && (
        <Notice title="The old key still works">
          Anything left in {shorten(plan.source)}, or sent there later, is still controlled by the old key. Stop using it for new funds and revoke approvals you do not need.
        </Notice>
      )}
      {scan.data && <ScanCoverage coverage={scan.data.coverage} />}
    </>
  );
}
