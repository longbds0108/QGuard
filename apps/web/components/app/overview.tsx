"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { planStatus } from "@/lib/qguard/migration";
import { live, useAccounts, useAccountState, useHeads, useSaved, useShared, useWallet } from "./state";
import { AddressField, AddressText, addressOf, Badge, ExplorerLink, Freshness, PageHead, ReadError, Rows, Section } from "./ui";

export function ScanForm({ onScan }: { onScan?: () => void }) {
  const { address } = useWallet();
  const { target, setTarget } = useShared();
  const [text, setText] = useState<string | null>(null);
  const value = text ?? target ?? address ?? "";
  const valid = addressOf(value);
  return (
    <form
      className="field-row"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        setTarget(valid);
        onScan?.();
      }}
    >
      <div className="min-w-0 flex-1">
        <AddressField label="Address to scan" value={value} onChange={setText} hint="Any address works. Scanning only reads public data." />
      </div>
      <button className="btn btn-primary btn-sm" disabled={!valid}>Scan account</button>
    </form>
  );
}

export function Overview() {
  const router = useRouter();
  const wallet = useWallet();
  const { selected } = useAccounts();
  const account = useAccountState(selected);
  const plan = useSaved().plans[0];
  const heads = useHeads();
  const status = plan && planStatus(plan);

  const steps: { title: string; state: ReactNode; text: ReactNode; href: string; action: string }[] = [
    {
      title: "Source wallet",
      state: wallet.connected ? <Badge tone="good">Connected</Badge> : <Badge tone="wait">Not connected</Badge>,
      text: wallet.address ? <AddressText value={wallet.address} /> : "The account you want to move away from.",
      href: "/app/scanner", action: "Open scanner",
    },
    {
      title: "QGuard account",
      state: account.data ? <Badge tone="good">Created</Badge> : <Badge tone="wait">{live ? "None selected" : "Not available"}</Badge>,
      text: account.data ? <AddressText value={account.data.address} /> : "A smart account whose key can be replaced later.",
      href: "/app/account", action: account.data ? "View account" : "Create account",
    },
    {
      title: "Migration",
      state: status
        ? <Badge tone={status === "VERIFIED" ? "good" : status === "FAILED" || status === "PARTIAL" ? "warn" : "wait"}>{{ READY: "Ready", IN_PROGRESS: "In progress", PARTIAL: "Partly done", FAILED: "Stopped", VERIFIED: "Verified" }[status]}</Badge>
        : <Badge tone="wait">No plan</Badge>,
      text: plan ? `${plan.steps.filter((step) => step.status === "verified").length} of ${plan.steps.length} transfers verified.` : "Direct transfers you sign one by one.",
      href: "/app/migration", action: plan ? "Open migration" : "Plan migration",
    },
  ];

  return (
    <>
      <PageHead title="Overview">
        Check what an account exposes, then move its assets to an account with a replaceable key.
      </PageHead>
      <ScanForm onScan={() => router.push("/app/scanner")} />
      <Section title="Where you are" className="mt-8">
        <ul className="list">
          {steps.map(({ title, state, text, href, action }) => (
            <li key={title} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-4"><h3 className="font-medium">{title}</h3>{state}</div>
                <div className="mt-1 text-muted">{text}</div>
              </div>
              <div className="max-sm:w-full"><Link href={href} className="text-link">{action}</Link></div>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Network" aside={<Freshness query={heads} />}>
        <div className="app-stack"><ReadError query={heads} what="The network" /></div>
        {heads.data && (
          <Rows rows={[
            ["Latest block", <ExplorerLink key="l" kind="block" value={`${heads.data.latest.number}`}>{heads.data.latest.number.toLocaleString("en-US")}</ExplorerLink>],
            ["Finalized block", <ExplorerLink key="f" kind="block" value={`${heads.data.finalized.number}`}>{heads.data.finalized.number.toLocaleString("en-US")}</ExplorerLink>],
            ["QGuard contracts", live ? <AddressText key="c" value={live.contracts.factory.address} /> : "Not deployed"],
          ]} />
        )}
      </Section>
    </>
  );
}
