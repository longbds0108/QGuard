"use client";

import type { ReactNode } from "react";
import { site } from "@/lib/site";
import { Close, External } from "./icons";

const DIALOG_ID = "launch-status";

const dialog = () =>
  document.getElementById(DIALOG_ID) as HTMLDialogElement | null;

/** Links to the dApp once `site.appUrl` is set; until then, explains its status. */
export function LaunchApp({
  children = "Launch App",
  className = "",
}: {
  children?: ReactNode;
  className?: string;
}) {
  const classes = `btn btn-primary ${className}`;
  if (site.appUrl) {
    return (
      <a href={site.appUrl} className={classes}>
        {children}
      </a>
    );
  }
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      className={classes}
      onClick={() => dialog()?.showModal()}
    >
      {children}
    </button>
  );
}

export function LaunchDialog() {
  if (site.appUrl) return null;
  const close = () => dialog()?.close();
  const links = [
    { href: site.qms.faucet, title: "Get test QMS", text: "The faucet covers gas on QMS Testnet." },
    { href: site.docsUrl, title: "Read the QMS developer docs", text: "Network settings, RPC and EVM behavior." },
    { href: site.qms.status, title: "Check network status", text: "Current health of QMS Testnet services." },
  ];
  return (
    <dialog
      id={DIALOG_ID}
      aria-labelledby="launch-title"
      className="launch-dialog"
      onClick={(event) => event.target === event.currentTarget && close()}
    >
      <div className="p-6 sm:p-8">
        <div className="flex items-start justify-between gap-6">
          <h2 id="launch-title" className="heading-3 text-balance">
            The testnet app is still in development
          </h2>
          <button type="button" className="icon-btn -mt-1.5 -mr-2" onClick={close}>
            <Close />
            <span className="sr-only">Close</span>
          </button>
        </div>
        <p className="mt-3 text-muted">
          QGuard contracts are not deployed yet, so there is no wallet to
          connect today. You can get your testnet setup ready in the meantime.
        </p>
        <ul className="mt-6 divide-y divide-line border-y border-line">
          {links.map((link) => (
            <li key={link.href}>
              <a
                href={link.href}
                target="_blank"
                rel="noreferrer"
                className="group flex items-center justify-between gap-4 py-4"
              >
                <span>
                  <span className="block font-medium transition-colors group-hover:text-teal">
                    {link.title}
                  </span>
                  <span className="text-sm text-muted">{link.text}</span>
                </span>
                <External className="size-4 shrink-0 text-muted transition-colors group-hover:text-teal" />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </dialog>
  );
}
