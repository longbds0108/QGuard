"use client";

import { ArrowRight, Coins, FileKey, Image as ImageIcon, KeyRound, ScanSearch, ScanEye, TriangleAlert, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { isAddressEqual } from "viem";
import { formatAmount, formatTime, type Coverage, type Finding, type KnownApproval, type Scan, type TokenAsset } from "qguard-sdk";
import { useScan, useShared, useWallet } from "./state";
import {
  AccountAddress, AddressField, addressOf, DataTable, Disclosure, EmptyState, ErrorState, ExplorerLink, Facts, Freshness, LoadingSkeleton, Notice, PageHeader,
  Panel, Spinner, StatusBadge, Token, unrestored, type Tone,
} from "./ui";

export const accountTypes = {
  eoa: "Regular wallet (EOA)",
  delegated: "Wallet with delegated code (EIP-7702)",
  qguard: "QGuard account",
  contract: "Contract",
  unknown: "Unknown",
};
/** Three answers that must never be mixed up: seen, not seen here, not known. */
const exposures: Record<Scan["keyExposure"]["status"], { tone: Tone; label: string; text: string }> = {
  observed: { tone: "warn", label: "Observed", text: "The public key can be recovered from a transaction on QMS Testnet." },
  notObservedWithinCoverage: { tone: "info", label: "Not observed within coverage", text: "No transaction from this address was found on QMS Testnet. Other networks and signed messages were not checked." },
  unknown: { tone: "neutral", label: "Unknown", text: "This could not be checked." },
};

/** An unread balance is written as unknown, never as zero. */
export const tokenAmount = ({ balance, decimals }: Pick<TokenAsset, "balance" | "decimals">) =>
  balance === null ? "Unknown" : decimals === null ? `${balance} base units` : formatAmount(balance, decimals);

const heldAssets = (scan: Scan) => [
  { id: "native", symbol: "QMS", name: "Native asset", balance: scan.native === null ? "Unknown" : formatAmount(scan.native, 18), token: null as TokenAsset | null },
  ...scan.tokens.map((token) => ({ id: token.address as string, symbol: token.symbol, name: token.name, balance: tokenAmount(token), token })),
];
export const AssetTable = ({ scan }: { scan: Scan }) => (
  <DataTable
    label="Assets" rows={heldAssets(scan)} rowKey={({ id }) => id}
    columns={[
      { header: "Asset", cell: ({ symbol, name, token }) => <Token symbol={symbol} name={name} native={!token} /> },
      { header: "Contract", cell: ({ token }) => (token ? <ExplorerLink kind="address" value={token.address} /> : "None, native") },
      { header: "Balance", align: "right", cell: ({ balance, token }) => <span title={token?.problem}>{balance}</span> },
    ]}
  />
);

/** What a finding is about. The scanner itself only reports the finding. */
function categoryOf({ title }: Finding): { label: string; icon: LucideIcon } {
  if (/public key|outgoing transaction/i.test(title)) return { label: "Key exposure", icon: ScanEye };
  if (/approval/i.test(title)) return { label: "Approvals", icon: FileKey };
  if (/NFT/.test(title)) return { label: "Unsupported asset", icon: ImageIcon };
  if (/balance/i.test(title)) return { label: "Missing data", icon: Coins };
  if (/key controls|delegated code|does not recognize|account type/i.test(title)) return { label: "Account control", icon: KeyRound };
  return { label: "Other", icon: TriangleAlert };
}
const levels = { action: ["warn", "Act on this"], notice: ["info", "Know this"], info: ["neutral", "For reference"] } as const;

export const FindingsList = ({ findings }: { findings: Finding[] }) => (
  <>
    {findings.map((finding, i) => {
      const { label, icon: Icon } = categoryOf(finding);
      const [tone, level] = levels[finding.level];
      return (
        <Disclosure
          key={finding.title} open={i === 0}
          summary={<>
            <Icon className="size-5 flex-none text-muted" aria-hidden />
            <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <span className="min-w-0 sm:flex-1">
                <span className="block font-medium">{finding.title}</span>
                <span className="block text-sm text-muted">{label}</span>
              </span>
              <StatusBadge tone={tone}>{level}</StatusBadge>
            </span>
          </>}
        >
          <dl className="grid gap-3 sm:pl-8">
            <div><dt className="text-sm text-muted">Evidence</dt><dd className="break-words">{finding.evidence}</dd></div>
            {finding.action && <div><dt className="text-sm text-muted">Recommended action</dt><dd>{finding.action}</dd></div>}
          </dl>
        </Disclosure>
      );
    })}
  </>
);

const coverageBadge = { complete: ["good", "Checked"], partial: ["info", "Partly checked"], unavailable: ["neutral", "Not checked"] } as const;
export const ScanCoverage = ({ coverage }: { coverage: Coverage[] }) => (
  <Panel title="Data coverage" aside={<span className="text-sm text-muted">{coverage.filter(({ status }) => status === "complete").length} of {coverage.length} fully checked</span>} flush>
    {coverage.map(({ item, source, status, detail }) => (
      <Disclosure
        key={item}
        summary={<span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1"><span>{item}</span><StatusBadge tone={coverageBadge[status][0]}>{coverageBadge[status][1]}</StatusBadge></span>}
      >
        <p className="break-words">{detail}</p>
        <p className="mt-1 text-sm text-muted">Source: {source}</p>
      </Disclosure>
    ))}
  </Panel>
);

export const approvalsKnown = (scan: Scan | undefined) =>
  Boolean(scan?.coverage.some(({ item, status }) => item === "Token approvals" && status !== "unavailable"));

export const Approvals = ({ scan }: { scan: Scan }) => (
  <DataTable<KnownApproval>
    label="Approvals" rows={scan.approvals} rowKey={(a) => `${a.token}${a.spender}${a.via}`}
    empty={approvalsKnown(scan) ? "None observed within coverage." : "Unknown. Approvals could not be checked."}
    columns={[
      { header: "Token", cell: (a) => <ExplorerLink kind="address" value={a.token}>{a.symbol}</ExplorerLink> },
      { header: "Who can move it", cell: (a) => <ExplorerLink kind="address" value={a.spender} /> },
      { header: "Through", cell: (a) => (a.via === "permit2" ? `Permit2, until ${formatTime(a.expiration!)}` : "Token approval") },
      { header: "Limit (base units)", align: "right", cell: (a) => (a.unlimited ? <StatusBadge tone="warn">Unlimited</StatusBadge> : (a.amount?.toLocaleString("en-US") ?? "Unknown")) },
    ]}
  />
);

export function Scanner() {
  const { address } = useWallet();
  const { target, setTarget } = useShared();
  const [text, setText] = useState<string | null>(null);
  const subject = target ?? address;
  const query = useScan(subject);
  const scan = query.data;
  const value = text ?? subject ?? "";
  const valid = addressOf(value);
  const status: [Tone, string] = query.isFetching ? ["info", "Scanning"] : query.isError ? ["bad", scan ? "Failed, showing older data" : "Failed"] : scan ? (approvalsKnown(scan) && scan.native !== null ? ["good", "Complete"] : ["warn", "Finished with gaps"]) : ["neutral", "Not started"];

  return (
    <>
      <PageHeader title="Scanner">Find what an account exposes and what would have to move.</PageHeader>
      <div className="stack">
        <Panel title="Account to scan">
          <form
            className="field-row"
            onSubmit={(event) => {
              event.preventDefault();
              if (!valid) return;
              if (subject && isAddressEqual(valid, subject)) query.refetch();
              else setTarget(valid);
            }}
          >
            <AddressField label="Address" value={value} onChange={setText} hint="Any address works. Scanning only reads public data." />
            <button className="btn btn-primary" {...unrestored} disabled={!valid || query.isFetching}>
              {query.isFetching ? <><Spinner />Scanning</> : <><ScanSearch aria-hidden />Start scan</>}
            </button>
          </form>
          <div className="mt-4 border-t border-line pt-4">
            <Facts items={[
              ["Scan status", <StatusBadge key="s" tone={status[0]}>{status[1]}</StatusBadge>],
              ["Last scanned block", scan ? <ExplorerLink key="b" kind="block" value={`${scan.block.number}`}>{scan.block.number.toLocaleString("en-US")}</ExplorerLink> : "None"],
              ["Data coverage", scan ? `${scan.coverage.filter((c) => c.status === "complete").length} of ${scan.coverage.length} fully checked` : "None"],
              ["Scanned at", scan ? formatTime(scan.scannedAt) : "None"],
            ]} />
          </div>
        </Panel>
        <ErrorState query={query} what="This account" />
        {!subject && <div className="surface"><EmptyState icon={ScanSearch} title="Nothing scanned yet">Enter an address above, or connect a wallet to scan it.</EmptyState></div>}
        {subject && query.isPending && <div className="surface surface-body"><LoadingSkeleton lines={6} /></div>}
        {scan && <Result scan={scan} own={Boolean(address && isAddressEqual(scan.address, address))} aside={<Freshness query={query} />} />}
      </div>
    </>
  );
}

function Result({ scan, own, aside }: { scan: Scan; own: boolean; aside: ReactNode }) {
  const exposure = exposures[scan.keyExposure.status];
  return (
    <>
      <div className="grid-main">
        <div className="stack">
          <Panel title="Findings" aside={<span className="text-sm text-muted">{scan.findings.length} found</span>} flush>
            {scan.findings.length ? <FindingsList findings={scan.findings} /> : <p className="surface-body text-muted">Nothing to report within coverage.</p>}
          </Panel>
          <Panel title="Assets" flush><AssetTable scan={scan} /></Panel>
          <Panel title="Approvals" flush><Approvals scan={scan} /></Panel>
        </div>
        <div className="stack">
          <Panel title="Account" aside={aside}>
            <dl className="rows">
              <div><dt>Address</dt><dd><AccountAddress value={scan.address} /></dd></div>
              <div><dt>Account type</dt><dd>{accountTypes[scan.accountType]}{scan.delegate && <> to <ExplorerLink kind="address" value={scan.delegate} /></>}</dd></div>
              <div><dt>Authentication</dt><dd>{scan.authentication === "unknown" ? "Unknown" : scan.authentication}</dd></div>
              <div>
                <dt>Public key exposure</dt>
                <dd className="grid grid-cols-1 justify-items-start gap-1">
                  <StatusBadge tone={exposure.tone}>{exposure.label}</StatusBadge>
                  <span className="text-sm text-muted">{exposure.text}</span>
                  {scan.keyExposure.txHash && <ExplorerLink kind="tx" value={scan.keyExposure.txHash} />}
                </dd>
              </div>
            </dl>
            <div className="mt-4">
              {scan.accountType === "qguard"
                ? <Notice tone="good">This is already a QGuard account.</Notice>
                : own
                  ? <Link href="/app/migration" className="btn btn-primary w-full">Create migration plan<ArrowRight aria-hidden /></Link>
                  : <p className="text-sm text-muted">To move assets from this address, connect its wallet.</p>}
            </div>
          </Panel>
          <ScanCoverage coverage={scan.coverage} />
        </div>
      </div>
    </>
  );
}
