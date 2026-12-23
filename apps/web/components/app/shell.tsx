"use client";

import { ArrowLeft, ChevronRight, Menu, PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { LogoMark } from "@/components/landing/icons";
import { GlyphPaint } from "@/components/landing/q-glyph";
import { networkProblem } from "qguard-sdk";
import { site } from "@/lib/site";
import { ActionProvider } from "./action";
import { TransactionToasts } from "./finality";
import { docsSections, navigation } from "./nav";
import { ToastNotifications } from "./overlay";
import { AppState, useHeads, useNetwork, useStarted, useWallet } from "./state";
import { Notice } from "./ui";
import { SwitchNetwork, WalletConnect } from "./wallet";

export function Shell({ children }: { children: ReactNode }) {
  return (
    <AppState>
      <GlyphPaint />
      <Frame>{children}</Frame>
      <TransactionToasts />
    </AppState>
  );
}

// Whether the sidebar is collapsed: a display preference, kept on this device.
const COLLAPSED = "qguard:sidebar";
const watchers = new Set<() => void>();
const useCollapsed = () =>
  useSyncExternalStore(
    (notify) => {
      watchers.add(notify);
      return () => watchers.delete(notify);
    },
    () => {
      try {
        return localStorage.getItem(COLLAPSED) === "1";
      } catch {
        return false;
      }
    },
    () => false,
  );
function setCollapsed(value: boolean) {
  try {
    localStorage.setItem(COLLAPSED, value ? "1" : "0");
  } catch {
    // Storage blocked: the sidebar simply stays open.
  }
  watchers.forEach((notify) => notify());
}

function Frame({ children }: { children: ReactNode }) {
  const path = usePathname();
  const collapsed = useCollapsed();
  const [drawer, setDrawer] = useState(false);
  const docs = path === "/docs";
  return (
    // Safari does not focus a clicked button, so a closed dialog would have nowhere to return focus to.
    <div className="app" data-collapsed={collapsed} onClickCapture={({ target }) => (target as Element).closest("button")?.focus({ preventScroll: true })}>
      <a href="#main" className="skip-link">Skip to content</a>
      {/* Inside .app, so its dialogs get the app's styles. */}
      <ActionProvider>
        <div className="app-frame">
          <aside className="app-side"><Sidebar docs={docs} collapsed={collapsed} /></aside>
          <div className="app-column">
            <Topbar docs={docs} onMenu={() => setDrawer(true)} />
            <main id="main" className="app-main">
              <Warnings />
              {children}
            </main>
          </div>
        </div>
      </ActionProvider>
      {drawer && <NavDrawer docs={docs} onClose={() => setDrawer(false)} />}
      <ToastNotifications />
    </div>
  );
}

function NavDrawer({ docs, onClose }: { docs: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
    // The permanent sidebar takes over on wide screens.
    const wide = window.matchMedia("(min-width: 1024px)");
    const close = () => wide.matches && dialog.current?.close();
    wide.addEventListener("change", close);
    return () => wide.removeEventListener("change", close);
  }, []);
  return (
    <dialog
      ref={dialog} className="drawer drawer-nav" aria-label="Navigation" onClose={onClose}
      onClick={(event) => event.target === event.currentTarget && dialog.current?.close()}
    >
      <Sidebar docs={docs} onNavigate={() => dialog.current?.close()} onClose={() => dialog.current?.close()} />
    </dialog>
  );
}

function Sidebar({ docs, collapsed = false, onNavigate, onClose }: { docs: boolean; collapsed?: boolean; onNavigate?: () => void; onClose?: () => void }) {
  const path = usePathname();
  const section = useDocsSection(docs);
  const Toggle = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <div className="side">
      <div className="side-head">
        <Link href="/" className="side-label flex items-center gap-2.5">
          <LogoMark className="size-7" />
          <span className="font-display text-lg font-semibold tracking-tight">QGuard</span>
        </Link>
        {onClose ? (
          <button type="button" className="icon-btn" onClick={onClose}><X aria-hidden /><span className="sr-only">Close menu</span></button>
        ) : (
          <button type="button" className="icon-btn" title={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
            <Toggle aria-hidden /><span className="sr-only">{collapsed ? "Expand sidebar" : "Collapse sidebar"}</span>
          </button>
        )}
      </div>
      {docs && !collapsed ? (
        <nav aria-label="Documentation">
          <Link href="/app" className="side-link" onClick={onNavigate}><ArrowLeft aria-hidden />Back to app</Link>
          <div className="side-group">
            <p className="side-title">Documentation</p>
            {docsSections.map(([id, label]) => (
              <a key={id} href={`#${id}`} className="side-link" aria-current={section === id ? "location" : undefined} onClick={onNavigate}>{label}</a>
            ))}
          </div>
        </nav>
      ) : (
        <nav aria-label="App">
          {navigation.map(({ title, items }) => (
            <div key={title} className="side-group">
              <p className="side-title">{title}</p>
              {items.map(({ label, href, icon: Icon }) => href ? (
                <Link key={label} href={href} className="side-link" title={collapsed ? label : undefined} aria-current={path === href ? "page" : undefined} onClick={onNavigate}>
                  <Icon aria-hidden /><span className={collapsed ? "sr-only" : "side-label"}>{label}</span>
                </Link>
              ) : (
                <span key={label} className="side-link" title={collapsed ? `${label}: not available` : undefined}>
                  <Icon aria-hidden /><span className="side-label">{label}</span><span className={collapsed ? "sr-only" : "side-label ml-auto text-[0.8125rem]"}>Not available</span>
                </span>
              ))}
            </div>
          ))}
        </nav>
      )}
      <div className="side-foot"><NetworkStatus /></div>
    </div>
  );
}

