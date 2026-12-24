"use client";

import { Gauge } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import type { Address } from "viem";
import { formatTime, shorten, type AccountIdentity, type AccountState, type RecoveryAccountState } from "qguard-sdk";
import { FreezeBadge } from "../account-bits";
import { useAccounts, useAccountState, useHeads } from "../state";
import {
  AccountAddress, AddressField, addressOf, DataTable, EmptyState, ErrorState, ExplorerLink, Freshness, LoadingSkeleton, Notice, PageHeader, Panel, Rows, StatusBadge,
  unrestored,
} from "../ui";
import { delayText, ExperimentalNotice, FinalityOfState, VersionBadge } from "./bits";
import { eventTextV2 } from "./events";
import { isOpenRequest, statusBadge } from "./requests";
import { useIdentity, usePolicyChanges, useRecoveryAccount, useRecoveryRequests, useV2Accounts } from "./state";

type Limit = ["bad" | "note", string, string];

/** Facts about one account of either version, all from the chain. No score: it would claim more than anybody measured. */
export function AccountSecurity() {
  const v1 = useAccounts().selected;
  const v2 = useV2Accounts().selected;
  const [text, setText] = useState("");
  const [asked, setAsked] = useState<Address | null>(null);
  const address = asked ?? v2 ?? v1;
  const typed = addressOf(text);
  const identity = useIdentity(address);
  return (
    <>
      <PageHeader title="Account security">What protects an account, who can act, and what is still open.</PageHeader>
      <div className="stack">
        <ExperimentalNotice />
        <Panel title="Account">
          <form className="form" onSubmit={(event) => { event.preventDefault(); setAsked(typed); }}>
            <AddressField label="Account address" value={text} onChange={setText} hint="Version 1 or 2. Empty shows the account you use." />
            <button className="btn btn-secondary justify-self-start" {...unrestored} disabled={!typed}>Show account</button>
          </form>
        </Panel>
        {!address ? (
          <div className="surface"><EmptyState icon={Gauge} title="No account to show">Enter an address above, or connect a wallet that has a QGuard account.</EmptyState></div>
        ) : (
          <>
            <ErrorState query={identity} what="The account's version" />
            {!identity.data ? !identity.isError && <div className="surface surface-body"><LoadingSkeleton lines={5} /></div>
              : identity.data.status !== "recognized" ? <Unrecognized address={address} identity={identity.data} />
                : identity.data.version === "2" ? <VersionTwo key={address} address={address} /> : <VersionOne key={address} address={address} />}
          </>
        )}
      </div>
    </>
  );
}

function Unrecognized({ address, identity }: { address: Address; identity: Exclude<AccountIdentity, { status: "recognized" }> }) {
  const [title, text] = {
    "not-an-account": ["This is not a QGuard account", "There is no account contract at this address."],
    "unknown-implementation": ["Unknown contract", "It is a clone of a contract that is in no QGuard manifest. Do not send anything there."],
    "not-initialized": ["This account was never set up", "It has no key. Anything sent there would be lost."],
    mismatch: ["This account contradicts its manifest", identity.status === "mismatch" ? identity.reason : ""],
  }[identity.status];
  return <Notice tone={identity.status === "not-an-account" ? "info" : "bad"} title={title}>{shorten(address)}. {text}</Notice>;
}

const Parties = ({ list }: { list: readonly Address[] }) => <span className="grid gap-1">{list.map((who) => <AccountAddress key={who} value={who} />)}</span>;

/** Who has to agree to what. It is the contract's rule, not a rating. */
const Rules = ({ rules }: { rules: [string, ReactNode][] }) => <Panel title="Who can do what"><Rows rows={rules} /></Panel>;
/** `bad` marks what a single stolen key can do. */
export const LimitList = ({ items }: { items: Limit[] }) => (
  <ul className="list">
    {items.map(([tone, title, text]) => (
      <li key={title} className="grid justify-items-start gap-1">
        <p className="font-medium">{title}</p>
        <p className="text-sm text-muted">{text}</p>
        {tone === "bad" && <StatusBadge tone="bad">One stolen key is enough</StatusBadge>}
      </li>
    ))}
  </ul>
);
const Limits = ({ items }: { items: Limit[] }) => <Panel title="Limits of this account"><LimitList items={items} /></Panel>;

