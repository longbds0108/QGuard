"use client";

import { useRef, useState } from "react";
import { useConnect, useConnectors, useDisconnect, useSwitchChain } from "wagmi";
import { getConnection } from "wagmi/actions";
import { Close } from "@/components/landing/icons";
import { qmsTestnet } from "@/lib/qguard/chain";
import { explain } from "@/lib/qguard/errors";
import { shorten } from "@/lib/qguard/format";
import { useHydrated, useWallet, wagmi } from "./state";
import { AddressText, Notice } from "./ui";

/** Opens the wallet's own account picker. It shares addresses and signs nothing. */
export async function chooseAccounts() {
  const { connector } = getConnection(wagmi);
  const provider = (await connector?.getProvider()) as { request(args: unknown): Promise<unknown> } | undefined;
  await provider?.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
}

export function SwitchNetwork({ className = "btn btn-primary btn-sm" }: { className?: string }) {
  const { mutate, isPending, error } = useSwitchChain();
  return (
    <span className="inline-flex flex-wrap items-center gap-3">
      <button type="button" className={className} disabled={isPending} onClick={() => mutate({ chainId: qmsTestnet.id })}>
        {isPending ? "Switch in your wallet" : "Switch to QMS Testnet"}
      </button>
      {error && <span role="alert" className="text-sm">{explain(error).message}</span>}
    </span>
  );
}

export function WalletConnect({ label = "Connect wallet", className = "btn btn-primary btn-sm" }: { label?: string; className?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { address, connected, busy } = useWallet();
  const connectors = useConnectors();
  const connect = useConnect();
  const { mutate: disconnect } = useDisconnect();
  const [problem, setProblem] = useState<string | null>(null);
  // Wallets that announce themselves come first; the generic entry is only a fallback.
  const hydrated = useHydrated();
  const announced = hydrated ? connectors.filter(({ id }) => id !== "injected") : [];
  const [installed, setInstalled] = useState(false);
  const options = announced.length > 0 ? announced : installed ? connectors : [];
  const close = () => dialog.current?.close();

  return (
    <>
      <button
        type="button" aria-haspopup="dialog"
        className={connected ? "btn btn-secondary btn-sm font-mono" : className}
        onClick={() => {
          setInstalled("ethereum" in window);
          setProblem(null);
          dialog.current?.showModal();
        }}
      >
        {connected && address ? shorten(address) : busy ? "Connecting" : label}
      </button>
      <dialog
        ref={dialog} className="launch-dialog text-left" aria-label={connected ? "Wallet" : "Connect a wallet"}
        onClick={(event) => event.target === event.currentTarget && close()}
      >
        <div className="p-5 font-sans sm:p-7">
          <div className="flex items-start justify-between gap-6">
            <h2 className="heading-3">{connected ? "Wallet" : "Connect a wallet"}</h2>
            <button type="button" className="icon-btn -mt-2 -mr-2" onClick={close}>
              <Close />
              <span className="sr-only">Close</span>
            </button>
          </div>
          {connected && address ? (
            <>
              <p className="mt-3"><AddressText value={address} full /></p>
              <div className="mt-6 flex flex-wrap gap-3">
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => chooseAccounts().catch((error) => setProblem(explain(error).message))}>
                  Choose accounts
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => { disconnect({}); close(); }}>Disconnect</button>
              </div>
            </>
          ) : (
            <>
              <p className="mt-2 text-muted">
                This shares your address with QGuard. It does not sign or send anything. QGuard never asks for a seed phrase or private key.
              </p>
              {options.length > 0 ? (
                <ul className="mt-5 divide-y divide-line border-y border-line">
                  {options.map((connector) => (
                    <li key={connector.uid}>
                      <button
                        type="button" className="flex w-full items-center gap-3 py-3.5 text-left font-medium transition-colors hover:text-teal"
                        disabled={connect.isPending}
                        onClick={() => {
                          setProblem(null);
                          connect.mutate({ connector }, { onSuccess: close, onError: (error) => setProblem(explain(error).message) });
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element -- a data URI supplied by the wallet */}
                        {connector.icon && <img src={connector.icon} alt="" className="size-7 rounded-md" />}
                        {connector.name === "Injected" ? "Browser wallet" : connector.name}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="mt-5">
                  <Notice title="No browser wallet found">
                    Install an EVM wallet extension, or open this page in your wallet&apos;s own browser. You can still scan any address without one.
                  </Notice>
                </div>
              )}
            </>
          )}
          {problem && <div className="mt-4"><Notice tone="bad">{problem}</Notice></div>}
        </div>
      </dialog>
    </>
  );
}
