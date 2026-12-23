"use client";

import { Download, History } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { explorerUrl } from "@/lib/qguard/chain";
import { deployment } from "@/lib/qguard/deployment";
import type { AccountHistory } from "@/lib/qguard/events";
import { formatTime } from "@/lib/qguard/format";
import { AccountSelector } from "./account-bits";
import { eventText, eventType, eventTypes, feeOf, txTypes, useActivity, type ActivityRow } from "./activity-data";
import { FinalityIndicator } from "./finality";
import { Overlay } from "./overlay";
import { queryClient, useAccounts, useHistory, useSaved } from "./state";
import {
  AccountAddress, DataTable, EmptyState, ErrorState, ExecutionBadge, ExplorerLink, Field, FinalityBadge, Freshness, LoadingSkeleton, Notice, PageHeader, Panel, Rows,
  SelectField,
} from "./ui";

const block = (value: bigint) => <ExplorerLink kind="block" value={`${value}`}>{value.toLocaleString("en-US")}</ExplorerLink>;

export function Activity() {
  const { sent } = useSaved();
  const { accounts, selected } = useAccounts();
  const history = useHistory(selected);
  const events = history.data?.events.toReversed() ?? [];
  const [tab, setTab] = useState<"sent" | "events">("sent");

  function exportJson() {
    const value = {
      chainId: deployment.chainId, genesisHash: deployment.genesisHash, instanceId: deployment.instanceId,
      evidenceLevel: "RPC_OBSERVED", exportedAt: new Date().toISOString(), account: selected,
      transactions: sent.map((tx) => ({ ...tx, observation: queryClient.getQueryData(["tx", tx.hash]) ?? null })),
      accountEvents: events,
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2)], { type: "application/json" }));
    Object.assign(document.createElement("a"), { href: url, download: "qguard-activity.json" }).click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <PageHeader title="Activity" action={(sent.length > 0 || events.length > 0) && <button type="button" className="btn btn-secondary" onClick={exportJson}><Download aria-hidden />Export JSON</button>}>
        Execution and finality are shown separately: a failed transaction becomes final too.
      </PageHeader>
      <div className="stack">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
          {([["sent", "Transactions"], ["events", "Account events"]] as const).map(([id, label]) => (
            <button key={id} type="button" className="side-link" aria-pressed={tab === id} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>{label}</button>
          ))}
        </div>
        {tab === "sent" ? <Transactions /> : selected ? (
          <Panel title="Account events" aside={<Freshness query={history} />} flush>
            <div className="surface-body stack stack-tight">
              <div className="flex flex-wrap items-center gap-4"><AccountAddress value={selected} /><AccountSelector accounts={accounts} selected={selected} /></div>
              <ErrorState query={history} what="Account events" />
              {history.data?.problem && <Notice tone="warn" title="Older events are missing">QMSScan did not answer. Only blocks after {history.data.recentFrom.toString()} were read.</Notice>}
              {history.data?.truncated && <Notice tone="warn">QMSScan returned its first 1,000 events. See <a className="text-link" href={`${explorerUrl}/address/${selected}`}>QMSScan</a> for the rest.</Notice>}
            </div>
            {history.isPending ? <div className="surface-body"><LoadingSkeleton /></div> : history.data && <Events events={events} />}
          </Panel>
        ) : (
          <div className="surface"><EmptyState icon={History} title="No smart account selected" action={<Link href="/app/account" className="btn btn-primary">Create or open an account</Link>}>Its on-chain events appear here.</EmptyState></div>
        )}
        <p className="text-sm text-muted">Transactions are listed from this browser only. Clearing site data removes the list, not the transactions. <Link href="/docs#limits" className="text-link">Read the limits</Link></p>
      </div>
    </>
  );
}

const executionOf = ({ observation: o }: ActivityRow) => (o?.receipt ? o.receipt.status : o?.state === "PENDING" ? "pending" : "unknown");
const finalityOf = ({ observation: o }: ActivityRow) => (!o ? "unknown" : o.state.startsWith("FINALIZED") ? "final" : o.state === "UNKNOWN" ? "unknown" : "waiting");
const DAY = 86_400_000;

