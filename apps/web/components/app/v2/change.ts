import { isAddress, isHex, type Address, type Hex } from "viem";
import { operations, policyProblems, QGuardError, recoveryOperations, type RecoveryAccountState, type typedData } from "qguard-sdk";
import { reader } from "../state";
import { recovery } from "./state";

type PolicyChange = Parameters<typeof recoveryOperations.changePolicy>[3];

/** A change the owner key has signed. It does nothing until the second party sends it. */
export interface SignedChange {
  change: PolicyChange;
  deadline: bigint;
  ownerSignature: Hex;
}

/** As text, for the person who has to agree on another device. */
export const changeToText = (account: Address, { change, deadline, ownerSignature }: SignedChange) =>
  JSON.stringify({
    qguard: "policy-change", account, guardians: change.guardians, threshold: change.threshold.toString(), vetoKey: change.vetoKey,
    deadline: deadline.toString(), ownerSignature,
  });

/**
 * Reads such a text. It came from somebody else, so every field is checked, and the
 * signature has to be one by the current owner key for exactly this change.
 */
export async function changeFromText(text: string, account: RecoveryAccountState): Promise<SignedChange> {
  const wrong = new QGuardError("INVALID_INPUT", "This is not a signed change for this account. Copy the whole text again.");
  let found: Record<string, unknown>;
  try {
    found = JSON.parse(text);
  } catch {
    throw wrong;
  }
  const whole = (value: unknown): value is string => typeof value === "string" && /^\d{1,20}$/.test(value);
  const address = (value: unknown): value is Address => typeof value === "string" && isAddress(value);
  if (
    found?.qguard !== "policy-change" || !address(found.account) || found.account.toLowerCase() !== account.address.toLowerCase()
    || !Array.isArray(found.guardians) || !found.guardians.every(address) || !address(found.vetoKey) || !whole(found.threshold) || !whole(found.deadline)
    || !isHex(found.ownerSignature)
  ) throw wrong;
  return checkedChange(account, {
    change: { guardians: found.guardians, threshold: BigInt(found.threshold), vetoKey: found.vetoKey }, deadline: BigInt(found.deadline),
    ownerSignature: found.ownerSignature,
  });
}

/** Refuses a change that can no longer apply, before anybody pays for sending it. */
export async function checkedChange(account: RecoveryAccountState, signed: SignedChange): Promise<SignedChange> {
  if (!account.signer) throw new QGuardError("INVALID_INPUT", "This account's validator is not supported here.");
  const problems = policyProblems({ ...signed.change, signer: account.signer });
  if (problems.length > 0) throw new QGuardError("INVALID_INPUT", problems.join(" "));
  const context: typedData.SigningContext = { ...(await recoveryOperations.signingContext(reader, recovery!, account)) };
  if (signed.deadline <= context.deadline - 3_600n) throw new QGuardError("INVALID_INPUT", "This change has expired. The owner has to sign it again.");
  // Without a challenge the SDK refuses a new veto key. Only the first request matters here: what the owner signed.
  const { signatures } = recoveryOperations.changePolicy({ ...context, deadline: signed.deadline }, account, account.signer, signed.change, `0x${"00".repeat(32)}`);
  await operations.requireSigner(signatures[0], signed.ownerSignature).catch(() => {
    throw new QGuardError("INVALID_INPUT", "The owner key did not sign this change, or the keys or guardians changed since.");
  });
  return signed;
}
