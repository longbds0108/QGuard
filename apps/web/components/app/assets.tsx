"use client";

import { useState } from "react";
import { encodeFunctionData, erc20Abi, isAddressEqual, parseUnits, type Address } from "viem";
import { testTokenAbi } from "@/lib/qguard/abi";
import { formatAmount } from "@/lib/qguard/format";
import type { TokenAsset } from "@/lib/qguard/scanner";
import { useAction } from "./action";
import { tokenAmount } from "./scanner";
import { live, reader, save, useAccounts, useSaved, useScan, useWallet, useWriteBlock } from "./state";
import { AddressField, addressOf, AddressText, Empty, ExplorerLink, Freshness, Notice, PageHead, ReadError, Section, Skeleton } from "./ui";
import { WalletConnect } from "./wallet";

export function Assets() {
  const { address } = useWallet();
  const { selected } = useAccounts();
  const source = useScan(address);
  const account = useScan(selected);
  const tokens = new Map<Address, TokenAsset>();
  [...(source.data?.tokens ?? []), ...(account.data?.tokens ?? [])].forEach((token) => tokens.set(token.address, token));
  const cell = (scan: typeof source, who: Address | null, token?: Address) => {
    if (!who) return "None";
    if (!scan.data) return scan.isError ? "Unknown" : "Reading";
    if (!token) return scan.data.native === null ? "Unknown" : formatAmount(scan.data.native, 18);
    const found = scan.data.tokens.find((t) => t.address === token);
    // The other scan found this token; this one had no balance to list.
    return found ? tokenAmount(found) : "0";
  };

  return (
    <>
      <PageHead title="Assets">What your connected wallet and your QGuard account hold, side by side.</PageHead>
      {!address && !selected ? (
        <Empty title="No wallet connected" action={<WalletConnect />}>Connect the wallet you want to migrate to see its assets.</Empty>
      ) : (
        <>
          <div className="app-stack">
            <ReadError query={source} what="Your wallet's assets" />
            <ReadError query={account} what="Your QGuard account's assets" />
          </div>
          <Section title="Balances" aside={<Freshness query={address ? source : account} />}>
            <dl className="mb-5 grid gap-2">
              <div className="flex flex-wrap items-baseline gap-x-3"><dt className="text-muted">Wallet</dt><dd>{address ? <AddressText value={address} /> : "Not connected"}</dd></div>
              <div className="flex flex-wrap items-baseline gap-x-3"><dt className="text-muted">QGuard account</dt><dd>{selected ? <AddressText value={selected} /> : "None selected"}</dd></div>
            </dl>
            {(address && source.isPending) || (selected && account.isPending) ? <Skeleton /> : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Asset</th><th>Contract</th><th className="num">Wallet</th><th className="num">QGuard account</th></tr></thead>
                  <tbody>
                    <tr>
                      <td data-label="Asset">QMS</td><td data-label="Contract">Native</td>
                      <td data-label="Wallet" className="num">{cell(source, address)}</td>
                      <td data-label="QGuard account" className="num">{cell(account, selected)}</td>
                    </tr>
                    {[...tokens.values()].map((token) => (
                      <tr key={token.address}>
                        <td data-label="Asset">{token.symbol}</td>
                        <td data-label="Contract"><ExplorerLink kind="address" value={token.address} /></td>
                        <td data-label="Wallet" className="num">{cell(source, address, token.address)}</td>
                        <td data-label="QGuard account" className="num">{cell(account, selected, token.address)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      )}
      <AddToken />
      {live && live.testTokens.length > 0 && <TestTokens />}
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
    <Section title="Add a token">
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
          } catch {
            setProblem("This contract does not answer like an ERC-20 token.");
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="min-w-0 flex-1">
          <AddressField label="Token contract" value={text} error={problem} hint="Use this when a token you hold is missing above." onChange={(value) => { setText(value); setProblem(null); }} />
        </div>
        <button className="btn btn-secondary btn-sm" disabled={!address || busy}>{busy ? "Checking" : "Add token"}</button>
      </form>
      {tokens.length > 0 && (
        <ul className="mt-5 grid gap-2">
          {tokens.map((token) => (
            <li key={token} className="flex flex-wrap items-center gap-x-4">
              <ExplorerLink kind="address" value={token} />
              <button type="button" className="mini-link" onClick={() => save((saved) => ({ ...saved, tokens: saved.tokens.filter((t) => t !== token) }))}>
                Remove<span className="sr-only"> token {token}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

const MINT = 100;
function TestTokens() {
  const open = useAction();
  const blocked = useWriteBlock();
  const { address } = useWallet();
  return (
    <Section title="Test tokens">
      <p className="max-w-[62ch] text-muted">QGuard deployed these tokens so you can try a migration. Anyone can mint them, and they are worth nothing.</p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {live!.testTokens.map((token) => (
          <button
            key={token.address} type="button" className="btn btn-secondary btn-sm" disabled={Boolean(blocked)}
            onClick={() => open({
              title: `Mint ${MINT} ${token.symbol}`,
              rows: [["Token", <AddressText key="t" value={token.address} full />], ["To", <AddressText key="a" value={address!} full />], ["Amount", `${MINT} ${token.symbol}`]],
              sender: address!, account: null, label: `Mint ${token.symbol}`, confirm: `Mint ${token.symbol}`,
              request: () => ({ to: token.address, data: encodeFunctionData({ abi: testTokenAbi, functionName: "mint", args: [parseUnits(`${MINT}`, token.decimals)] }) }),
            })}
          >
            Mint {MINT} {token.symbol}
          </button>
        ))}
        {blocked && <Notice>{blocked}</Notice>}
      </div>
    </Section>
  );
}
