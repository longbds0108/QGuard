"use client";

import {
  Check, ChevronDown, CircleCheck, CircleDashed, CircleHelp, CircleX, Clock, Coins, Copy, ExternalLink, Info, LoaderCircle,
  RefreshCw, TriangleAlert, type LucideIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState, type InputHTMLAttributes, type ReactNode } from "react";
import type { Address } from "viem";
import { Cartridge, OpenRing } from "@/components/landing/q-glyph";
import { addressMessages, checkAddress, explain, formatTime, shorten, type FreezeState, type TxObservation } from "qguard-sdk";
import { explorerLink } from "@/lib/qguard/config";

// --------------------------------------------------------------------- layout

export function PageHeader({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="page-head">
      <div className="min-w-0">
        <h1 className="app-title">{title}</h1>
        {children && <p className="mt-1 max-w-[72ch] text-muted">{children}</p>}
      </div>
      {action && <div className="flex flex-wrap gap-3">{action}</div>}
    </div>
  );
}

/** The one card of the app. `flush` is for tables, which bring their own padding. */
export function Panel({ title, aside, flush = false, children, className = "" }: {
  title: string; aside?: ReactNode; flush?: boolean; children: ReactNode; className?: string;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={`surface ${className}`}>
      <div className="surface-head">
        <h2 id={id} className="surface-title">{title}</h2>
        {aside}
      </div>
      {flush ? children : <div className="surface-body">{children}</div>}
    </section>
  );
}

export function MetricCard({ icon: Icon, label, value, note, progress }: {
  icon: LucideIcon; label: string; value: ReactNode; note?: ReactNode; progress?: { done: number; total: number };
}) {
  return (
    <div className="surface metric">
      <p className="metric-label"><Icon aria-hidden />{label}</p>
      <p className="metric-value">{value}</p>
      {note && <p className="metric-note">{note}</p>}
      {progress && progress.total > 0 && (
        <div className="segments" aria-hidden>
          {Array.from({ length: progress.total }, (_, i) => <i key={i} data-on={i < progress.done} />)}
        </div>
      )}
    </div>
  );
}

