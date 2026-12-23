"use client";

import { ArrowRight, Check, Coins, FileKey, ListChecks, ArrowRightLeft, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { isAddressEqual } from "viem";
import { qmsTestnet } from "@/lib/qguard/chain";
import { planStatus } from "@/lib/qguard/migration";
import { FreezeBadge, validatorName } from "./account-bits";
import { useActivity } from "./activity-data";
import { PlanBadge } from "./migration-status";
import { accountTypes, approvalsKnown, AssetTable } from "./scanner";
import { live, useAccounts, useAccountState, useHeads, useSaved, useScan, useWallet, useWriteBlock } from "./state";
import {
  AccountAddress, AccountGlyph, DataTable, EmptyState, ErrorState, ExecutionBadge, ExplorerLink, Facts, FinalityBadge, Freshness, LoadingSkeleton, MetricCard,
  PageHeader, Panel, StatusBadge,
} from "./ui";
import { WalletConnect } from "./wallet";

export function Overview() {
  const wallet = useWallet();
  const { selected } = useAccounts();
  const accountQuery = useAccountState(selected);
  const account = accountQuery.data;
  const query = useScan(wallet.address);
  const scan = query.data;
  const plan = useSaved().plans[0];
  const verified = plan?.steps.filter((step) => step.status === "verified").length ?? 0;
  const balances = scan ? [scan.native, ...scan.tokens.map(({ balance }) => balance)] : [];
  const held = balances.filter((balance) => balance).length;
  const unread = balances.includes(null);
  const scanMissing = !wallet.address ? "No wallet" : query.isError ? "Unknown" : "Reading";

  const steps: { title: string; text: ReactNode; done: boolean; href?: string; action?: string }[] = [
    { title: "Connect the source wallet", text: "The account you want to move away from.", done: wallet.connected },
    { title: "Scan it", text: scan ? `Read at block ${scan.block.number.toLocaleString("en-US")}.` : "Find its assets and approvals.", done: Boolean(scan), href: "/app/scanner", action: "Open scanner" },
    { title: "Create a smart account", text: "Its key can be replaced later.", done: Boolean(account), href: "/app/account", action: account ? "View account" : "Create account" },
    { title: "Plan the migration", text: "Choose assets and review the fees.", done: Boolean(plan), href: "/app/migration", action: plan ? "Open plan" : "Plan migration" },
    { title: "Verify every transfer", text: plan ? `${verified} of ${plan.steps.length} verified.` : "Checked after finality.", done: Boolean(plan && planStatus(plan) === "VERIFIED"), href: "/app/migration", action: "Open migration" },
  ];
  const done = steps.filter((step) => step.done).length;
  const current = steps.findIndex((step) => !step.done);
  const next = steps[current];

  return (
    <>
      <PageHeader
        title="Overview"
        action={current === 0 ? undefined : next?.href && <Link href={next.href} className="btn btn-primary">{next.action}<ArrowRight aria-hidden /></Link>}
      >
        Where your account stands, and what to do next.
      </PageHeader>
      <div className="stack">
        <section aria-label="Account summary" className="surface identity">
          <AccountGlyph freeze={account?.freeze} className="size-12" />
          <Facts items={[
            ["Connected wallet", wallet.address ? <AccountAddress key="w" value={wallet.address} /> : "Not connected"],
            ["Smart account", selected ? <AccountAddress key="a" value={selected} /> : live ? "None yet" : "Not available yet"],
            ["Network", `${qmsTestnet.name}, chain ${qmsTestnet.id}`],
            ["Authentication", account ? validatorName(account) : scan ? (scan.authentication === "unknown" ? "Unknown" : scan.authentication) : scanMissing],
            ["Account status", account ? <FreezeBadge key="f" freeze={account.freeze} /> : selected && accountQuery.isError ? "Unknown" : scan ? accountTypes[scan.accountType] : scanMissing],
          ]} />
        </section>
        <ErrorState query={query} what="Your wallet" />
        <div className="grid-metrics">
          <MetricCard
            icon={Coins} label="Total assets"
            value={scan ? (unread ? `At least ${held}` : held) : scanMissing}
            note={scan ? (unread ? "Some balances could not be read" : "Held by the connected wallet") : "Counted after a scan"}
          />
          <MetricCard
            icon={FileKey} label="Detected approvals" value={scan ? (approvalsKnown(scan) ? scan.approvals.length : "Unknown") : scanMissing}
            note={scan ? (approvalsKnown(scan) ? "Observed within coverage" : "Could not be checked") : "Counted after a scan"}
          />
          <MetricCard
            icon={ArrowRightLeft} label="Migration progress" value={plan ? `${verified} of ${plan.steps.length}` : "No plan"}
            note={plan ? "Transfers verified" : "Starts with a plan"} progress={plan && { done: verified, total: plan.steps.length }}
          />
          <MetricCard icon={ListChecks} label="Account readiness" value={`${done} of ${steps.length}`} note="Setup steps done" progress={{ done, total: steps.length }} />
        </div>
        <div className="grid-main">
          <div className="stack">
            <Panel title="Migration checklist" aside={plan && <PlanBadge plan={plan} />}>
              <ol className="list">
                {steps.map(({ title, text, done: ok, href, action }, i) => (
                  <li key={title} data-state={ok ? "done" : i === current ? "now" : "next"} className="flex items-center gap-4">
                    <span className="node" aria-hidden>{ok ? <Check /> : i + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{title}<span className="sr-only">{ok ? " (done)" : " (not done)"}</span></span>
                      <span className="block text-sm text-muted">{text}</span>
                    </span>
                    {i === 0 ? !ok && <WalletConnect label="Connect" /> : href && <Link href={href} className="mini-link flex-none">{action}</Link>}
                  </li>
                ))}
              </ol>
            </Panel>
            <Panel title="Asset overview" aside={wallet.address && <Freshness query={query} />} flush>
              {scan ? <AssetTable scan={scan} /> : wallet.address ? <div className="surface-body">{query.isError ? "Unknown. The wallet could not be read." : <LoadingSkeleton />}</div>
                : <EmptyState icon={Coins} title="No wallet connected">Assets of the connected wallet appear here.</EmptyState>}
            </Panel>
            <RecentActivity />
          </div>
          <div className="stack">
            <Recommended />
            <Panel title="Security status" aside={account && <Link href="/app/security" className="mini-link">Open security</Link>}>
              {account ? (
                <dl className="rows">
                  <div><dt>Freeze</dt><dd><FreezeBadge freeze={account.freeze} /></dd></div>
                  <div><dt>Key epoch</dt><dd>{account.keyEpoch.toString()}</dd></div>
                  <div><dt>Guardians</dt><dd>{account.threshold.toString()} of {account.guardians.length} must agree</dd></div>
                  <div><dt>Validator</dt><dd>{validatorName(account)}, not quantum-resistant</dd></div>
                </dl>
              ) : selected && accountQuery.isPending ? <LoadingSkeleton /> : (
                <p className="text-muted">{selected && accountQuery.isError ? "Unknown. The account could not be read." : "Shown once you have a smart account."}</p>
              )}
            </Panel>
            <NetworkPanel />
          </div>
        </div>
      </div>
    </>
  );
}

/** Only what the data on this page supports. Nothing here is a score. */
function Recommended() {
  const { address, connected } = useWallet();
  const { selected } = useAccounts();
  const account = useAccountState(selected).data;
  const scan = useScan(address).data;
  const plan = useSaved().plans[0];
  const blocked = useWriteBlock();
  const status = plan && planStatus(plan);
  const actions: { icon: LucideIcon; title: string; text: string; href: string }[] = [];
  if (status === "PARTIAL" || status === "FAILED") actions.push({ icon: ArrowRightLeft, title: "Finish the migration", text: "Some transfers did not go through.", href: "/app/migration" });
  if (account?.signer && address && isAddressEqual(account.signer, address)) actions.push({ icon: ListChecks, title: "Use a separate key", text: "The smart account uses your connected wallet's key.", href: "/app/security" });
  if (account && account.freeze !== "none") actions.push({ icon: ListChecks, title: "Review the freeze", text: "The smart account cannot send.", href: account.freeze === "owner" ? "/app/security" : "/app/recovery" });
  if (scan?.approvals.length) actions.push({ icon: FileKey, title: "Review approvals", text: `${scan.approvals.length} observed. Moving tokens does not cancel them.`, href: "/app/scanner" });
  if (connected && !selected && live && !blocked) actions.push({ icon: ListChecks, title: "Create a smart account", text: "You need one before anything can move.", href: "/app/account" });
  if (!connected) actions.push({ icon: Coins, title: "Scan any address", text: "Works without a wallet.", href: "/app/scanner" });
  return (
    <Panel title="Recommended actions">
      {actions.length === 0 ? <p className="text-muted">Nothing from what has been read so far.</p> : (
        <ul className="list">
          {actions.map(({ icon: Icon, title, text, href }) => (
            <li key={title} className="flex items-start gap-3">
              <Icon className="mt-0.5 size-5 flex-none text-muted" aria-hidden />
              <span><Link href={href} className="font-medium underline-offset-4 hover:underline">{title}</Link><span className="block text-sm text-muted">{text}</span></span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function RecentActivity() {
  const rows = useActivity(5);
  return (
    <Panel title="Recent activity" aside={<Link href="/app/activity" className="mini-link">View all</Link>} flush>
      <DataTable
        label="Recent activity" rows={rows} rowKey={({ tx }) => tx.hash} empty="Nothing sent from this browser yet."
        columns={[
          { header: "Transaction", cell: ({ tx }) => tx.label },
          { header: "Hash", cell: ({ tx }) => <ExplorerLink kind="tx" value={tx.hash} /> },
          { header: "Execution", cell: ({ observation }) => <ExecutionBadge observation={observation} /> },
          { header: "Finality", cell: ({ observation }) => <FinalityBadge observation={observation} /> },
        ]}
      />
    </Panel>
  );
}

function NetworkPanel() {
  const heads = useHeads();
  const { data } = heads;
  return (
    <Panel title="Network" aside={<Freshness query={heads} />}>
      <ErrorState query={heads} what="The network" />
      {data ? (
        <dl className="rows">
          <div><dt>Latest block</dt><dd><ExplorerLink kind="block" value={`${data.latest.number}`}>{data.latest.number.toLocaleString("en-US")}</ExplorerLink></dd></div>
          <div><dt>Finalized block</dt><dd><ExplorerLink kind="block" value={`${data.finalized.number}`}>{data.finalized.number.toLocaleString("en-US")}</ExplorerLink></dd></div>
          <div><dt>QGuard factory</dt><dd>{live ? <AccountAddress value={live.contracts.factory.address} /> : <StatusBadge tone="neutral">Not deployed</StatusBadge>}</dd></div>
        </dl>
      ) : !heads.isError && <LoadingSkeleton />}
    </Panel>
  );
}
