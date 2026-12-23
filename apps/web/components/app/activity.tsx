"use client";

import Link from "next/link";
import { explorerUrl } from "@/lib/qguard/chain";
import { deployment } from "@/lib/qguard/deployment";
import type { AccountEvent } from "@/lib/qguard/events";
import { formatAmount, formatTime, shorten } from "@/lib/qguard/format";
import type { SentTx } from "@/lib/qguard/storage";
import { queryClient, useAccounts, useHistory, useObservation, useSaved } from "./state";
import { AddressText, Empty, ExplorerLink, Freshness, Notice, PageHead, ReadError, Section, Skeleton, TxStateBadge } from "./ui";
import { AccountSelector } from "./account-bits";

const text = (value: unknown) => String(value);
/** Contract events in plain words. Anything not listed is shown by its name. */
const describe: Record<string, (args: Record<string, unknown>) => string> = {
  Executed: ({ target, value }) => `Call to ${shorten(text(target))}${value ? ` with ${formatAmount(value as bigint, 18)} QMS` : ""}`,
  Received: ({ from, value }) => `Received ${formatAmount(value as bigint, 18)} QMS from ${shorten(text(from))}`,
  ValidatorRotated: ({ newEpoch }) => `Key replaced, now epoch ${text(newEpoch)}`,
  GuardiansUpdated: ({ guardians, threshold }) => `Guardians set, ${text(threshold)} of ${(guardians as unknown[]).length}`,
  RecoveryProposed: () => "Recovery proposed",
  RecoveryApproved: ({ guardian }) => `Recovery approved by ${shorten(text(guardian))}`,
  RecoveryScheduled: ({ executeAfter }) => `Recovery can be carried out from ${formatTime(executeAfter as bigint)}`,
  RecoveryCancelled: () => "Recovery cancelled",
  RecoveryExecuted: ({ newEpoch }) => `Recovery carried out, now epoch ${text(newEpoch)}`,
  FreezeVoted: ({ guardian, freeze }) => `${shorten(text(guardian))} voted to ${freeze ? "freeze" : "unfreeze"}`,
  FreezeChanged: ({ frozen }) => (frozen ? "Account frozen" : "Account unfrozen"),
};

export function Activity() {
  const { sent } = useSaved();
  const { accounts, selected } = useAccounts();
  const history = useHistory(selected);
  const events = history.data?.events.toReversed() ?? [];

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
      <PageHead title="Activity" action={(sent.length > 0 || events.length > 0) && <button type="button" className="btn btn-secondary btn-sm" onClick={exportJson}>Export JSON</button>}>
        Being in a block and being final are different. Each transaction shows both.
      </PageHead>
      <Section title="Sent from this browser">
        {sent.length === 0 ? (
          <Empty title="Nothing sent yet">Transactions you confirm in QGuard appear here with their receipt and finality.</Empty>
        ) : (
          <ul className="list">{sent.map((tx) => <SentRow key={tx.hash} tx={tx} />)}</ul>
        )}
      </Section>
      {selected && (
        <Section title="Account events" aside={<Freshness query={history} />}>
          <div className="mb-5 flex flex-wrap items-center gap-4"><AddressText value={selected} /><AccountSelector accounts={accounts} selected={selected} /></div>
          <div className="app-stack">
            <ReadError query={history} what="Account events" />
            {history.data?.problem && <Notice tone="warn" title="Older events are missing">QMSScan did not answer. Only blocks after {history.data.recentFrom.toString()} were read.</Notice>}
            {history.data?.truncated && <Notice tone="warn">QMSScan returned its first 1,000 events. See <a className="text-link" href={`${explorerUrl}/address/${selected}`}>QMSScan</a> for the rest.</Notice>}
          </div>
          {history.isPending ? <Skeleton /> : events.length === 0 ? <p className="text-muted">No events yet.</p> : (
            <ul className="list">{events.map((event) => <EventRow key={`${event.transactionHash}${event.logIndex}`} event={event} />)}</ul>
          )}
        </Section>
      )}
      <p className="text-sm text-muted">This list is kept in your browser and holds public data only. Clearing site data removes it, not the transactions. <Link href="/docs#limits" className="text-link">Read the limits</Link></p>
    </>
  );
}

function SentRow({ tx }: { tx: SentTx }) {
  const { data } = useObservation(tx.hash);
  const fee = data?.receipt ? data.receipt.gasUsed * data.receipt.effectiveGasPrice : null;
  return (
    <li>
      <div className="title-row">
        <h3 className="font-medium">{tx.label}</h3>
        <TxStateBadge observation={data} />
      </div>
      <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
        <ExplorerLink kind="tx" value={tx.hash} />
        <span>{formatTime(tx.sentAt)}</span>
        <span>From {shorten(tx.from)}</span>
        {fee !== null && <span>Fee {formatAmount(fee, 18, 9)} QMS</span>}
      </p>
      <p className="mt-1 text-sm text-muted">{data?.detail ?? "Reading the transaction."}</p>
    </li>
  );
}

function EventRow({ event }: { event: AccountEvent }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
      <span>{describe[event.name]?.(event.args) ?? event.name}</span>
      <span className="flex items-center gap-4 text-sm text-muted">Block {event.blockNumber.toString()}<ExplorerLink kind="tx" value={event.transactionHash} /></span>
    </li>
  );
}