export const Rows = ({ rows }: { rows: [string, ReactNode][] }) => (
  <div className="rows-box">
    <dl className="rows">
      {rows.map(([term, value]) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  </div>
);

export const Facts = ({ items }: { items: [string, ReactNode][] }) => (
  <dl className="facts">
    {items.map(([term, value]) => <div key={term}><dt>{term}</dt><dd>{value}</dd></div>)}
  </dl>
);

export interface Column<T> {
  header: string;
  cell: (row: T) => ReactNode;
  align?: "right";
  nowrap?: boolean;
}
export function DataTable<T>({ label, columns, rows, rowKey, empty }: {
  label: string; columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string; empty?: ReactNode;
}) {
  if (rows.length === 0 && empty) return <div className="surface-body text-muted">{empty}</div>;
  const classOf = ({ align, nowrap }: Column<T>) => `${align === "right" ? "num" : ""} ${nowrap ? "nowrap" : ""}`;
  return (
    <div className="table-wrap" tabIndex={0} role="group" aria-label={label}>
      <table className="table">
        <thead><tr>{columns.map((column) => <th key={column.header} className={classOf(column)}>{column.header}</th>)}</tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((column) => <td key={column.header} data-label={column.header} className={classOf(column)}>{column.cell(row)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Disclosure({ summary, open = false, children }: { summary: ReactNode; open?: boolean; children: ReactNode }) {
  return (
    <details className="disclosure" open={open}>
      <summary>{summary}<ChevronDown aria-hidden /></summary>
      <div className="disclosure-body">{children}</div>
    </details>
  );
}

// --------------------------------------------------------------------- status

export type Tone = "neutral" | "info" | "warn" | "bad" | "good";

const toneIcons: Record<Tone, LucideIcon> = {
  neutral: CircleDashed, info: Info, warn: TriangleAlert, bad: CircleX, good: CircleCheck,
};

/** State is always an icon and words. Color only repeats it. */
export function StatusBadge({ tone, icon, children }: { tone: Tone; icon?: LucideIcon; children: ReactNode }) {
  const Icon = icon ?? toneIcons[tone];
  return <span className="badge" data-tone={tone}><Icon aria-hidden />{children}</span>;
}

/** Whether the transaction did what it should. Says nothing about finality. */
export function ExecutionBadge({ observation: o }: { observation: TxObservation | undefined }) {
  if (o?.receipt) return o.receipt.status === "success" ? <StatusBadge tone="good">Success</StatusBadge> : <StatusBadge tone="bad">Failed</StatusBadge>;
  if (o?.state === "PENDING") return <StatusBadge tone="neutral" icon={Clock}>Not executed yet</StatusBadge>;
  return o ? <StatusBadge tone="warn" icon={CircleHelp}>Unknown</StatusBadge> : <StatusBadge tone="neutral" icon={Clock}>Reading</StatusBadge>;
}

/** Whether the block can still change. A failed transaction becomes final too. */
export function FinalityBadge({ observation: o }: { observation: TxObservation | undefined }) {
  switch (o?.state) {
    case undefined: return <StatusBadge tone="neutral" icon={Clock}>Reading</StatusBadge>;
    case "PENDING": return <StatusBadge tone="neutral" icon={Clock}>Submitted</StatusBadge>;
    case "NOT_FOUND": return <StatusBadge tone="warn" icon={CircleHelp}>Not found</StatusBadge>;
    case "AWAITING_FINALITY": return <StatusBadge tone="info" icon={Clock}>Awaiting finality</StatusBadge>;
    case "RECONCILE": return <StatusBadge tone="warn">Checking again</StatusBadge>;
    case "UNKNOWN": return <StatusBadge tone="warn" icon={CircleHelp}>Unknown</StatusBadge>;
    default: return <StatusBadge tone="good">Finalized</StatusBadge>;
  }
}

type NoticeTone = Exclude<Tone, "neutral">;
export function Notice({ tone = "info", title, children, action }: { tone?: NoticeTone; title?: string; children?: ReactNode; action?: ReactNode }) {
  const Icon = toneIcons[tone];
  return (
    <div className="notice" data-tone={tone} role={tone === "bad" ? "alert" : undefined}>
      <Icon aria-hidden />
      <div>
        {title && <p className="font-medium">{title}</p>}
        {children && <div className={title ? "text-sm text-muted" : ""}>{children}</div>}
      </div>
      {action}
    </div>
  );
}

export const LoadingSkeleton = ({ lines = 3 }: { lines?: number }) => (
  <div role="status" className="grid gap-3">
    <span className="sr-only">Loading</span>
    {Array.from({ length: lines }, (_, i) => <span key={i} className="skeleton" style={{ width: `${92 - (i % 5) * 14}%` }} />)}
  </div>
);

export const Spinner = () => <LoaderCircle className="spin" aria-hidden />;

export const EmptyState = ({ icon: Icon, title, children, action }: { icon?: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) => (
  <div className="empty">
    {Icon && <Icon aria-hidden />}
    <p className="font-medium">{title}</p>
    {children && <p className="max-w-[60ch] text-muted">{children}</p>}
    {action && <div className="mt-4 flex flex-wrap gap-3">{action}</div>}
  </div>
);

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
      {isError && data !== undefined && <StatusBadge tone="warn">Stale</StatusBadge>}
      {dataUpdatedAt > 0 && <span>{formatTime(dataUpdatedAt / 1000)}</span>}
      <button type="button" className="mini-link" disabled={isFetching} onClick={() => refetch()}>
        <RefreshCw className={isFetching ? "spin" : ""} aria-hidden />
        {isFetching ? "Refreshing" : "Refresh"}
      </button>
    </span>
  );
}

export function ErrorState({ query, what }: { query: Read; what: string }) {
  if (!query.isError) return null;
  return (
    <Notice tone="bad" title={`${what} could not be read`} action={<button type="button" className="btn btn-secondary" onClick={() => query.refetch()}>Try again</button>}>
      {explain(query.error).message}
      {query.data !== undefined && " Older data stays on screen, marked as stale."}
    </Notice>
  );
}

// ----------------------------------------------------------- addresses, links

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button" className="copy" data-done={copied} title={copied ? "Copied" : `Copy ${label}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          // Clipboard blocked: the full value is still in the title and the link.
        }
      }}
    >
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      <span className="sr-only">{copied ? "Copied" : `Copy ${label}`}</span>
    </button>
  );
}

