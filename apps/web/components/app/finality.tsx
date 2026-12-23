"use client";

import { RefreshCw } from "lucide-react";
import { useEffect, useRef } from "react";
import type { Hex } from "viem";
import type { SentTx } from "@/lib/qguard/storage";
import { notify } from "./overlay";
import { refreshAll, useObservation, useSaved } from "./state";
import { ExecutionBadge, ExplorerLink, FinalityBadge } from "./ui";

/** Submitted, in a block and final are shown as three separate facts. */
export function FinalityIndicator({ hash }: { hash: Hex }) {
  const { data, refetch, isFetching } = useObservation(hash);
  const mined = Boolean(data?.receipt);
  const final = data?.state === "FINALIZED_SUCCESS" || data?.state === "FINALIZED_REVERTED";
  return (
    <div className="grid gap-3">
      <ol className="finality" data-failed={data?.receipt?.status === "reverted"} aria-hidden>
        <li data-on="true">Submitted</li>
        <li data-on={mined}>Mined</li>
        <li data-on={final}>Finalized</li>
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <ExecutionBadge observation={data} />
        <FinalityBadge observation={data} />
      </div>
      <p className="text-sm text-muted" aria-live="polite">{data?.detail ?? "Reading the transaction."}</p>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ExplorerLink kind="tx" value={hash} />
        <button type="button" className="mini-link" disabled={isFetching} onClick={() => refetch()}>
          <RefreshCw className={isFetching ? "spin" : ""} aria-hidden />{isFetching ? "Checking" : "Check now"}
        </button>
      </div>
    </div>
  );
}

/** Older transactions are on the Activity page; only fresh ones are announced. */
const ANNOUNCE_WITHIN_MS = 30 * 60_000;

/** Announces the outcome of recent transactions, wherever the person is in the app. */
export function TransactionToasts() {
  const { sent } = useSaved();
  return sent.slice(0, 5).map((tx) => <Announce key={tx.hash} tx={tx} />);
}

function Announce({ tx }: { tx: SentTx }) {
  const { data } = useObservation(tx.hash);
  const state = data?.state;
  const before = useRef<typeof state>(undefined);
  useEffect(() => {
    const was = before.current;
    before.current = state;
    // Only a change seen on this page is news. A reload is not.
    if (!was || was === state || Date.now() - Date.parse(tx.sentAt) > ANNOUNCE_WITHIN_MS) return;
    // The dialog that sent it may be closed by now, so balances are read again here.
    if (data?.receipt) refreshAll();
    // An open dialog already shows it.
    if (document.querySelector("dialog.modal[open]")) return;
    if (state === "FINALIZED_SUCCESS") notify({ tone: "good", title: `${tx.label}: succeeded and final` });
    if (state === "FINALIZED_REVERTED") notify({ tone: "bad", title: `${tx.label}: failed`, text: "The transaction reverted. Only gas was spent." });
    if (state === "RECONCILE") notify({ tone: "warn", title: `${tx.label}: checking again`, text: "Its block is no longer part of the chain." });
  }, [state, tx, data?.receipt]);
  return null;
}
