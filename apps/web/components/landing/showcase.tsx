"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Clock, LogoMark, Minus, Rotate } from "./icons";
import { SectionHeading } from "./ui";

/* A UI concept, not the product: it shows states and labels only, with no
   balances, hashes or addresses that could be mistaken for real activity. */

function Panel({
  title,
  aside,
  className = "",
  children,
}: {
  title: string;
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`panel ${className}`}>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-medium">{title}</h3>
        {aside && <span className="text-xs text-muted">{aside}</span>}
      </div>
      <div className="mt-4">{children}</div>
    </div>
  );
}

const readiness = [
  { label: "Smart account created", done: true },
  { label: "Guardians configured", done: true },
  { label: "New key confirmed", done: true },
  { label: "Supported assets moved", done: false },
  { label: "Old approvals reviewed", done: false },
];

const assets = [
  { name: "QMS", kind: "Native", state: "Queued last", tone: "muted" },
  { name: "Test token A", kind: "ERC-20, 18 decimals", state: "Verified", tone: "teal" },
  { name: "Test token B", kind: "ERC-20, 6 decimals", state: "Awaiting finality", tone: "text" },
  { name: "NFT collection", kind: "ERC-721", state: "Not supported", tone: "muted" },
] as const;

const toneClass = { muted: "text-muted", teal: "text-teal", text: "text-text" };

/* Labels for one sample transfer as it moves through its five states. */
const progress = [
  { label: "Signed", asset: "Signing" },
  { label: "Submitted", asset: "Submitting" },
  { label: "Mined", asset: "Waiting for block" },
  { label: "Finalized", asset: "Awaiting finality" },
  { label: "Verified", asset: "Checking balances" },
];
const DONE = progress.length;
const STAGE_MS = 1300;

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex justify-between gap-4 border-b border-line py-2.5 text-sm first:pt-0 last:border-0 last:pb-0">
    <dt className="text-muted">{label}</dt>
    <dd className="text-right">{children}</dd>
  </div>
);

const sidebar = ["Overview", "Scanner", "Migration", "Assets", "Security", "Recovery", "Activity"];