export function ExplorerLink({ kind, value, children }: { kind: "tx" | "address" | "block"; value: string; children?: ReactNode }) {
  return (
    <a href={explorerLink[kind](value)} target="_blank" rel="noreferrer" className="mono-link" title={value}>
      <span>{children ?? shorten(value)}</span>
      <ExternalLink aria-hidden />
      <span className="sr-only">(QMSScan, opens in a new tab)</span>
    </a>
  );
}

/** `full` for anything a person must compare before signing. */
export const AccountAddress = ({ value, full = false }: { value: Address; full?: boolean }) => (
  <span className="inline-flex max-w-full items-center gap-1">
    {full ? <span className="font-mono text-[0.8125rem] break-all">{value}</span> : <ExplorerLink kind="address" value={value} />}
    <CopyButton value={value} label="address" />
  </span>
);

/** Letters, not a logo: QGuard has no verified source for token artwork. */
export function TokenIcon({ symbol, native = false }: { symbol: string; native?: boolean }) {
  return <span className="token-icon" aria-hidden>{native ? <Coins className="size-4" /> : symbol.replace(/[^a-z0-9]/gi, "").slice(0, 2).toUpperCase() || "?"}</span>;
}
export const Token = ({ symbol, name, native }: { symbol: string; name?: string; native?: boolean }) => (
  <span className="token">
    <TokenIcon symbol={symbol} native={native} />
    <span className="min-w-0"><span className="block font-medium">{symbol}</span>{name && <span className="block text-sm text-muted">{name}</span>}</span>
  </span>
);

/** The address ring stays; the key cartridge in its corner is what changes. */
export function AccountGlyph({ freeze = "none", className = "size-14" }: { freeze?: FreezeState; className?: string }) {
  return (
    <svg viewBox="-56 -56 112 112" className={className} role="img" aria-label={freeze === "none" ? "Active account" : "Frozen account"}>
      <OpenRing />
      <Cartridge dashed={freeze !== "none"} />
    </svg>
  );
}

export function download(name: string, type: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  URL.revokeObjectURL(url);
}

// --------------------------------------------------------------------- fields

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

/**
 * For controls that are part of the static page. After a reload, Firefox puts back
 * their old value and whether they were disabled, before React runs and unnoticed
 * by it. A button could then look ready although sending is off.
 */
export const unrestored = { autoComplete: "off" };

export function AddressField({ label, hint, error, value, onChange, ...rest }: {
  label: string; hint?: ReactNode; error?: string | null; value: string; onChange: (value: string) => void;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value">) {
  // On a slow connection the field can be filled before React runs. React keeps
  // that text on screen but does not report it.
  const input = useRef<HTMLInputElement>(null);
  const adopt = useEffectEvent(() => {
    const typed = input.current?.value;
    if (typed && typed !== value) onChange(typed);
  });
  useEffect(() => adopt(), []);
  return (
    <Field label={label} hint={hint} error={addressError(value) ?? error}>
      {(props) => (
        <input
          ref={input} {...rest} {...props} className="input font-mono" value={value} placeholder="0x"
          spellCheck={false} autoComplete="off" autoCapitalize="off" onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

export function SelectField({ label, value, onChange, options, hint }: { label: string; value: string; onChange: (value: string) => void; options: (readonly [string, string])[]; hint?: ReactNode }) {
  return (
    <Field label={label} hint={hint}>
      {(props) => (
        <select {...props} {...unrestored} className="input" value={value} onChange={(event) => onChange(event.target.value)}>
          {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
        </select>
      )}
    </Field>
  );
}
