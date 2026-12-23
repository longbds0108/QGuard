"use client";

import { Coins, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { encodeFunctionData, erc20Abi, isAddressEqual, parseUnits, type Address } from "viem";
import { testTokenAbi } from "@/lib/qguard/abi";
import { explain, isEndpointFailure } from "@/lib/qguard/errors";
import { formatAmount } from "@/lib/qguard/format";
import type { TokenAsset } from "@/lib/qguard/scanner";
import { useAction } from "./action";
import { AccountSelector } from "./account-bits";
import { StepBadge } from "./migration-status";
import { Approvals, approvalsKnown, tokenAmount } from "./scanner";
import { live, reader, save, useAccounts, useSaved, useScan, useWallet, useWriteBlock } from "./state";
import {
  AccountAddress, AddressField, addressOf, DataTable, EmptyState, ErrorState, ExplorerLink, Facts, Field, Freshness, LoadingSkeleton, Notice, PageHeader, Panel,
  SelectField, Spinner, StatusBadge, Token,
} from "./ui";
import { WalletConnect } from "./wallet";

interface Row {
  id: string;
  symbol: string;
  name: string;
  token: Address | null;
  source: string;
  destination: string;
  inSource: boolean;
  inDestination: boolean;
  added: boolean;
}

export function Assets() {
  const { address } = useWallet();
  const { accounts, selected } = useAccounts();
  const { plans, tokens: added } = useSaved();
  const source = useScan(address);
  const account = useScan(selected);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");

  const read = (scan: typeof source, who: Address | null, token: Address | null): { text: string; held: boolean } => {
    if (!who) return { text: scan === source ? "No wallet" : "No account", held: false };
    if (!scan.data) return { text: scan.isError ? "Unknown" : "Reading", held: false };
    if (!token) return { text: scan.data.native === null ? "Unknown" : formatAmount(scan.data.native, 18), held: scan.data.native !== 0n };
    const found = scan.data.tokens.find((t) => t.address === token);
    if (found) return { text: tokenAmount(found), held: found.balance !== 0n };
    // The other scan found this token. Its absence here means zero only if this scan's list is complete.
    const complete = scan.data.coverage.some(({ item, status }) => item === "ERC-20 balances" && status === "complete");
    return { text: complete ? "0" : "Unknown", held: false };
  };
  const tokens = new Map<Address, TokenAsset>();
  [...(source.data?.tokens ?? []), ...(account.data?.tokens ?? [])].forEach((token) => tokens.set(token.address, token));
  const rows = [{ symbol: "QMS", name: "Native asset", address: null }, ...tokens.values()].map(({ symbol, name, address: token }): Row => {
    const from = read(source, address, token);
    const to = read(account, selected, token);
    return {
      id: token ?? "native", symbol, name, token, source: from.text, destination: to.text, inSource: from.held, inDestination: to.held,
      added: Boolean(token && added.some((t) => isAddressEqual(t, token))),
    };
  });
  const wanted = search.trim().toLowerCase();
  const shown = rows.filter((row) =>
    (!wanted || [row.symbol, row.name, row.token ?? ""].some((text) => text.toLowerCase().includes(wanted)))
    && (filter === "all" || (filter === "source" ? row.inSource : filter === "destination" ? row.inDestination : row.added)));
  /** The newest plan between these two accounts that includes the asset. */
  const stepOf = (token: Address | null) =>
    address && selected
      ? plans.filter((plan) => isAddressEqual(plan.source, address) && isAddressEqual(plan.destination, selected))
        .flatMap(({ steps }) => steps).find(({ asset }) => (asset.token && token ? isAddressEqual(asset.token, token) : asset.token === token))
      : undefined;
  const canPlan = Boolean(address && selected);

  return (
    <>
      <PageHeader title="Assets" action={canPlan && <Link href="/app/migration" className="btn btn-primary">Open migration</Link>}>
        What your wallet and your smart account hold, side by side.
      </PageHeader>
      <div className="stack">
        {!address && !selected ? (
          <div className="surface"><EmptyState icon={Coins} title="No wallet connected" action={<WalletConnect />}>Connect the wallet you want to migrate to see its assets.</EmptyState></div>
        ) : (
          <>
            <ErrorState query={source} what="Your wallet's assets" />
            <ErrorState query={account} what="Your smart account's assets" />
            <div className="surface surface-body">
              <Facts items={[
                ["Source wallet", address ? <AccountAddress key="s" value={address} /> : "Not connected"],
                ["Destination smart account", selected ? <AccountAddress key="d" value={selected} /> : <Link key="d" href="/app/account" className="mini-link">Create or open one</Link>],
                ["Native QMS in the source", read(source, address, null).text],
                ["Known approvals", !address ? "None" : !source.data ? (source.isError ? "Unknown" : "Reading") : approvalsKnown(source.data) ? `${source.data.approvals.length}` : "Unknown"],
                ...(accounts.length > 1 && selected ? [["Switch", <AccountSelector key="a" accounts={accounts} selected={selected} />] as [string, React.ReactNode]] : []),
              ]} />
            </div>
            <Panel title="Balances" aside={<Freshness query={address ? source : account} />} flush>
              <div className="toolbar">
                <Field label="Search">
                  {(props) => <input {...props} type="search" className="input" placeholder="Name, symbol or address" value={search} onChange={(event) => setSearch(event.target.value)} />}
                </Field>
                <SelectField label="Show" value={filter} onChange={setFilter} options={[["all", "All assets"], ["source", "In the source wallet"], ["destination", "In the smart account"], ["added", "Added by you"]]} />
              </div>
              {(address && source.isPending) || (selected && account.isPending) ? <div className="surface-body"><LoadingSkeleton lines={4} /></div> : (
                <DataTable
                  label="Balances" rows={shown} rowKey={({ id }) => id} empty="No asset matches this search."
                  columns={[
                    { header: "Token", cell: ({ symbol, name, token }) => <Token symbol={symbol} name={name} native={!token} /> },
                    { header: "Contract", cell: ({ token }) => (token ? <ExplorerLink kind="address" value={token} /> : "None, native") },
                    { header: "Source balance", align: "right", cell: ({ source: text }) => text },
                    { header: "Destination balance", align: "right", cell: ({ destination }) => destination },
                    {
                      header: "Migration", cell: ({ token }) => {
                        const step = stepOf(token);
                        return step ? <StepBadge status={step.status} /> : <StatusBadge tone="neutral">Not planned</StatusBadge>;
                      },
                    },
                    {
                      header: "Actions", nowrap: true, cell: ({ inSource, symbol }) =>
                        inSource && canPlan ? <Link href="/app/migration" className="mini-link">Migrate<span className="sr-only"> {symbol}</span></Link> : <span className="text-muted">None</span>,
                    },
                  ]}
                />
              )}
            </Panel>
            {source.data && <Panel title="Known approvals on the source wallet" flush><Approvals scan={source.data} /></Panel>}
          </>
        )}
        <div className="grid-halves">
          <AddToken />
          {live && live.testTokens.length > 0 && <TestTokens />}
        </div>
      </div>
    </>
  );
}

function AddToken() {
  const { tokens } = useSaved();
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const address = addressOf(text);
  return (
    <Panel title="Add a token">
      <form
        className="field-row"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!address) return;
          setBusy(true);
          try {
            await Promise.all([
              reader.readContract({ address, abi: erc20Abi, functionName: "decimals" }),
              reader.readContract({ address, abi: erc20Abi, functionName: "totalSupply" }),
            ]);
            save((saved) => ({ ...saved, tokens: saved.tokens.some((t) => isAddressEqual(t, address)) ? saved.tokens : [...saved.tokens, address] }));
            setText("");
          } catch (error) {
            setProblem(isEndpointFailure(error) ? explain(error).message : "This contract does not answer like an ERC-20 token.");
          } finally {
            setBusy(false);
          }
        }}
      >
        <AddressField label="Token contract" value={text} error={problem} hint="For a token you hold that is missing above." onChange={(value) => { setText(value); setProblem(null); }} />
        <button className="btn btn-secondary" disabled={!address || busy}>{busy ? <><Spinner />Checking</> : <><Plus aria-hidden />Add token</>}</button>
      </form>
      {tokens.length > 0 && (
        <ul className="list mt-4">
          {tokens.map((token) => (
            <li key={token} className="flex flex-wrap items-center justify-between gap-x-4">
              <ExplorerLink kind="address" value={token} />
              <button type="button" className="mini-link" onClick={() => save((saved) => ({ ...saved, tokens: saved.tokens.filter((t) => t !== token) }))}>
                <Trash2 aria-hidden />Remove<span className="sr-only"> token {token}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

const MINT = 100;
function TestTokens() {
  const open = useAction();
  const blocked = useWriteBlock();
  const { address } = useWallet();
  return (
    <Panel title="Test tokens">
      <p className="text-muted">For trying a migration. Anyone can mint them, and they are worth nothing.</p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {live!.testTokens.map((token) => (
          <button
            key={token.address} type="button" className="btn btn-secondary" disabled={Boolean(blocked)}
            onClick={() => open({
              title: `Mint ${MINT} ${token.symbol}`,
              rows: [["Token", <AccountAddress key="t" value={token.address} full />], ["To", <AccountAddress key="a" value={address!} full />], ["Amount", `${MINT} ${token.symbol}`]],
              sender: address!, account: null, label: `Mint ${token.symbol}`, confirm: `Mint ${token.symbol}`,
              request: () => ({ to: token.address, data: encodeFunctionData({ abi: testTokenAbi, functionName: "mint", args: [parseUnits(`${MINT}`, token.decimals)] }) }),
            })}
          >
            Mint {MINT} {token.symbol}
          </button>
        ))}
      </div>
      {blocked && <div className="mt-4"><Notice>{blocked}</Notice></div>}
    </Panel>
  );
}
