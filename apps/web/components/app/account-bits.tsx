"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { Address } from "viem";
import { accountAbi } from "@/lib/qguard/abi";
import type { AccountState } from "@/lib/qguard/account";
import { shorten } from "@/lib/qguard/format";
import type { SigningContext } from "@/lib/qguard/typed-data";
import { live, reader, rememberAccount, useAccounts, useAccountState } from "./state";
import { AccountGlyph, AddressText, Badge, Empty, Freshness, Notice, ReadError, Skeleton } from "./ui";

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

/** Shows the chosen account, then hands its state to the page. */
export function WithAccount({ children }: { children: (account: AccountState) => ReactNode }) {
  const { accounts, selected } = useAccounts();
  const query = useAccountState(selected);

  if (!live) {
    return <Empty title="No QGuard accounts exist yet">The contracts have to be deployed to QMS Testnet first. You can scan an account in the meantime.</Empty>;
  }
  if (!selected) {
    return (
      <Empty title="No QGuard account selected" action={<Link href="/app/account" className="btn btn-primary btn-sm">Create or open an account</Link>}>
        Create one, or open an account you already control or guard by its address.
      </Empty>
    );
  }
  const account = query.data;
  return (
    <>
      <div className="account-card">
        <AccountGlyph freeze={account?.freeze} />
        <div className="min-w-0 flex-1 basis-64">
          <AddressText value={selected} />
          <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            {account ? (
              <>
                <Badge tone={account.freeze === "none" ? "good" : "warn"}>{freezeText[account.freeze]}</Badge>
                <span>Key epoch <span className="font-mono">{account.keyEpoch.toString()}</span></span>
                <span className="text-muted">{account.signer ? "ECDSA key" : "Unknown validator"}, not quantum-resistant</span>
              </>
            ) : query.isPending ? <span className="text-muted">Reading the account</span> : null}
          </p>
        </div>
        <div className="grid gap-2">
          <AccountSelector accounts={accounts} selected={selected} />
          <Freshness query={query} />
        </div>
      </div>
      <div className="app-stack">
        <ReadError query={query} what="The account" />
        {account === null && (
          <Notice tone="warn" title="There is no QGuard account at this address yet">
            If you just created it, wait for the transaction to land. Do not send anything to this address before then.
          </Notice>
        )}
      </div>
      {account ? children(account) : query.isPending ? <Skeleton /> : null}
    </>
  );
}
