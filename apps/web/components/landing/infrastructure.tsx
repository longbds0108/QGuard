import type { ReactNode } from "react";
import { Alert, Check, Clock, Minus } from "./icons";
import { Cartridge, Dots, OCTAGON, OpenRing, SealedRing } from "./q-glyph";
import { RotationDemo } from "./rotation-demo";
import { Spotlight } from "./spotlight";
import { SectionHeading } from "./ui";

function Feature({
  title,
  text,
  className = "",
  children,
}: {
  title: string;
  text: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <li className={`card flex flex-col ${className}`}>
      <div className="flex flex-1 items-center justify-center p-5 sm:p-7">{children}</div>
      <div className="px-5 pb-6 sm:px-7 sm:pb-7">
        <h3 className="heading-3">{title}</h3>
        <p className="mt-2 max-w-[46ch] text-muted">{text}</p>
      </div>
    </li>
  );
}

const findings = [
  { label: "Account type", value: "Externally owned", Icon: Minus },
  { label: "Authentication", value: "ECDSA", Icon: Alert, flag: true },
  { label: "Public key", value: "Seen on-chain", Icon: Alert, flag: true },
  { label: "Token approvals", value: "Review", Icon: Alert, flag: true },
  { label: "History coverage", value: "Partial", Icon: Clock },
];

