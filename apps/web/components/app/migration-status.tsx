"use client";

import { CircleHelp, Clock, Wallet, type LucideIcon } from "lucide-react";
import { planStatus, type MigrationPlan, type PlanStatus, type StepStatus } from "@/lib/qguard/migration";
import { StatusBadge, type Tone } from "./ui";

/** One name for every state, wherever a transfer or a plan is shown. */
const steps: Record<StepStatus, [Tone, string, LucideIcon?]> = {
  pending: ["neutral", "Not sent"],
  signing: ["info", "Awaiting signature", Wallet],
  submitted: ["info", "Submitted", Clock],
  mined: ["info", "Mined, awaiting finality", Clock],
  finalized: ["info", "Finalized, checking amounts", Clock],
  verified: ["good", "Verified"],
  rejected: ["warn", "Declined in your wallet"],
  failed: ["bad", "Failed"],
  replaced: ["warn", "Replaced in your wallet"],
  unknown: ["warn", "Unknown", CircleHelp],
};
export function StepBadge({ status }: { status: StepStatus }) {
  const [tone, label, icon] = steps[status];
  return <StatusBadge tone={tone} icon={icon}>{label}</StatusBadge>;
}

const planLabels: Record<PlanStatus, [Tone, string]> = {
  READY: ["neutral", "Ready"], IN_PROGRESS: ["info", "In progress"], PARTIAL: ["warn", "Partial"], FAILED: ["bad", "Failed"], VERIFIED: ["good", "Verified"],
};
export function PlanBadge({ plan }: { plan: MigrationPlan }) {
  const [tone, label] = planLabels[planStatus(plan)];
  return <StatusBadge tone={tone}>{label}</StatusBadge>;
}
