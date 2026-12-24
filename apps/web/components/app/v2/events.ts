import { hexToString } from "viem";
import { formatAmount, formatTime, shorten, type RecoveryAccountEvent } from "qguard-sdk";

const reasons: Record<string, string> = {
  OWNER: "by the owner key", GUARDIANS: "by guardians' votes", RECOVERY: "by a recovery", POLICY: "with a change of guardians or veto key",
};
/** Every event of a version 2 account in plain words. TypeScript complains if the contract gets another one. */
export function eventTextV2(event: RecoveryAccountEvent): string {
  switch (event.name) {
    case "Executed": return `Call to ${shorten(event.args.target)}${event.args.value ? ` with ${formatAmount(event.args.value, 18)} QMS` : ""}`;
    case "Received": return `Received ${formatAmount(event.args.value, 18)} QMS from ${shorten(event.args.from)}`;
    case "ValidatorRotated": return event.args.newEpoch === 1n ? "First owner key set" : `Owner key replaced, now epoch ${event.args.newEpoch}`;
    case "ValidatorApproved": return `Validator ${shorten(event.args.validator)} approved, usable from ${formatTime(event.args.usableAt)}`;
    case "GuardiansUpdated": return `Guardians set, ${event.args.threshold} of ${event.args.guardians.length}`;
    case "VetoKeyChanged": return `Veto key set to ${shorten(event.args.vetoKey)}`;
    case "PolicyChangeApproved": return `${shorten(event.args.guardian)} agreed to a change of guardians or veto key`;
    case "RecoveryProposed": return "Recovery started";
    case "RecoveryApproved": return `Recovery approved by guardian ${shorten(event.args.guardian)}`;
    case "RecoveryConfirmed": return "Recovery confirmed by the veto key";
    case "RecoveryScheduled": return event.args.executeAfter > 2n ** 63n ? "Guardians agreed, the veto key has not confirmed" : `Recovery can be finalized from ${formatTime(event.args.executeAfter)}`;
    case "RecoveryCancelled": return "Recovery refused or withdrawn";
    case "RecoveryExecuted": return `Recovery finalized, now epoch ${event.args.newEpoch}`;
    case "FreezeVoted": return `${shorten(event.args.guardian)} voted to ${event.args.freeze ? "freeze" : "unfreeze"}, ${event.args.votes} so far`;
    case "FreezeChanged": {
      const reason = hexToString(event.args.reasonCode, { size: 32 });
      return `${event.args.frozen ? "Account frozen" : "Account unfrozen"} ${reasons[reason] ?? ""}`.trim();
    }
    case "SignOfLife": return `Sign of life, sent by ${shorten(event.args.sender)}`;
    case "EIP712DomainChanged": return "Signing domain changed";
  }
}
