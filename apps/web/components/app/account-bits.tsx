"use client";

import { Snowflake, WalletCards } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { Address } from "viem";
import { accountAbi } from "@/lib/qguard/abi";
import type { AccountState } from "@/lib/qguard/account";
import { shorten } from "@/lib/qguard/format";
import type { SigningContext } from "@/lib/qguard/typed-data";
import { live, reader, rememberAccount, useAccounts, useAccountState } from "./state";
import { AccountAddress, AccountGlyph, EmptyState, ErrorState, Facts, Freshness, LoadingSkeleton, Notice, StatusBadge } from "./ui";

/** Long enough to sign twice and switch keys, short enough not to linger. */
const SIGNATURE_LIFETIME = 60n * 60n;

/** Reads nonce, epoch and chain time right before something is signed. */
export async function signingContext(account: AccountState): Promise<SigningContext> {
  const read = { address: account.address, abi: accountAbi } as const;
  const [nonce, keyEpoch, block] = await Promise.all([
    reader.readContract({ ...read, functionName: "nonce" }),
    reader.readContract({ ...read, functionName: "keyEpoch" }),
    reader.getBlock({ blockTag: "latest" }),
  ]);
  return {
    account: account.address, chainId: live!.chainId, instanceId: live!.instanceId,
    nonce, keyEpoch, deadline: block.timestamp + SIGNATURE_LIFETIME,
  };
}
export const authOf = ({ nonce, keyEpoch, deadline }: SigningContext) => ({ nonce, keyEpoch, deadline });

export function AccountSelector({ accounts, selected }: { accounts: Address[]; selected: Address }) {
  if (accounts.length < 2) return null;
  return (
    <label className="flex items-center gap-3 text-sm">
      <span className="text-muted">Account</span>
      <select className="input w-auto font-mono" value={selected} onChange={(event) => rememberAccount(event.target.value as Address)}>
        {accounts.map((account) => <option key={account} value={account}>{shorten(account)}</option>)}
      </select>
    </label>
  );
}

export const freezeText = {
  none: "Active",
  owner: "Frozen by the owner key",
  guardians: "Frozen by guardians",
} as const;
export const FreezeBadge = ({ freeze }: { freeze: AccountState["freeze"] }) =>
  freeze === "none"
    ? <StatusBadge tone="good">{freezeText.none}</StatusBadge>
    : <StatusBadge tone="warn" icon={Snowflake}>{freezeText[freeze]}</StatusBadge>;
export const validatorName = (account: AccountState) => (account.signer ? "ECDSA" : "Unknown validator");

/** Shows the chosen account, then hands its state to the page. */
export function WithAccount({ children }: { children: (account: AccountState) => ReactNode }) {
  const { accounts, selected } = useAccounts();
  const query = useAccountState(selected);

  if (!live) {
    return (
      <div className="surface">
        <EmptyState icon={WalletCards} title="No smart accounts exist yet" action={<Link href="/app/scanner" className="btn btn-secondary">Scan an account</Link>}>
          The QGuard contracts have to be deployed to QMS Testnet first.
        </EmptyState>
      </div>
    );
  }
  if (!selected) {
    return (
      <div className="surface">
        <EmptyState icon={WalletCards} title="No smart account selected" action={<Link href="/app/account" className="btn btn-primary">Create or open an account</Link>}>
          Create one, or open an account you control or guard by its address.
        </EmptyState>
      </div>
    );
  }
  const account = query.data;
  return (
    <div className="stack">
      <div className="surface identity">
        <AccountGlyph freeze={account?.freeze} className="size-12" />
        <Facts items={[
          ["Smart account", <AccountAddress key="a" value={selected} />],
          ["Status", account ? <FreezeBadge freeze={account.freeze} /> : account === null ? "Not found" : query.isError ? "Unknown" : "Reading"],
          ["Key epoch", account ? account.keyEpoch.toString() : query.isError ? "Unknown" : account === null ? "None" : "Reading"],
          ["Updated", <Freshness key="f" query={query} />],
          ...(accounts.length > 1 ? [["Switch", <AccountSelector key="s" accounts={accounts} selected={selected} />] as [string, ReactNode]] : []),
        ]} />
      </div>
      <ErrorState query={query} what="The account" />
      {account === null && (
        <Notice tone="warn" title="There is no smart account at this address yet">
          If you just created it, wait for the transaction to land. Do not send anything to this address before then.
        </Notice>
      )}
      {account ? children(account) : query.isPending ? <div className="surface surface-body"><LoadingSkeleton lines={5} /></div> : null}
    </div>
  );
}
