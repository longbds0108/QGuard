"use client";

import { FlaskConical, KeyRound, Layers, User, UserX } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { isAddressEqual, type Address } from "viem";
import { explain, formatDuration, shorten, type AccountVersion, type RecoveryAccountState } from "qguard-sdk";
import { useAction, type Action } from "../action";
import { FreezeBadge } from "../account-bits";
import { useWallet } from "../state";
import {
  AccountAddress, AccountGlyph, AddressField, addressOf, EmptyState, ErrorState, Facts, Freshness, LoadingSkeleton, Notice, Panel, Spinner, StatusBadge, unrestored,
} from "../ui";
import { recovery, rememberV2, useRecoveryAccount, useStateFinality, useV2Accounts, useV2Block } from "./state";

export const VersionBadge = ({ version }: { version: AccountVersion }) => (
  <StatusBadge tone={version === "1" ? "neutral" : "info"} icon={version === "1" ? Layers : FlaskConical}>
    Version {version}
  </StatusBadge>
);

/** On every page of version 2. It says what the code is, not how good it is. */
export function ExperimentalNotice() {
  return recovery ? (
    <Notice tone="warn" title="Experimental: Recovery V2 is an unaudited prototype">
      Use test assets only. Owner key, veto key and guardians all sign with ECDSA, so these accounts are not quantum-resistant.
    </Notice>
  ) : (
    <Notice tone="warn" title="Recovery V2 is not deployed on QMS Testnet">
      It is an unaudited prototype. These pages show what it asks for and how it works. Nothing can be created or sent until the project&apos;s owner approves a deployment.
    </Notice>
  );
}

/** In place of a form or an account while the contracts are not there. */
export const NotDeployed = ({ children }: { children: ReactNode }) => (
  <div className="surface">
    <EmptyState icon={FlaskConical} title="Not available on QMS Testnet yet" action={<Link href="/docs#recovery-v2" className="btn btn-secondary">Read how it works</Link>}>
      {children}
    </EmptyState>
  </div>
);

export type Part = "owner" | "veto" | "guardian";
export const partNames: Record<Part, string> = { owner: "Owner", veto: "Veto key", guardian: "Guardian" };
const walletNames: Record<Part, string> = { owner: "the owner wallet", veto: "the veto wallet", guardian: "a guardian wallet" };
export function partOf(account: RecoveryAccountState, who: Address | null): Part | null {
  if (!who) return null;
  if (account.signer && isAddressEqual(account.signer, who)) return "owner";
  if (isAddressEqual(account.vetoKey, who)) return "veto";
  return account.guardians.some((guardian) => isAddressEqual(guardian, who)) ? "guardian" : null;
}

/** The connected wallet's part, and why an action of some part is not possible now. */
export function useParts(account: RecoveryAccountState) {
  const { address, addresses } = useWallet();
  const blocked = useV2Block();
  const part = partOf(account, address);
  const need = (...parts: Part[]) =>
    blocked ?? (part && parts.includes(part) ? null : `Connect ${parts.map((p) => walletNames[p]).join(" or ")} to do this.`);
  /** For what the owner key signs and anybody may send. */
  const needOwner = blocked ?? (!account.signer ? "This account's validator is not supported here."
    : addresses.some((own) => isAddressEqual(own, account.signer!)) ? null : `Your wallet has not shared the owner key ${shorten(account.signer)}.`);
  return { address, part, blocked, need, needOwner };
}

/** One transaction from the connected wallet, for this account and these contracts. */
export function useV2Action(account: Pick<RecoveryAccountState, "address">) {
  const open = useAction();
  const { address } = useWallet();
  return (action: Omit<Action, "sender" | "account" | "on" | "label" | "rows"> & { label?: string; rows?: Action["rows"] }) =>
    open({
      ...action, label: action.label ?? action.title, sender: address!, account: account.address, on: recovery!,
      rows: [["Account", <AccountAddress key="account" value={account.address} full />], ...(action.rows ?? [])],
    });
}

/** Runs what a button prepares, and keeps its error next to the button. */
export function usePrepare() {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function prepare(work: () => Promise<void> | void) {
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      setProblem(explain(error).message);
    } finally {
      setBusy(false);
    }
  }
  return { problem, busy, prepare, setProblem };
}

export const ActionRow = ({ children, reason }: { children: ReactNode; reason?: string | null }) => (
  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">{children}{reason && <p className="text-sm text-muted">{reason}</p>}</div>
);

/** Every person who can act, each with whether they have. Never only a number. */
export const People = ({ list, done, you, doneText, openText }: {
  list: readonly Address[]; done: readonly Address[]; you: Address | null; doneText: string; openText: string;
}) => (
  <ul className="grid gap-2">
    {list.map((who) => {
      const has = done.some((other) => isAddressEqual(other, who));
      return (
        <li key={who} className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <AccountAddress value={who} />
          <StatusBadge tone={has ? "good" : "neutral"}>{has ? doneText : openText}</StatusBadge>
          {you && isAddressEqual(you, who) && <StatusBadge tone="info" icon={User}>You</StatusBadge>}
        </li>
      );
    })}
  </ul>
);

