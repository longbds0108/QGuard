"use client";

import { ChevronDown, LogOut, Users, Wallet } from "lucide-react";
import { useId, useState } from "react";
import { useConnect, useConnectors, useDisconnect, useSwitchChain } from "wagmi";
import { getConnection } from "wagmi/actions";
import { explain, shorten } from "qguard-sdk";
import { qmsTestnet } from "@/lib/qguard/config";
import { Overlay } from "./overlay";
import { useHydrated, useStarted, useWallet, wagmi } from "./state";
import { AccountAddress, Notice, Spinner } from "./ui";

/** Opens the wallet's own account picker. It shares addresses and signs nothing. */
export async function chooseAccounts() {
  const { connector } = getConnection(wagmi);
  const provider = (await connector?.getProvider()) as { request(args: unknown): Promise<unknown> } | undefined;
  await provider?.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
}

export function SwitchNetwork({ className = "btn btn-primary" }: { className?: string }) {
  const { mutate, isPending, error } = useSwitchChain();
  return (
    <span className="inline-flex flex-wrap items-center gap-3">
      <button type="button" className={className} disabled={isPending} onClick={() => mutate({ chainId: qmsTestnet.id })}>
        {isPending ? <><Spinner />Switch in your wallet</> : "Switch to QMS Testnet"}
      </button>
      {error && <span role="alert" className="text-sm">{explain(error).message}</span>}
    </span>
  );
}

export function WalletConnect({ label = "Connect wallet" }: { label?: string }) {
  const { address, connected, busy } = useWallet();
  const [open, setOpen] = useState(false);
  const started = useStarted();
  // Connected: the dialog has done its job, and must not return on disconnect.
  if (connected && open) setOpen(false);
  if (connected && address) return <AccountMenu />;
  return (
    <>
      <button type="button" aria-haspopup="dialog" className="btn btn-primary" {...started} onClick={() => setOpen(true)}>
        {busy ? <><Spinner />Connecting</> : label}
      </button>
      {open && <ConnectDialog onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * Links that open a page in a wallet app, in the form each wallet publishes:
 * docs.metamask.io (Use deeplinks) and web3.okx.com/build/docs (App Universal Link).
 */
const walletBrowsers = (page: string): [name: string, href: string][] => [
  ["MetaMask", `https://link.metamask.io/dapp/${page.replace(/^https?:\/\//, "")}`],
  ["OKX Wallet", `https://web3.okx.com/download?deeplink=${encodeURIComponent(`okx://wallet/dapp/url?dappUrl=${encodeURIComponent(page)}`)}`],
];

function ConnectDialog({ onClose }: { onClose: () => void }) {
  const connectors = useConnectors();
  const connect = useConnect();
  const hydrated = useHydrated();
  // Wallets that announce themselves come first; the generic entry is only a fallback.
  const announced = hydrated ? connectors.filter(({ id }) => id !== "injected") : [];
  const options = announced.length > 0 ? announced : hydrated && "ethereum" in window ? connectors : [];
  return (
    <Overlay title="Connect a wallet" onClose={onClose}>
      <p className="text-muted">
        This shares your address. It does not sign or send anything. QGuard never asks for a seed phrase or private key.
      </p>
      {options.length > 0 ? (
        <ul className="grid gap-2">
          {options.map((connector) => (
            <li key={connector.uid}>
              <button
                type="button" className="btn btn-secondary w-full justify-start py-3" disabled={connect.isPending}
                onClick={() => connect.mutate({ connector }, { onSuccess: onClose })}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- a data URI supplied by the wallet */}
                {connector.icon ? <img src={connector.icon} alt="" className="size-6 rounded" /> : <Wallet aria-hidden />}
                {connector.name === "Injected" ? "Browser wallet" : connector.name}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <Notice title="No browser wallet found">
            Install an EVM wallet extension, or open this page in your wallet&apos;s own browser. You can scan any address without one.
          </Notice>
          {hydrated && matchMedia("(pointer: coarse)").matches && (
            <ul className="grid gap-2">
              {walletBrowsers(location.href).map(([name, href]) => (
                <li key={name}><a href={href} className="btn btn-secondary w-full justify-start py-3"><Wallet aria-hidden />Open in {name}</a></li>
              ))}
            </ul>
          )}
        </>
      )}
      {connect.error && <Notice tone="bad">{explain(connect.error).message}</Notice>}
    </Overlay>
  );
}

function AccountMenu() {
  const id = useId();
  const { address, addresses } = useWallet();
  const { mutate: disconnect } = useDisconnect();
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <>
      <button type="button" className="btn btn-secondary" popoverTarget={id}>
        <span className="font-mono text-[0.8125rem]">{shorten(address!)}</span><ChevronDown aria-hidden />
        <span className="sr-only">Account menu</span>
      </button>
      <div id={id} popover="auto" className="menu">
        <div className="px-3 py-2">
          <p className="text-sm text-muted">Connected wallet</p>
          <AccountAddress value={address!} />
          {addresses.length > 1 && <p className="mt-1 text-sm text-muted">{addresses.length} accounts shared with this site</p>}
        </div>
        <button type="button" className="side-link w-full" onClick={() => chooseAccounts().then(() => setProblem(null), (error) => setProblem(explain(error).message))}>
          <Users aria-hidden />Choose accounts
        </button>
        <button type="button" className="side-link w-full" onClick={() => disconnect({})}><LogOut aria-hidden />Disconnect</button>
        {problem && <p role="alert" className="field-error px-3 py-2">{problem}</p>}
      </div>
    </>
  );
}
