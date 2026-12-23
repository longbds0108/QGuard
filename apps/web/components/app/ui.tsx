"use client";

import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import type { Address, Hex } from "viem";
import { Alert, Check, Clock, External, Minus, Rotate } from "@/components/landing/icons";
import { Cartridge, OpenRing } from "@/components/landing/q-glyph";
import type { FreezeState } from "@/lib/qguard/account";
import { explorerLink } from "@/lib/qguard/chain";
import { explain } from "@/lib/qguard/errors";
import type { TxObservation, TxState } from "@/lib/qguard/finality";
import { addressMessages, checkAddress, formatTime, shorten } from "@/lib/qguard/format";
import { useObservation } from "./state";

export function PageHead({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1 className="app-title">{title}</h1>
        {children && <p className="mt-2 max-w-[62ch] text-muted">{children}</p>}
      </div>
      {action}
    </div>
  );
}

export function Section({ title, children, aside, className = "" }: { title: string; children: ReactNode; aside?: ReactNode; className?: string }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={`app-section ${className}`}>
      <div className="title-row">
        <h2 id={id} className="heading-3">{title}</h2>
        {aside}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

type Tone = "info" | "warn" | "bad" | "good";
/** The RiskNotice of the app: says what is wrong or limited, and what to do. */
export function Notice({ tone = "info", title, children, action }: { tone?: Tone; title?: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="notice" data-tone={tone} role={tone === "bad" ? "alert" : undefined}>
      <div className="min-w-0 flex-1">
        {title && <p className="font-medium">{title}</p>}
        {children && <div className={title ? "mt-1 text-muted" : ""}>{children}</div>}
      </div>
      {action}
    </div>
  );
}

export const Skeleton = ({ lines = 3 }: { lines?: number }) => (
  <div role="status" className="grid gap-3">
    <span className="sr-only">Loading</span>
    {Array.from({ length: lines }, (_, i) => <span key={i} className="skeleton" style={{ width: `${92 - i * 14}%` }} />)}
  </div>
);

export const Empty = ({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) => (
  <div className="empty">
    <p className="font-medium">{title}</p>
    {children && <p className="mt-1 max-w-[56ch] text-muted">{children}</p>}
    {action && <div className="mt-5 flex flex-wrap gap-3">{action}</div>}
  </div>
);

export function Copy({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="mini-link"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          // Clipboard blocked: the full value is still selectable on screen.
        }
      }}
    >
      {copied ? "Copied" : "Copy"}
      <span className="sr-only"> {label}</span>
    </button>
  );
}

export function ExplorerLink({ kind, value, children }: { kind: "tx" | "address" | "block"; value: string; children?: ReactNode }) {
  return (
    <a href={explorerLink[kind](value)} target="_blank" rel="noreferrer" className="mono-link">
      <span>{children ?? shorten(value)}</span>
      <External className="size-3.5 shrink-0 opacity-70" />
      <span className="sr-only">(QMSScan, opens in a new tab)</span>
    </a>
  );
}

/** `full` for anything a person must compare before signing. */
export const AddressText = ({ value, full = false }: { value: Address; full?: boolean }) => (
  <span className="inline-flex max-w-full flex-wrap items-center gap-x-3 gap-y-0.5">
    {full ? <span className="font-mono text-[0.8125rem] break-all">{value}</span> : <ExplorerLink kind="address" value={value} />}
    <Copy value={value} label="address" />
  </span>
);

const badges: Record<TxState, [string, Tone | "wait", typeof Check]> = {
  PENDING: ["Pending", "wait", Clock],
  AWAITING_FINALITY: ["Waiting for finality", "wait", Clock],
  FINALIZED_SUCCESS: ["Final", "good", Check],
  FINALIZED_REVERTED: ["Failed", "bad", Minus],
  RECONCILE: ["Checking again", "warn", Rotate],
  UNKNOWN: ["Unknown", "warn", Alert],
};
export function Badge({ tone, icon: Icon, children }: { tone: Tone | "wait"; icon?: typeof Check; children: ReactNode }) {
  return (
    <span className="badge" data-tone={tone}>
      {Icon && <Icon className="size-3.5" />}
      {children}
    </span>
  );
}
export function TxStateBadge({ observation }: { observation: TxObservation | undefined }) {
  if (!observation) return <Badge tone="wait" icon={Clock}>Reading</Badge>;
  // A reverted transaction is a failure long before it is final.
  const reverted = observation.state === "AWAITING_FINALITY" && observation.receipt?.status === "reverted";
  const [label, tone, icon] = badges[reverted ? "FINALIZED_REVERTED" : observation.state];
  return <Badge tone={tone} icon={icon}>{label}</Badge>;
}