function ScannerVisual() {
  return (
    <div className="grid w-full items-center gap-6 sm:grid-cols-[11rem_1fr] sm:gap-10">
      <svg viewBox="-56 -56 112 112" className="mx-auto w-36 sm:w-full" aria-hidden>
        <SealedRing />
        <Dots />
        <path d="M-56 0H56" stroke="var(--color-teal)" strokeWidth="1.5" className="scan-beam" />
      </svg>
      <dl>
        {findings.map(({ label, value, Icon, flag }) => (
          <div
            key={label}
            className="flex items-center justify-between gap-4 border-b border-line py-2.5 last:border-0"
          >
            <dt className="text-sm text-muted">{label}</dt>
            <dd className="flex items-center gap-2 text-right text-sm">
              {value}
              <span
                className={`grid size-5 shrink-0 place-items-center rounded-full border ${flag ? "border-text/60 text-text" : "border-line text-muted"}`}
              >
                <Icon className="size-3.5" />
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function MigrationVisual() {
  return (
    <svg viewBox="0 0 380 130" className="w-full" aria-hidden>
      <path d="M100 65H282" stroke="var(--color-steel)" strokeWidth="1.5" strokeDasharray="1 7" strokeLinecap="round" />
      {[0, 1, 2, 3].map((index) => (
        <circle
          key={index}
          cx={116 + index * 46}
          cy="65"
          r="4"
          fill="var(--color-teal)"
          className="stream"
          style={{ animationDelay: `${index * -0.9}s` }}
        />
      ))}
      <g transform="translate(62 65)">
        <path d={OCTAGON} fill="var(--color-ink)" />
        <SealedRing />
      </g>
      <g transform="translate(314 65)">
        <path d={OCTAGON} fill="var(--color-ink)" />
        <OpenRing />
        <Cartridge />
        <Dots lit />
      </g>
    </svg>
  );
}

function ModulesVisual() {
  return (
    <svg viewBox="-82 -78 246 156" className="w-full max-w-80" aria-hidden>
      <g transform="translate(-16 -14)">
        <g className="part-back" opacity="0.75"><OpenRing /></g>
      </g>
      <OpenRing />
      <g transform="translate(9 9)">
        <g className="part-front"><Cartridge /></g>
      </g>
      <path d="M36-58H84M52-8H84M66 44H84" stroke="var(--color-steel)" />
      <g className="svg-side">
        <text x="92" y="-54">Recovery</text>
        <text x="92" y="-4">Address</text>
        <text x="92" y="48" className="fill-teal">Validator</text>
      </g>
    </svg>
  );
}

function RecoveryVisual() {
  const arc = (index: number, lit: boolean) => (
    <path
      d={OCTAGON}
      pathLength={300}
      fill="none"
      stroke={lit ? "url(#metal-teal)" : "var(--color-steel)"}
      strokeWidth="11"
      strokeDasharray="88 212"
      strokeDashoffset={-index * 100 - 6}
    />
  );
  return (
    <svg viewBox="-75 -62 150 150" className="w-full max-w-56" aria-hidden>
      {arc(0, true)}
      {arc(1, true)}
      {arc(2, false)}
      <text y="-1" className="svg-label">2 of 3</text>
      <text y="14" className="svg-note" style={{ fontSize: 10 }}>guardians</text>
      <text y="80" className="svg-note" style={{ fontSize: 11 }}>then a 24-hour delay</text>
    </svg>
  );
}

const proof = [
  { check: "Transaction succeeded", source: "Receipt status" },
  { check: "Block is finalized", source: "Finalized head" },
  { check: "Block hash is canonical", source: "Same height" },
  { check: "Balances reconcile", source: "Before and after" },
  { check: "Known approvals listed", source: "Scan coverage" },
];

export function Infrastructure() {
  return (
    <section id="product" aria-labelledby="product-title" className="section container-page">
      <SectionHeading
        id="product-title"
        title="Everything you need to prepare for the transition."
        className="[&_h2]:max-w-[20ch]"
      />
      <Spotlight className="reveal mt-10 grid gap-4 md:mt-14 md:grid-cols-2 lg:grid-cols-12 lg:gap-5">
        <Feature
          className="md:col-span-2 lg:col-span-7"
          title="Quantum Readiness Scanner"
          text="See how an account signs, what it holds, and where the data is incomplete."
        >
          <ScannerVisual />
        </Feature>
        <Feature
          className="md:col-span-2 lg:col-span-5"
          title="Migration Engine"
          text="Plan, simulate and track every transfer, then resume where you stopped."
        >
          <MigrationVisual />
        </Feature>
        <Feature
          className="lg:col-span-4"
          title="Modular Smart Accounts"
          text="Validation and recovery are separate parts, with no admin key held by QGuard."
        >
          <ModulesVisual />
        </Feature>
        <Feature
          className="lg:col-span-4"
          title="Crypto-Agility"
          text="Replace the signing key and the old one stops working."
        >
          <RotationDemo />
        </Feature>
        <Feature
          className="md:col-span-2 lg:col-span-4"
          title="Recovery & Protection"
          text="Guardians can restore access after a delay, and freezing stops outgoing calls."
        >
          <RecoveryVisual />
        </Feature>
        <li className="card grid items-center gap-2 md:col-span-2 lg:col-span-12 lg:grid-cols-[6fr_7fr] lg:gap-10">
          <div className="flex flex-col items-start gap-4 px-5 pt-6 min-[375px]:flex-row min-[375px]:items-center min-[375px]:gap-6 sm:gap-8 sm:px-7 lg:py-8">
            <svg viewBox="-56 -56 112 112" className="w-20 shrink-0 sm:w-32" aria-hidden>
              <OpenRing />
              <Cartridge />
              <path d="m-15 1 11 11 21-24" fill="none" stroke="var(--color-teal)" strokeWidth="5" />
            </svg>
            <div>
            <h3 className="heading-3">Proof of Migration</h3>
            <p className="mt-2 max-w-[40ch] text-muted">
              Export a report anyone can check again against the chain, in JSON
              or Markdown.
            </p>
            </div>
          </div>
          <ul className="px-5 pb-5 sm:px-7 lg:py-6">
            {proof.map(({ check, source }) => (
              <li
                key={check}
                className="flex items-center gap-3 border-b border-line py-2.5 text-sm last:border-0"
              >
                <Check className="size-4 shrink-0 text-teal" />
                <span className="flex-1">{check}</span>
                <span className="text-right text-muted">{source}</span>
              </li>
            ))}
          </ul>
        </li>
      </Spotlight>
    </section>
  );
}
