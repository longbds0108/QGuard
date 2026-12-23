"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Close, LogoMark, Menu } from "@/components/landing/icons";
import { GlyphPaint } from "@/components/landing/q-glyph";
import { site } from "@/lib/site";
import { ActionProvider } from "./action";
import { AppState, networkProblem, useHeads, useNetwork, useWallet } from "./state";
import { Notice } from "./ui";
import { SwitchNetwork, WalletConnect } from "./wallet";

const pages = [
  ["/app", "Overview"],
  ["/app/scanner", "Scanner"],
  ["/app/migration", "Migration"],
  ["/app/assets", "Assets"],
  ["/app/account", "Account"],
  ["/app/security", "Security"],
  ["/app/recovery", "Recovery"],
  ["/app/activity", "Activity"],
  ["/docs", "Docs"],
] as const;

export function Shell({ children }: { children: ReactNode }) {
  return (
    <AppState>
      <ActionProvider>
        <GlyphPaint />
        <Frame>{children}</Frame>
      </ActionProvider>
    </AppState>
  );
}

function Frame({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  return (
    <div className="app" onKeyDown={(event) => event.key === "Escape" && setOpen(false)}>
      <a href="#main" className="skip-link">Skip to content</a>
      <header className="app-bar">
        <Link href="/" className="flex items-center gap-2.5">
          <LogoMark className="size-7" />
          <span className="font-display text-xl font-semibold tracking-tight max-[359px]:sr-only">QGuard</span>
        </Link>
        <div className="flex items-center gap-3 sm:gap-5">
          <NetworkBadge />
          <WalletConnect />
          <button
            type="button" className="icon-btn -mr-2 lg:hidden" aria-expanded={open} aria-controls="app-nav"
            onClick={() => setOpen(!open)}
          >
            {open ? <Close /> : <Menu />}
            <span className="sr-only">{open ? "Close menu" : "Open menu"}</span>
          </button>
        </div>
      </header>
      <div className="app-body">
        <nav id="app-nav" aria-label="App" className="app-nav" data-open={open}>
          {pages.map(([href, label]) => (
            <Link key={href} href={href} className="app-nav-link" aria-current={path === href ? "page" : undefined} onClick={() => setOpen(false)}>
              {label}
            </Link>
          ))}
        </nav>
        <main id="main" className="app-main">
          <Warnings />
          {children}
        </main>
      </div>
    </div>
  );
}

export function NetworkBadge() {
  const heads = useHeads();
  const network = useNetwork();
  const bad = heads.isError || (network.data && !["ok", "not-deployed"].includes(network.data.status));
  const label = bad ? "Network problem" : heads.data ? "QMS Testnet" : "Checking";
  return (
    <span
      className="flex items-center gap-2.5 text-sm" role="status"
      title={heads.data ? `Latest block ${heads.data.latest.number}, finalized block ${heads.data.finalized.number}` : undefined}
    >
      <span className="beacon" data-state={bad ? "unavailable" : heads.data ? "live" : "loading"} aria-hidden />
      <span className="max-sm:sr-only">{label}</span>
      {heads.data && (
        <span className="hidden font-mono text-muted tabular-nums xl:inline">
          finalized {heads.data.finalized.number.toLocaleString("en-US")}
        </span>
      )}
    </span>
  );
}

function Warnings() {
  const network = useNetwork();
  const { connected, rightChain } = useWallet();
  const status = network.data?.status;
  return (
    <div className="app-stack">
      {connected && !rightChain && (
        <Notice tone="warn" title="Your wallet is on another network" action={<SwitchNetwork />}>
          QGuard only works on QMS Testnet. Sending is off until you switch.
        </Notice>
      )}
      {status === "not-deployed" && (
        <Notice tone="warn" title="Contracts are not deployed yet" action={<a className="text-link" href={site.qms.status} target="_blank" rel="noreferrer">Network status</a>}>
          {networkProblem(status)}
        </Notice>
      )}
      {status && !["ok", "not-deployed"].includes(status) && (
        <Notice tone="bad" title="Sending is off" action={<button type="button" className="btn btn-secondary btn-sm" onClick={() => network.refetch()}>Check again</button>}>
          {networkProblem(status)}
        </Notice>
      )}
    </div>
  );
}