export function Showcase() {
  const frame = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState(3);
  const [running, setRunning] = useState(false);

  // Play the sample transfer once, the first time the preview is in view.
  useEffect(() => {
    const element = frame.current;
    if (!element || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const watcher = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        watcher.disconnect();
        setStage(0);
        setRunning(true);
      },
      { rootMargin: "-35% 0px" },
    );
    watcher.observe(element);
    return () => watcher.disconnect();
  }, []);

  useEffect(() => {
    if (!running || stage >= DONE) return;
    const timer = setTimeout(() => setStage(stage + 1), STAGE_MS);
    return () => clearTimeout(timer);
  }, [running, stage]);

  const replay = () => {
    setStage(0);
    setRunning(true);
  };
  const stateOf = (index: number) =>
    index < stage ? "done" : index === stage ? "active" : "next";

  return (
    <section aria-labelledby="showcase-title" className="section container-page">
      <div className="flex flex-wrap items-end justify-between gap-x-12 gap-y-6">
        <SectionHeading id="showcase-title" title="Complete visibility. Simplified security." />
        <p className="reveal max-w-[40ch] text-muted">
          Every step shows what is confirmed, what is still pending and what
          QGuard could not check.
        </p>
      </div>

      <figure className="reveal mt-10 md:mt-14">
        <div ref={frame} className="preview">
          <div className="flex items-center justify-between gap-4 border-b border-line bg-deep px-4 py-3 sm:px-5">
            <span className="flex items-center gap-2 text-sm font-medium">
              <LogoMark className="size-5" />
              <span className="hidden sm:inline">QGuard</span>
            </span>
            <span className="rounded border border-teal/40 px-2.5 py-1 text-xs text-teal">
              Illustrative Testnet Preview
            </span>
          </div>

          <div className="lg:grid lg:grid-cols-[176px_1fr]">
            <ul className="hidden border-r border-line p-3 text-sm lg:block">
              {sidebar.map((item, index) => (
                <li
                  key={item}
                  className={`rounded-md px-3 py-2 ${index === 0 ? "bg-panel text-text" : "text-muted"}`}
                >
                  {item}
                </li>
              ))}
            </ul>

            <div className="grid gap-3 p-3 sm:gap-4 sm:p-5 md:grid-cols-2 xl:grid-cols-3">
              <Panel title="Account readiness" aside="3 of 5 done">
                <div className="flex gap-1.5" aria-hidden>
                  {readiness.map(({ label, done }) => (
                    <span key={label} className={`h-2 flex-1 rounded-sm ${done ? "bg-lit" : "bg-panel-high"}`} />
                  ))}
                </div>
                <ul className="mt-4 space-y-2.5 text-sm">
                  {readiness.map(({ label, done }) => (
                    <li key={label} className={`flex items-center gap-2.5 ${done ? "" : "text-muted"}`}>
                      {done ? <Check className="size-4 text-teal" /> : <Minus />}
                      {label}
                      <span className="sr-only">{done ? "(done)" : "(to do)"}</span>
                    </li>
                  ))}
                </ul>
              </Panel>

              <Panel title="Asset inventory" aside="Snapshot at one block" className="xl:col-span-2">
                <ul className="text-sm">
                  {assets.map((asset) => {
                    const moving = asset.name === "Test token B";
                    const { name, kind } = asset;
                    const tone = moving && stage === DONE ? "teal" : asset.tone;
                    const state = !moving
                      ? asset.state
                      : stage === DONE
                        ? "Verified"
                        : progress[stage].asset;
                    return (
                    <li
                      key={name}
                      className="grid grid-cols-[1fr_auto] items-center gap-x-4 border-b border-line py-3 first:pt-0 last:border-0 last:pb-0 sm:grid-cols-[1fr_1fr_9rem] md:grid-cols-[1fr_auto] xl:grid-cols-[1fr_1fr_9rem]"
                    >
                      <span className="flex items-center gap-3">
                        <span
                          className="grid size-7 shrink-0 place-items-center rounded-full border border-line bg-panel"
                          aria-hidden
                        >
                          <span className={`size-2 rounded-full ${tone === "teal" ? "bg-teal" : "bg-steel"}`} />
                        </span>
                        {name}
                      </span>
                      <span className="hidden text-muted sm:block md:hidden xl:block">{kind}</span>
                      <span className={`text-right transition-colors duration-300 ${toneClass[tone]}`}>{state}</span>
                    </li>
                    );
                  })}
                </ul>
              </Panel>

              <Panel title="Migration progress" aside="Test token B" className="md:col-span-2 xl:col-span-3">
                <ol className="grid grid-cols-5">
                  {progress.map(({ label }, index) => {
                    const state = stateOf(index);
                    return (
                      <li key={label} data-state={state} className="flow-step">
                        <span className="flow-node">
                          {state === "done" && <Check className="size-3.5" />}
                          {state === "active" && <Clock className="size-3.5" />}
                        </span>
                        <span className="mt-2 block">{label}</span>
                      </li>
                    );
                  })}
                </ol>
              </Panel>

              <Panel title="Authentication">
                <dl>
                  <Row label="Validator">ECDSA</Row>
                  <Row label="Key epoch"><span className="font-mono">2</span></Row>
                  <Row label="Previous key">Revoked</Row>
                  <Row label="Quantum-resistant">Not yet</Row>
                </dl>
              </Panel>

              <Panel title="Transaction finality">
                <dl>
                  <Row label="Receipt">{stage > 2 ? "Success" : "Pending"}</Row>
                  <Row label="Block hash">{stage > 2 ? "Canonical" : "Pending"}</Row>
                  <Row label="Finalized head">
                    <span className={stage > 3 ? "text-teal" : ""}>
                      {stage > 3 ? "Reached" : "Not reached yet"}
                    </span>
                  </Row>
                  <Row label="Evidence">RPC observed</Row>
                </dl>
              </Panel>

              <Panel title="Recovery" className="md:col-span-2 xl:col-span-1">
                <dl>
                  <Row label="Guardians">3 configured</Row>
                  <Row label="Threshold">2 approvals</Row>
                  <Row label="Delay">24 hours</Row>
                  <Row label="Freeze">Off</Row>
                </dl>
              </Panel>
            </div>
          </div>
        </div>
        <figcaption className="mt-5 flex flex-wrap items-center justify-between gap-4 text-sm text-muted">
          <span className="max-w-[70ch]">
            Interface concept with sample states. It does not show real
            accounts, balances or transactions.
          </span>
          <button type="button" onClick={replay} className="btn btn-secondary btn-sm">
            <Rotate /> Replay transfer
          </button>
        </figcaption>
      </figure>
    </section>
  );
}
