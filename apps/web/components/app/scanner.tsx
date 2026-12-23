"use client";

import Link from "next/link";
import { isAddressEqual } from "viem";
import { formatAmount, formatTime } from "@/lib/qguard/format";
import type { Coverage, Finding, KnownApproval, TokenAsset } from "@/lib/qguard/scanner";
import { ScanForm } from "./overview";
import { useScan, useShared, useWallet } from "./state";
import { AddressText, Badge, Empty, ExplorerLink, Freshness, Notice, PageHead, ReadError, Rows, Section, Skeleton } from "./ui";

const accountTypes = {
  eoa: "Regular wallet (EOA)",
  delegated: "Wallet with delegated code (EIP-7702)",
  qguard: "QGuard account",
  contract: "Contract",
  unknown: "Unknown",
};
const exposures = {
  observed: "Seen on QMS Testnet",
  notObservedWithinCoverage: "Not seen on QMS Testnet. Other places were not checked.",
  unknown: "Unknown",
};

/** An unread balance is written as unknown, never as zero. */
export const tokenAmount = ({ balance, decimals }: Pick<TokenAsset, "balance" | "decimals">) =>
  balance === null ? "Unknown" : decimals === null ? `${balance} base units` : formatAmount(balance, decimals);

export function AssetTable({ native, tokens }: { native: bigint | null; tokens: TokenAsset[] }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>Asset</th><th>Contract</th><th className="num">Balance</th></tr></thead>
        <tbody>
          <tr>
            <td data-label="Asset">QMS</td><td data-label="Contract">Native</td>
            <td data-label="Balance" className="num">{native === null ? "Unknown" : formatAmount(native, 18)}</td>
          </tr>
          {tokens.map((token) => (
            <tr key={token.address}>
              <td data-label="Asset"><span>{token.symbol}{token.origin === "manual" && <span className="text-sm text-muted"> added by you</span>}</span></td>
              <td data-label="Contract"><ExplorerLink kind="address" value={token.address} /></td>
              <td data-label="Balance" className="num" title={token.problem}>{tokenAmount(token)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const levels = { action: ["warn", "Act on this"], notice: ["wait", "Know this"], info: ["wait", "For reference"] } as const;
export const FindingsList = ({ findings }: { findings: Finding[] }) => (
  <ul className="list">
    {findings.map(({ level, title, evidence, action }) => (
      <li key={title}>
        <div className="title-row">
          <h3 className="font-medium">{title}</h3>
          <Badge tone={levels[level][0]}>{levels[level][1]}</Badge>
        </div>
        <p className="mt-1 break-words text-muted">{evidence}</p>
        {action && <p className="mt-1">{action}</p>}
      </li>
    ))}
  </ul>
);

const coverageBadge = { complete: ["good", "Checked"], partial: ["wait", "Partly checked"], unavailable: ["warn", "Not checked"] } as const;
export const ScanCoverage = ({ coverage }: { coverage: Coverage[] }) => (
  <ul className="list">
    {coverage.map(({ item, source, status, detail }) => (
      <li key={item}>
        <div className="title-row">
          <h3 className="font-medium">{item}</h3>
          <Badge tone={coverageBadge[status][0]}>{coverageBadge[status][1]}</Badge>
        </div>
        <p className="mt-1 text-muted">{detail}</p>
        <p className="mt-1 text-sm text-muted">Source: {source}</p>
      </li>
    ))}
  </ul>
);

export function Approvals({ approvals }: { approvals: KnownApproval[] }) {
  if (approvals.length === 0) return <p className="text-muted">None found within the coverage below.</p>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>Token</th><th>Who can move it</th><th>Through</th><th className="num">Limit (base units)</th></tr></thead>
        <tbody>
          {approvals.map((a) => (
            <tr key={`${a.token}${a.spender}${a.via}`}>
              <td data-label="Token"><ExplorerLink kind="address" value={a.token}>{a.symbol}</ExplorerLink></td>
              <td data-label="Who can move it"><ExplorerLink kind="address" value={a.spender} /></td>
              <td data-label="Through">{a.via === "permit2" ? `Permit2, until ${formatTime(a.expiration!)}` : "Token approval"}</td>
              <td data-label="Limit" className="num">{a.unlimited ? "Unlimited" : (a.amount?.toLocaleString("en-US") ?? "Unknown")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Scanner() {
  const { address } = useWallet();
  const { target } = useShared();
  const subject = target ?? address;
  const query = useScan(subject);
  const scan = query.data;
  const own = Boolean(scan && address && isAddressEqual(scan.address, address));

  return (
    <>
      <PageHead title="Scanner">
        Reads public data only. The result lists what was checked and what was not. It is not a safety rating.
      </PageHead>
      <ScanForm />
      <div className="mt-8">
        {!subject && <Empty title="Nothing scanned yet">Enter an address above, or connect a wallet to scan it.</Empty>}
        <div className="app-stack"><ReadError query={query} what="This account" /></div>
        {subject && query.isPending && <Skeleton lines={5} />}
        {scan && (
          <>
            <Section title="Result" aside={<Freshness query={query} />}>
              <Rows rows={[
                ["Address", <AddressText key="a" value={scan.address} />],
                ["Account type", <>{accountTypes[scan.accountType]}{scan.delegate && <> to <ExplorerLink kind="address" value={scan.delegate} /></>}</>],
                ["Authentication", scan.authentication],
                ["Public key", <>{exposures[scan.keyExposure.status]}{scan.keyExposure.txHash && <> in <ExplorerLink kind="tx" value={scan.keyExposure.txHash} /></>}</>],
                ["Block", <ExplorerLink key="b" kind="block" value={`${scan.block.number}`}>{scan.block.number.toLocaleString("en-US")}</ExplorerLink>],
              ]} />
              <div className="mt-6">
                {scan.accountType === "qguard" ? (
                  <Notice tone="good">This is already a QGuard account.</Notice>
                ) : own ? (
                  <Link href="/app/migration" className="btn btn-primary btn-sm">Create migration plan</Link>
                ) : (
                  <p className="text-muted">To move assets from this address, connect its wallet.</p>
                )}
              </div>
            </Section>
            <Section title="Findings"><FindingsList findings={scan.findings} /></Section>
            <Section title="Assets"><AssetTable native={scan.native} tokens={scan.tokens} /></Section>
            <Section title="Approvals"><Approvals approvals={scan.approvals} /></Section>
            <Section title="What was checked"><ScanCoverage coverage={scan.coverage} /></Section>
          </>
        )}
      </div>
    </>
  );
}