function Transactions() {
  const rows = useActivity();
  const [type, setType] = useState("all");
  const [execution, setExecution] = useState("all");
  const [finality, setFinality] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const filtered = type !== "all" || execution !== "all" || finality !== "all" || from !== "" || to !== "";
  const shown = rows.filter((row) => {
    const at = Date.parse(row.tx.sentAt);
    // Dates are the person's own days, so they are read in local time.
    return (type === "all" || row.type === type) && (execution === "all" || executionOf(row) === execution) && (finality === "all" || finalityOf(row) === finality)
      && (!from || at >= Date.parse(`${from}T00:00`)) && (!to || at < Date.parse(`${to}T00:00`) + DAY);
  });
  const selected = rows.find(({ tx }) => tx.hash === open);

  if (rows.length === 0) {
    return <div className="surface"><EmptyState icon={History} title="Nothing sent yet">Transactions you confirm in QGuard appear here with their receipt and finality.</EmptyState></div>;
  }
  return (
    <Panel
      title="Transactions"
      aside={<span className="flex items-center gap-4 text-sm text-muted">{shown.length} of {rows.length}
        {filtered && <button type="button" className="mini-link" onClick={() => { setType("all"); setExecution("all"); setFinality("all"); setFrom(""); setTo(""); }}>Clear filters</button>}</span>}
      flush
    >
      <div className="toolbar">
        <SelectField label="Type" value={type} onChange={setType} options={[["all", "All types"], ...txTypes.map((name) => [name, name] as const)]} />
        <SelectField label="Execution" value={execution} onChange={setExecution} options={[["all", "All"], ["success", "Success"], ["reverted", "Failed"], ["pending", "Not executed yet"], ["unknown", "Unknown"]]} />
        <SelectField label="Finality" value={finality} onChange={setFinality} options={[["all", "All"], ["final", "Finalized"], ["waiting", "Not final yet"], ["unknown", "Unknown"]]} />
        <Field label="From date">{(props) => <input {...props} type="date" className="input" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} />}</Field>
        <Field label="To date">{(props) => <input {...props} type="date" className="input" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} />}</Field>
      </div>
      <DataTable
        label="Transactions" rows={shown} rowKey={({ tx }) => tx.hash} empty="No transaction matches these filters."
        columns={[
          { header: "Transaction", nowrap: true, cell: ({ tx, type: name }) => (
            <span className="grid justify-items-start">
              <button type="button" className="mini-link text-left" aria-haspopup="dialog" onClick={() => setOpen(tx.hash)}>{tx.label}<span className="sr-only">, show details</span></button>
              <span className="text-sm text-muted">{name}</span>
            </span>
          ) },
          { header: "Execution", cell: ({ observation }) => <ExecutionBadge observation={observation} /> },
          { header: "Finality", cell: ({ observation }) => <FinalityBadge observation={observation} /> },
          { header: "Hash", nowrap: true, cell: ({ tx }) => <ExplorerLink kind="tx" value={tx.hash} /> },
          { header: "Source", nowrap: true, cell: ({ tx }) => <ExplorerLink kind="address" value={tx.from} /> },
          { header: "Destination", nowrap: true, cell: ({ observation: o }) => (o?.receipt?.to ? <ExplorerLink kind="address" value={o.receipt.to} /> : <span className="text-muted">{o ? "Unknown" : "Reading"}</span>) },
          { header: "Block", cell: ({ observation: o }) => (o?.receipt ? block(o.receipt.blockNumber) : <span className="text-muted">None yet</span>) },
          { header: "Sent", nowrap: true, cell: ({ tx }) => formatTime(tx.sentAt) },
          { header: "Network fee", align: "right", nowrap: true, cell: ({ observation }) => feeOf(observation) },
        ]}
      />
      {selected && <DetailDrawer row={selected} onClose={() => setOpen(null)} />}
    </Panel>
  );
}

function DetailDrawer({ row: { tx, type, observation: o }, onClose }: { row: ActivityRow; onClose: () => void }) {
  return (
    <Overlay kind="drawer" title={tx.label} onClose={onClose}>
      <FinalityIndicator hash={tx.hash} />
      <Rows rows={[
        ["Type", type],
        ["Hash", <span key="h" className="font-mono text-[0.8125rem] break-all">{tx.hash}</span>],
        ["Source", <AccountAddress key="f" value={tx.from} full />],
        ["Destination", o?.receipt?.to ? <AccountAddress key="t" value={o.receipt.to} full /> : "Unknown"],
        ...(tx.account ? [["Smart account", <AccountAddress key="a" value={tx.account} full />] as [string, React.ReactNode]] : []),
        ["Block", o?.receipt ? block(o.receipt.blockNumber) : "None yet"],
        ["Sent", formatTime(tx.sentAt)],
        ["Gas used", o?.receipt ? o.receipt.gasUsed.toLocaleString("en-US") : "Unknown"],
        ["Network fee", feeOf(o)],
        ["Execution", <ExecutionBadge key="e" observation={o} />],
        ["Finality", <FinalityBadge key="y" observation={o} />],
        ["Last checked", o ? formatTime(o.observedAt) : "Reading"],
      ]} />
    </Overlay>
  );
}

function Events({ events }: { events: AccountHistory["events"] }) {
  const [type, setType] = useState("all");
  return (
    <>
      <div className="toolbar border-t border-line">
        <SelectField label="Type" value={type} onChange={setType} options={[["all", "All types"], ...eventTypes.map((name) => [name, name] as const)]} />
      </div>
      <DataTable
        label="Account events" rows={events.filter((event) => type === "all" || eventType(event) === type)} rowKey={(event) => `${event.transactionHash}${event.logIndex}`}
        empty={events.length ? "No event matches this filter." : "No events yet."}
        columns={[
          { header: "Event", cell: eventText },
          { header: "Type", cell: eventType },
          { header: "Block", cell: ({ blockNumber }) => block(blockNumber) },
          { header: "Transaction", cell: ({ transactionHash }) => <ExplorerLink kind="tx" value={transactionHash} /> },
        ]}
      />
    </>
  );
}