/** The section being read, from the scroll position. */
export function useDocsSection(enabled: boolean, ids: readonly string[] = docsSections.map(([id]) => id)) {
  const [current, setCurrent] = useState<string | null>(null);
  const key = ids.join();
  useEffect(() => {
    if (!enabled) return;
    const read = () => {
      const line = window.innerHeight * 0.3;
      const passed = key.split(",").filter((id) => (document.getElementById(id)?.getBoundingClientRect().top ?? Infinity) < line);
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      setCurrent((atEnd ? key.split(",").at(-1) : passed.at(-1)) ?? key.split(",")[0]);
    };
    const frame = requestAnimationFrame(read);
    window.addEventListener("scroll", read, { passive: true });
    window.addEventListener("resize", read);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", read);
      window.removeEventListener("resize", read);
    };
  }, [enabled, key]);
  return current;
}

function useNetworkState() {
  const heads = useHeads();
  const network = useNetwork();
  const backup = network.data?.status === "read-only";
  const bad = heads.isError || Boolean(network.data && !["ok", "not-deployed", "read-only"].includes(network.data.status));
  return { heads: heads.data, state: bad ? "unavailable" : heads.data ? "live" : "loading", label: bad ? "Problem" : backup ? "Backup" : heads.data ? "Connected" : "Checking" };
}

function NetworkStatus() {
  const { heads, state, label } = useNetworkState();
  return (
    <div className="side-network" title={`QMS Testnet: ${label}`}>
      <p className="flex items-center gap-2">
        <span className="beacon" data-state={state} aria-hidden />
        <span className="side-label font-medium">QMS Testnet</span>
        <span className="side-label ml-auto text-muted">{label}</span>
      </p>
      {heads && (
        <dl className="side-label mt-2 grid grid-cols-[1fr_auto] gap-x-3 text-muted">
          <dt>Latest block</dt><dd className="font-mono tabular-nums">{heads.latest.number.toLocaleString("en-US")}</dd>
          <dt>Finalized block</dt><dd className="font-mono tabular-nums">{heads.finalized.number.toLocaleString("en-US")}</dd>
        </dl>
      )}
    </div>
  );
}

function Topbar({ docs, onMenu }: { docs: boolean; onMenu: () => void }) {
  const path = usePathname();
  const { state, label } = useNetworkState();
  const started = useStarted();
  const group = navigation.find(({ items }) => items.some(({ href }) => href === path));
  const page = group?.items.find(({ href }) => href === path);
  return (
    <header className="app-bar">
      <div className="flex min-w-0 items-center gap-2">
        <button type="button" className="icon-btn -ml-2 lg:hidden" {...started} onClick={onMenu}><Menu aria-hidden /><span className="sr-only">Open menu</span></button>
        <Link href="/" className="lg:hidden"><LogoMark className="size-7" /><span className="sr-only">QGuard home</span></Link>
        {page && (
          <nav aria-label="Breadcrumb" className="max-sm:hidden">
            <ol className="crumbs">
              <li>{group!.title}</li>
              <li className="flex items-center gap-1.5"><ChevronRight aria-hidden /><span aria-current="page" className="text-text">{page.label}</span></li>
            </ol>
          </nav>
        )}
      </div>
      <div className="flex items-center gap-3 sm:gap-4">
        <span className="flex items-center gap-2 text-sm" role="status" title={`QMS Testnet: ${label}`}>
          <span className="beacon" data-state={state} aria-hidden />
          <span className="max-sm:sr-only">{docs || state !== "unavailable" ? "QMS Testnet" : "Network problem"}</span>
        </span>
        <WalletConnect />
      </div>
    </header>
  );
}

function Warnings() {
  const network = useNetwork();
  const { connected, rightChain } = useWallet();
  const status = network.data?.status;
  const wrongWallet = connected && !rightChain;
  if (!wrongWallet && (!status || status === "ok")) return null;
  return (
    <div className="mb-6 grid gap-3">
      {wrongWallet && (
        <Notice tone="warn" title="Your wallet is on another network" action={<SwitchNetwork />}>
          QGuard only works on QMS Testnet. Sending is off until you switch.
        </Notice>
      )}
      {status === "not-deployed" && (
        <Notice tone="warn" title="Contracts are not deployed yet">{networkProblem(status)}</Notice>
      )}
      {status && !["ok", "not-deployed"].includes(status) && (
        <Notice
          tone="bad" title="Sending is off"
          action={<>
            <a className="btn btn-secondary" href={site.qms.status} target="_blank" rel="noreferrer">Network status<span className="sr-only"> (opens in a new tab)</span></a>
            <button type="button" className="btn btn-secondary" onClick={() => network.refetch()}>Check again</button>
          </>}
        >
          {networkProblem(status)}
        </Notice>
      )}
    </div>
  );
}
