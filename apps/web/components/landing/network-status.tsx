"use client";

import { useNetworkStatus } from "@/lib/network-status";

const format = (value: number) => value.toLocaleString("en-US");

/** Compact line for the hero: where QGuard runs, plus the real finalized head. */
export function HeroNetwork() {
  const status = useNetworkStatus();
  return (
    <p className="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
      <span className="flex items-center gap-2 text-text">
        <span className="beacon" data-state={status.state} aria-hidden />
        Built on QMS Testnet
      </span>
      {status.state === "live" && (
        <span>
          Finalized block{" "}
          <span className="font-mono tabular-nums">{format(status.finalized)}</span>
        </span>
      )}
    </p>
  );
}

/** Latest against finalized head, read live from the public RPC. */
export function FinalityReadout() {
  const status = useNetworkStatus();
  const value = (key: "latest" | "finalized") =>
    status.state === "live"
      ? format(status[key])
      : status.state === "loading"
        ? "Reading"
        : "Unavailable";
  return (
    <dl className="mt-4 grid grid-cols-2 gap-4 border-t border-teal/20 pt-4 text-sm">
      <div>
        <dt className="text-muted">Latest block</dt>
        <dd key={value("latest")} className="tick-in mt-0.5 font-mono tabular-nums">
          {value("latest")}
        </dd>
      </div>
      <div>
        <dt className="text-muted">Finalized block</dt>
        <dd key={value("finalized")} className="tick-in mt-0.5 font-mono tabular-nums text-teal">
          {value("finalized")}
        </dd>
      </div>
    </dl>
  );
}

export function FooterNetwork() {
  const status = useNetworkStatus();
  const label = {
    loading: "Checking QMS Testnet",
    live: "QMS Testnet is responding",
    unavailable: "QMS Testnet not reachable",
  }[status.state];
  return (
    <span className="flex items-center gap-2">
      <span className="beacon" data-state={status.state} aria-hidden />
      {label}
    </span>
  );
}
