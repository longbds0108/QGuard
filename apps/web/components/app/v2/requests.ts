import { decodeAbiParameters, isAddressEqual, type Address } from "viem";
import type { RecoveryAccountState, RecoveryRequest, RecoveryStatus } from "qguard-sdk";
import type { Tone } from "../ui";
import { recovery } from "./state";

export const statusBadge: Record<RecoveryStatus, [Tone, string]> = {
  collecting: ["info", "Collecting approvals"], "needs-veto-key": ["warn", "Needs the veto key"], waiting: ["info", "In the delay"],
  ready: ["warn", "Ready to finalize"], executed: ["good", "Finalized"], cancelled: ["neutral", "Refused or withdrawn"], expired: ["neutral", "Expired"],
  stale: ["neutral", "No longer applies"],
};
const open: RecoveryStatus[] = ["collecting", "needs-veto-key", "waiting", "ready"];
export const isOpenRequest = ({ status }: RecoveryRequest) => open.includes(status);

/** The new owner key, or null if the validator is not the one this app can read. */
export const newOwnerOf = ({ newValidator, newConfig }: RecoveryRequest): Address | null =>
  recovery && isAddressEqual(newValidator, recovery.contracts.ecdsaValidator.address) ? decodeAbiParameters([{ type: "address" }], newConfig)[0] : null;

/** What a finalized recovery left behind, compared with the account as it is now. */
export function outcomeOf(account: RecoveryAccountState, request: RecoveryRequest): "in-use" | "replaced-later" | null {
  if (request.status !== "executed") return null;
  const key = newOwnerOf(request);
  return key && account.signer && isAddressEqual(key, account.signer) ? "in-use" : "replaced-later";
}
