"use client";

import { useQueries } from "@tanstack/react-query";
import type { AccountEvent } from "@/lib/qguard/events";
import type { TxObservation } from "@/lib/qguard/finality";
import { formatAmount, formatTime, shorten } from "@/lib/qguard/format";
import type { SentTx } from "@/lib/qguard/storage";
import { observationQuery, useSaved } from "./state";

const text = (value: unknown) => String(value);
/** Contract events in plain words. Anything not listed is shown by its name. */
const describe: Record<string, (args: Record<string, unknown>) => string> = {
  Executed: ({ target, value }) => `Call to ${shorten(text(target))}${value ? ` with ${formatAmount(value as bigint, 18)} QMS` : ""}`,
  Received: ({ from, value }) => `Received ${formatAmount(value as bigint, 18)} QMS from ${shorten(text(from))}`,
  ValidatorRotated: ({ newEpoch }) => (newEpoch === 1n ? "First key set, epoch 1" : `Key replaced, now epoch ${text(newEpoch)}`),
  GuardiansUpdated: ({ guardians, threshold }) => `Guardians set, ${text(threshold)} of ${(guardians as unknown[]).length}`,
  RecoveryProposed: () => "Recovery proposed",
  RecoveryApproved: ({ guardian }) => `Recovery approved by ${shorten(text(guardian))}`,
  RecoveryScheduled: ({ executeAfter }) => `Recovery can be finalized from ${formatTime(executeAfter as bigint)}`,
  RecoveryCancelled: () => "Recovery cancelled",
  RecoveryExecuted: ({ newEpoch }) => `Recovery finalized, now epoch ${text(newEpoch)}`,
  ValidatorApproved: ({ validator, usableAt }) => `Validator ${shorten(text(validator))} approved, usable from ${formatTime(usableAt as bigint)}`,
  FreezeVoted: ({ guardian, freeze }) => `${shorten(text(guardian))} voted to ${freeze ? "freeze" : "unfreeze"}`,
  FreezeChanged: ({ frozen }) => (frozen ? "Account frozen" : "Account unfrozen"),
};
export const eventText = ({ name, args }: AccountEvent) => describe[name]?.(args) ?? name;

export const eventTypes = ["Transfers and calls", "Key", "Freeze", "Recovery", "Configuration"] as const;
export function eventType({ name }: AccountEvent): (typeof eventTypes)[number] {
  if (name === "Executed" || name === "Received") return "Transfers and calls";
  if (name === "ValidatorRotated") return "Key";
  if (name.startsWith("Freeze")) return "Freeze";
  if (name.startsWith("Recovery")) return "Recovery";
  return "Configuration";
}

export interface ActivityRow {
  tx: SentTx;
  type: (typeof txTypes)[number];
  observation: TxObservation | undefined;
}
export const txTypes = ["Migration", "Transfer", "Account", "Security", "Recovery", "Test token"] as const;
/** The app names every transaction when it is sent; that name tells its type. */
function txType(label: string): ActivityRow["type"] {
  if (label.startsWith("Migrate")) return "Migration";
  if (label.startsWith("Mint")) return "Test token";
  if (label.startsWith("Send")) return "Transfer";
  if (label.startsWith("Create")) return "Account";
  if (/recovery/i.test(label)) return "Recovery";
  return "Security";
}

/** Transactions sent from this browser, each with what the chain says about it now. */
export function useActivity(limit?: number): ActivityRow[] {
  const sent = useSaved().sent.slice(0, limit);
  const observations = useQueries({ queries: sent.map(({ hash }) => observationQuery(hash)) });
  return sent.map((tx, i) => ({ tx, type: txType(tx.label), observation: observations[i]?.data }));
}

export const feeOf = (observation: TxObservation | undefined) =>
  observation?.receipt ? `${formatAmount(observation.receipt.gasUsed * observation.receipt.effectiveGasPrice, 18, 9)} QMS` : observation ? "Unknown" : "Reading";