export function FinalityStatus({ hash }: { hash: Hex }) {
  const { data, refetch, isFetching } = useObservation(hash);
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <TxStateBadge observation={data} />
        <ExplorerLink kind="tx" value={hash} />
        <button type="button" className="mini-link" disabled={isFetching} onClick={() => refetch()}>
          {isFetching ? "Checking" : "Check now"}
        </button>
      </div>
      <p className="text-sm text-muted" aria-live="polite">{data?.detail ?? "Reading the transaction."}</p>
    </div>
  );
}

interface Read {
  data: unknown;
  error: Error | null;
  isError: boolean;
  isFetching: boolean;
  dataUpdatedAt: number;
  refetch: () => unknown;
}
/** When the data was read, whether it is stale, and a way to read it again. */
export function Freshness({ query }: { query: Read }) {
  const { data, isError, isFetching, dataUpdatedAt, refetch } = query;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
      {isError && data !== undefined && <Badge tone="warn">Stale</Badge>}
      {dataUpdatedAt > 0 && <span>Read {formatTime(dataUpdatedAt / 1000)}</span>}
      <button type="button" className="mini-link" disabled={isFetching} onClick={() => refetch()}>
        {isFetching ? "Refreshing" : "Refresh"}
      </button>
    </span>
  );
}

export function ReadError({ query, what }: { query: Read; what: string }) {
  if (!query.isError) return null;
  return (
    <Notice
      tone="bad"
      title={`${what} could not be read`}
      action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => query.refetch()}>Try again</button>}
    >
      {explain(query.error).message}
      {query.data !== undefined && " The older data below is kept and marked stale."}
    </Notice>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string | null; children: (props: { id: string; "aria-describedby": string; "aria-invalid": boolean }) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({ id, "aria-describedby": `${id}-help`, "aria-invalid": Boolean(error) })}
      <p id={`${id}-help`} className={error ? "field-error" : "field-hint"}>{error || hint}</p>
    </div>
  );
}

export const addressError = (text: string) => {
  const result = checkAddress(text);
  return "problem" in result && result.problem !== "empty" ? addressMessages[result.problem] : null;
};
export const addressOf = (text: string): Address | null => {
  const result = checkAddress(text);
  return "address" in result ? result.address : null;
};

export function AddressField({ label, hint, error, value, onChange, ...rest }: {
  label: string; hint?: ReactNode; error?: string | null; value: string; onChange: (value: string) => void;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value">) {
  return (
    <Field label={label} hint={hint} error={addressError(value) ?? error}>
      {(props) => (
        <input
          {...rest} {...props} className="input font-mono" value={value} placeholder="0x"
          spellCheck={false} autoComplete="off" autoCapitalize="off" onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

export const Rows = ({ rows }: { rows: [string, ReactNode][] }) => (
  <dl className="rows">
    {rows.map(([term, value]) => (
      <div key={term}>
        <dt>{term}</dt>
        <dd>{value}</dd>
      </div>
    ))}
  </dl>
);

/** The address ring stays; the key cartridge in its corner is what changes. */
export function AccountGlyph({ freeze = "none", className = "size-16" }: { freeze?: FreezeState; className?: string }) {
  return (
    <svg viewBox="-56 -56 112 112" className={className} role="img" aria-label={freeze === "none" ? "Active account" : "Frozen account"}>
      <OpenRing />
      <Cartridge dashed={freeze !== "none"} />
    </svg>
  );
}