function VersionOne({ address }: { address: Address }) {
  const query = useAccountState(address);
  const account = query.data;
  if (!account) return query.isError ? <ErrorState query={query} what="The account" /> : <div className="surface surface-body"><LoadingSkeleton lines={5} /></div>;
  return (
    <div className="grid-halves">
      <Panel title="Protection" aside={<Freshness query={query} />}>
        <Rows rows={[
          ["Account", <AccountAddress key="a" value={address} />],
          ["Contract", <VersionBadge key="v" version="1" />],
          ["Owner key", account.signer ? <AccountAddress key="o" value={account.signer} /> : "Unknown validator"],
          ["Veto key", "None in version 1"],
          ["Guardians", <Parties key="g" list={account.guardians} />],
          ["Approvals needed", `${account.threshold} of ${account.guardians.length}`],
          ["Recovery delay", delayText(account.recoveryDelay)],
          ["Status", <FreezeBadge key="f" freeze={account.freeze} />],
        ]} />
        <div className="mt-5 flex flex-wrap gap-3">
          <Link href="/app/security" className="btn btn-secondary">Key and freeze</Link>
          <Link href="/app/recovery" className="btn btn-secondary">Recovery</Link>
        </div>
      </Panel>
      <Limits items={v1Limits(account)} />
    </div>
  );
}

const ecdsa: Limit = ["note", "Not quantum-resistant", "Every key here uses ECDSA. A large quantum computer could compute a key once its public key is on chain."];
const unaudited: Limit = ["note", "Not audited", "Nobody outside the project has reviewed these contracts. Use test assets only."];

/** From docs/audit/recovery-v2/findings.md. Shared with the page that moves accounts. */
export const v1Limits = (account: Pick<AccountState, "guardians" | "threshold">): Limit[] => [
  ["bad", "A stolen owner key blocks recovery", "The owner key can cancel every recovery, so a thief can keep the account locked for good."],
  ["bad", "A stolen owner key replaces guardians", "The owner key alone can change all guardians at once, until they have frozen the account."],
  ...(account.threshold * 2n <= BigInt(account.guardians.length)
    ? [["note", "Two groups of guardians can disagree", "The threshold is half of the guardians or less, so one group can undo what another decides."] as Limit] : []),
  unaudited, ecdsa,
];

const v2Limits = (account: RecoveryAccountState): Limit[] => [
  ["note", "Prototype", "Version 2 may still change. An account cannot be upgraded, so a new version means a new address."],
  account.lossRecoveryDelay === 0n
    ? ["note", "Two lost keys lock it for good", "Guardians cannot recover alone. If owner key and veto key are both lost, nobody can."]
    : ["note", "Guardians can recover alone", `If neither key is used for ${delayText(account.lossRecoveryDelay)}, guardians who work together can take the account. Use it, or show a sign of life, more often than that.`],
  ["note", "Changes to guardians have no waiting time", "Once the second party agrees, a new guardian or veto key counts at once."],
  ["note", "Two parties working together win", "The design protects against one stolen or hostile party, not against two."],
  unaudited, ecdsa,
];