export const Tally = ({ count, needed }: { count: number; needed: number }) => (
  <span className="segments max-w-40" aria-hidden>{Array.from({ length: needed }, (_, i) => <i key={i} data-on={i < count} />)}</span>
);

export const delayText = (seconds: bigint) => formatDuration(Number(seconds));

export function FinalityOfState({ account }: { account: RecoveryAccountState }) {
  const { data, isError } = useStateFinality(account);
  if (isError) return <StatusBadge tone="warn">Unknown</StatusBadge>;
  if (!data) return <>Reading</>;
  return data.final ? <StatusBadge tone="good">Final</StatusBadge> : <StatusBadge tone="info">Newest change not final yet</StatusBadge>;
}

export function OpenV2Account({ title = "Open a version 2 account" }: { title?: string }) {
  const [text, setText] = useState("");
  const [address, setAddress] = useState<Address | null>(null);
  const query = useRecoveryAccount(address);
  const typed = addressOf(text);
  const missing = address && query.data === null ? "There is no version 2 account at this address." : null;
  return (
    <Panel title={title}>
      <form className="form" onSubmit={(event) => { event.preventDefault(); setAddress(typed); }}>
        <AddressField label="Account address" value={text} error={missing} onChange={(value) => { setText(value); setAddress(null); }} hint="For accounts you own, guard, or hold the veto key of." />
        {query.data && address && (
          // Anybody can create an account that names somebody else as its owner.
          <Notice
            tone="warn" title="Check the parties before you use it"
            action={<button type="button" className="btn btn-secondary" onClick={() => { rememberV2(address); setText(""); setAddress(null); }}>These are right, open it</button>}
          >
            Veto key {shorten(query.data.vetoKey)}, guardians {query.data.guardians.map((guardian) => shorten(guardian)).join(", ")}. Together they can replace the owner key.
          </Notice>
        )}
        {query.isError && address && <ErrorState query={query} what="The account" />}
        <button className="btn btn-secondary justify-self-start" {...unrestored} disabled={!recovery || !typed || (query.isFetching && address !== null)}>
          {query.isFetching && address ? <><Spinner />Checking</> : "Check account"}
        </button>
      </form>
    </Panel>
  );
}

/** Shows the chosen account, then hands its state to the page. */
export function WithRecoveryAccount({ children }: { children: (account: RecoveryAccountState) => ReactNode }) {
  const { accounts, selected } = useV2Accounts();
  const query = useRecoveryAccount(selected);
  const { address } = useWallet();
  if (!recovery) return <NotDeployed>This page works with a version 2 account, and none can exist before the contracts do.</NotDeployed>;
  if (!selected) {
    return (
      <div className="grid-main">
        <div className="surface">
          <EmptyState icon={UserX} title="No version 2 account selected" action={<Link href="/app/v2/create" className="btn btn-primary">Create an account</Link>}>
            Create one, or open one that you own or guard.
          </EmptyState>
        </div>
        <OpenV2Account />
      </div>
    );
  }
  const account = query.data;
  const part = account ? partOf(account, address) : null;
  return (
    <div className="stack">
      <div className="surface identity">
        <AccountGlyph freeze={account?.freeze} className="size-12" />
        <Facts items={[
          ["Smart account", <AccountAddress key="a" value={selected} />],
          ["Contract", <VersionBadge key="v" version="2" />],
          ["Status", account ? <FreezeBadge key="s" freeze={account.freeze} /> : account === null ? "Not found" : query.isError ? "Unknown" : "Reading"],
          ["Your part", part ? <StatusBadge key="p" tone="info" icon={part === "veto" ? KeyRound : User}>{partNames[part]}</StatusBadge> : address ? "None" : "No wallet"],
          ["Updated", <Freshness key="f" query={query} />],
          ...(accounts.length > 1 ? [["Switch", (
            <select key="w" className="input w-auto font-mono" aria-label="Version 2 account" value={selected} onChange={(event) => rememberV2(event.target.value as Address)}>
              {accounts.map((other) => <option key={other} value={other}>{shorten(other)}</option>)}
            </select>
          )] as [string, ReactNode]] : []),
        ]} />
      </div>
      <ErrorState query={query} what="The account" />
      {account === null && (
        <Notice tone="warn" title="There is no version 2 account at this address yet">
          If you just created it, wait for the transaction to land. Do not send anything to this address before then.
        </Notice>
      )}
      {account ? children(account) : query.isPending ? <div className="surface surface-body"><LoadingSkeleton lines={5} /></div> : null}
    </div>
  );
}