function VersionTwo({ address }: { address: Address }) {
  const query = useRecoveryAccount(address);
  const account = query.data;
  if (!account) return query.isError ? <ErrorState query={query} what="The account" /> : <div className="surface surface-body"><LoadingSkeleton lines={5} /></div>;
  const alone = account.lossRecoveryDelay > 0n;
  return (
    <>
      <ErrorState query={query} what="The account" />
      <div className="grid-halves">
        <Panel title="Protection" aside={<Freshness query={query} />}>
          <Rows rows={[
            ["Account", <AccountAddress key="a" value={address} />],
            ["Contract", <VersionBadge key="v" version="2" />],
            ["Owner key", account.signer ? <AccountAddress key="o" value={account.signer} /> : "Unknown validator"],
            ["Veto key", <AccountAddress key="k" value={account.vetoKey} />],
            ["Guardians", <Parties key="g" list={account.guardians} />],
            ["Approvals needed", `${account.threshold} of ${account.guardians.length}`],
            ["Recovery delay", delayText(account.recoveryDelay)],
            ["Guardians alone", alone ? `After ${delayText(account.lossRecoveryDelay)} without use` : "Never"],
            ...(alone ? [["Last sign of life", account.lastSignOfLife ? formatTime(account.lastSignOfLife) : "None yet"] as [string, string]] : []),
            ["Status", <FreezeBadge key="f" freeze={account.freeze} />],
            ["Finality", <FinalityOfState key="n" account={account} />],
          ]} />
        </Panel>
        <div className="stack">
          <Open account={account} />
          <Rules rules={[
            ["Send assets", "Owner key"],
            ["Replace the owner key", "Owner key, with proof by the new key"],
            ["Recover a lost owner key", `${account.threshold} guardians and the veto key, then ${delayText(account.recoveryDelay)}`],
            ["Refuse a recovery", `Veto key, or ${account.threshold} guardians`],
            ["Change guardians or veto key", `Owner key, and either the veto key or ${account.threshold} guardians`],
            ["Freeze", `Owner key, or ${account.threshold} guardians`],
            ["Lift a guardian freeze", `${account.threshold} guardians`],
          ]} />
        </div>
        <Limits items={v2Limits(account)} />
        <RecentEvents account={account} />
      </div>
    </>
  );
}

function Open({ account }: { account: RecoveryAccountState }) {
  const requests = useRecoveryRequests(account);
  const changes = usePolicyChanges(account);
  const heads = useHeads();
  const open = (requests.query.data ?? []).filter(isOpenRequest);
  const pending = (changes.query.data ?? []).filter(({ status }) => status === "collecting" || status === "unknown");
  const reading = !requests.query.data || !changes.query.data;
  const failed = requests.history.isError || requests.query.isError || changes.query.isError;
  return (
    <Panel title="Waiting for somebody">
      <div className="stack stack-tight">
        {requests.history.data?.problem && <Notice tone="warn" title="Something may be missing">{requests.history.data.problem}</Notice>}
        <Rows rows={[
          ["Recoveries", failed ? "Unknown" : reading ? "Reading" : open.length === 0 ? "None open" : (
            <span key="r" className="grid justify-items-start gap-2">
              {open.map(({ id, status, executableAt }) => (
                <span key={id} className="grid gap-1">
                  <StatusBadge tone={statusBadge[status][0]}>{statusBadge[status][1]}</StatusBadge>
                  {status === "waiting" && executableAt && <span className="text-sm text-muted">Can be finalized {formatTime(executableAt)}</span>}
                </span>
              ))}
              <Link href="/app/v2/recovery" className="mini-link">Open Recovery Center</Link>
            </span>
          )],
          ["Changes of guardians or veto key", failed ? "Unknown" : reading ? "Reading" : pending.length === 0 ? "None that guardians voted on" : (
            <span key="c" className="grid justify-items-start gap-2">
              {pending.map(({ hash, approvedBy }) => <span key={hash}>{approvedBy.length} of {account.threshold.toString()} guardians agreed</span>)}
              <Link href="/app/v2/guardians" className="mini-link">Open Keys and Guardians</Link>
            </span>
          )],
          ["Finalized block", heads.data ? <ExplorerLink key="b" kind="block" value={heads.data.finalized.number.toString()}>{heads.data.finalized.number.toLocaleString("en-US")}</ExplorerLink> : "Reading"],
        ]} />
      </div>
    </Panel>
  );
}

function RecentEvents({ account }: { account: RecoveryAccountState }) {
  const { history } = useRecoveryRequests(account);
  const events = [...(history.data?.events ?? [])].reverse().slice(0, 10);
  return (
    <Panel title="Latest events" aside={<Freshness query={history} />} flush>
      {history.isError ? <div className="surface-body"><ErrorState query={history} what="The history" /></div>
        : !history.data ? <div className="surface-body"><LoadingSkeleton /></div> : (
          <DataTable
            label="Latest events" rows={events} rowKey={({ transactionHash, logIndex }) => `${transactionHash}${logIndex}`} empty="No events found."
            columns={[
              { header: "Event", cell: (event) => eventTextV2(event) },
              { header: "Transaction", cell: ({ transactionHash }) => <ExplorerLink kind="tx" value={transactionHash} /> },
            ]}
          />
        )}
    </Panel>
  );
}
