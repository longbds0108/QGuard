import { encodeFunctionData, type Address, type Hex } from "viem";
import type { Reader } from "./chain.ts";
import { requireVersion, type RecoveryDeployment } from "./deployment.ts";
import { QGuardError } from "./errors.ts";
import { operation, type AccountSetup, type Operation, type SignatureRequest } from "./operations.ts";
import { accountAbiV2, factoryAbiV2 } from "./recovery-abi.ts";
import type { RecoveryAccountState } from "./recovery-account.ts";
import * as typed from "./typed-data.ts";

/** Operations of version 2 accounts. The contracts are an unaudited prototype and are not deployed. */
export interface RecoveryAccountSetup extends AccountSetup {
  vetoKey: Address;
  /** Seconds, 30 to 180 days, or zero to never let guardians act alone. Cannot be changed later. */
  lossRecoveryDelay: bigint;
}

export function accountConfig(d: RecoveryDeployment, setup: RecoveryAccountSetup) {
  requireVersion(d, "2");
  return {
    validator: d.contracts.ecdsaValidator.address, validatorConfig: typed.signerConfig(setup.signer), guardians: setup.guardians,
    guardianThreshold: setup.threshold, recoveryDelay: setup.recoveryDelay, vetoKey: setup.vetoKey, lossRecoveryDelay: setup.lossRecoveryDelay,
  };
}

const DAY = 86_400n;
/** The contract's own limits, so that a form can say what is wrong before anybody signs. */
export const RECOVERY_LIMITS = {
  guardians: { min: 3, max: 7 }, recoveryDelay: { min: 600n, max: 30n * DAY }, lossRecoveryDelay: { min: 30n * DAY, max: 180n * DAY },
  /** How long a proposal may live beyond `lossRecoveryDelay`. */
  proposalLifetime: 60n * DAY,
} as const;
/**
 * Decided by the owner of the project for V0.4. Guardians alone can recover only if
 * a user turns it on, and then after 90 days unless they choose otherwise. Ten
 * minutes suit a testnet; `mainnetRecoveryDelay` is a suggestion for later.
 */
export const RECOVERY_DEFAULTS = {
  recoveryDelay: 600n, mainnetRecoveryDelay: 48n * 3_600n, lossRecoveryDelay: 0n, lossRecoveryDelayWhenOn: 90n * DAY,
} as const;

const sameAddress = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();
/** What the contract would refuse about guardians, threshold and keys. Empty when it would accept them. */
export function policyProblems({ guardians, threshold, vetoKey, signer }: typed.PolicyChange & { signer: Address | null }): string[] {
  const { min, max } = RECOVERY_LIMITS.guardians;
  const count = guardians.length;
  const problems: string[] = [];
  const check = (ok: boolean, text: string) => void (ok || problems.push(text));
  check(count >= min && count <= max, `Use ${min} to ${max} guardians.`);
  check(threshold * 2n > BigInt(count) && threshold < BigInt(count), "The threshold has to be more than half of the guardians and less than all of them.");
  check(new Set(guardians.map((who) => who.toLowerCase())).size === count, "Each guardian must be a different address.");
  check(!guardians.some((who) => sameAddress(who, vetoKey)), "The veto key must not be a guardian.");
  if (signer) {
    check(!sameAddress(signer, vetoKey), "The owner key and the veto key must be different.");
    check(!guardians.some((who) => sameAddress(who, signer)), "The owner key must not be a guardian.");
  }
  return problems;
}
export function setupProblems(setup: RecoveryAccountSetup): string[] {
  const { recoveryDelay, lossRecoveryDelay } = RECOVERY_LIMITS;
  const problems = policyProblems(setup);
  if (setup.recoveryDelay < recoveryDelay.min || setup.recoveryDelay > recoveryDelay.max) problems.push("The recovery delay has to be between 10 minutes and 30 days.");
  const loss = setup.lossRecoveryDelay;
  if (loss !== 0n && (loss < lossRecoveryDelay.min || loss > lossRecoveryDelay.max)) {
    problems.push("The delay for guardians alone has to be between 30 and 180 days, or zero to turn it off.");
  }
  return problems;
}

/** Do not send anything to this address before the account exists. */
export const predictAddress = (reader: Reader, d: RecoveryDeployment, setup: RecoveryAccountSetup, salt: Hex) =>
  reader.readContract({ address: d.contracts.factory.address, abi: factoryAbiV2, functionName: "predictAddress", args: [accountConfig(d, setup), salt] });

/** Both keys sign a challenge first, which proves that somebody holds them. */
export const createAccount = (d: RecoveryDeployment, account: Address, setup: RecoveryAccountSetup, salt: Hex, challenge: Hex): Operation =>
  operation(
    "Create account", account,
    [setup.signer, setup.vetoKey].map((by) => ({ by, typedData: typed.keyChallenge(d.chainId, d.instanceId, by, challenge) })),
    () => encodeFunctionData({ abi: factoryAbiV2, functionName: "createAccount", args: [accountConfig(d, setup), salt] }),
    d.contracts.factory.address,
  );

export async function signingContext(
  reader: Reader, d: RecoveryDeployment, account: RecoveryAccountState, lifetime = 3_600n,
): Promise<typed.SigningContext> {
  requireVersion(d, "2");
  const { timestamp } = await reader.getBlock({ blockTag: "latest" });
  return {
    account: account.address, chainId: d.chainId, instanceId: d.instanceId, nonce: account.nonce, keyEpoch: account.keyEpoch,
    deadline: timestamp + lifetime, version: "2",
  };
}
const authOf = ({ nonce, keyEpoch, deadline }: typed.SigningContext) => ({ nonce, keyEpoch, deadline });

// ------------------------------------------------------ signed by the owner key

export const executeBatch = (c: typed.SigningContext, owner: Address, calls: readonly typed.BatchCall[]): Operation =>
  operation("Execute signed calls", c.account, [{ by: owner, typedData: typed.signedBatch(c, calls) }], ([signature]) =>
    encodeFunctionData({ abi: accountAbiV2, functionName: "executeBatchSigned", args: [calls, authOf(c), signature] }));

export function rotateValidator(c: typed.SigningContext, d: RecoveryDeployment, owner: Address, newSigner: Address): Operation {
  requireVersion(d, "2");
  const next = { newValidator: d.contracts.ecdsaValidator.address, newConfig: typed.signerConfig(newSigner) };
  return operation(
    "Replace owner key", c.account,
    [{ by: owner, typedData: typed.rotateValidator(c, next) }, { by: newSigner, typedData: typed.keyPossession(c, next) }],
    ([approval, proof]) => encodeFunctionData({
      abi: accountAbiV2, functionName: "rotateValidator", args: [next.newValidator, next.newConfig, authOf(c), approval, proof],
    }),
  );
}

export const setFrozen = (c: typed.SigningContext, owner: Address, frozen: boolean): Operation =>
  operation(frozen ? "Freeze account" : "Unfreeze account", c.account, [{ by: owner, typedData: typed.setFrozen(c, frozen) }], ([signature]) =>
    encodeFunctionData({ abi: accountAbiV2, functionName: "setFrozen", args: [frozen, authOf(c), signature] }));

/**
 * New guardians, threshold or veto key. The owner key signs once. Then either the
 * veto key sends the transaction, which applies the change, or guardians each
 * send the same one until the threshold is reached, see `approvePolicyChange`.
 *
 * A new veto key has to sign `challenge` too. The contract cannot ask for that, and
 * a mistyped veto key would leave the account without its second party.
 */
export function changePolicy(
  c: typed.SigningContext, account: RecoveryAccountState, owner: Address, change: typed.PolicyChange, challenge?: Hex,
): Operation {
  const problems = policyProblems({ ...change, signer: account.signer });
  if (problems.length > 0) throw new QGuardError("INVALID_INPUT", problems.join(" "));
  const signatures: SignatureRequest[] = [{ by: owner, typedData: typed.changePolicy(c, change, account.guardianSetVersion) }];
  if (!sameAddress(change.vetoKey, account.vetoKey)) {
    if (!challenge) throw new QGuardError("INVALID_INPUT", "A new veto key has to prove that somebody holds it. Pass a random challenge for it to sign.");
    signatures.push({ by: change.vetoKey, typedData: typed.keyChallenge(c.chainId, c.instanceId, change.vetoKey, challenge) });
  }
  return operation("Change guardians or veto key", c.account, signatures, ([signature]) => approvePolicyChange(c.account, change, c.deadline, signature).toTransaction().data);
}

/** A change the owner key has already signed, sent by the veto key or by one more guardian. */
export const approvePolicyChange = (account: Address, change: typed.PolicyChange, deadline: bigint, ownerSignature: Hex): Operation =>
  operation("Approve policy change", account, [], () =>
    encodeFunctionData({
      abi: accountAbiV2, functionName: "approvePolicyChange", args: [change.guardians, change.threshold, change.vetoKey, deadline, ownerSignature],
    }));

/** Shows that the owner key is not lost, so guardians alone have to keep waiting. */
export const signOfLife = (c: typed.SigningContext, owner: Address): Operation =>
  operation("Show a sign of life", c.account, [{ by: owner, typedData: typed.signOfLife(c) }], ([signature]) =>
    encodeFunctionData({ abi: accountAbiV2, functionName: "signOfLife", args: [authOf(c), signature] }));

// --------------------------------------------------- sent by the veto key itself

export const signOfLifeByVetoKey = (account: Address): Operation =>
  operation("Show a sign of life", account, [], () =>
    encodeFunctionData({ abi: accountAbiV2, functionName: "signOfLife", args: [{ nonce: 0n, keyEpoch: 0n, deadline: 0n }, "0x"] }));

export const confirmRecovery = (account: Address, proposalId: Hex): Operation =>
  operation("Confirm recovery", account, [], () =>
    encodeFunctionData({ abi: accountAbiV2, functionName: "confirmRecovery", args: [proposalId] }));

export const vetoRecovery = (account: Address, proposalId: Hex): Operation =>
  operation("Refuse recovery", account, [], () =>
    encodeFunctionData({ abi: accountAbiV2, functionName: "vetoRecovery", args: [proposalId] }));

// -------------------------------------------------- sent by a guardian's wallet

export const proposeRecovery = (d: RecoveryDeployment, account: Address, newSigner: Address, expiry: bigint): Operation => {
  requireVersion(d, "2");
  return operation("Propose recovery", account, [], () =>
    encodeFunctionData({
      abi: accountAbiV2, functionName: "proposeRecovery", args: [d.contracts.ecdsaValidator.address, typed.signerConfig(newSigner), expiry],
    }));
};

export const approveRecovery = (account: Address, proposalId: Hex): Operation =>
  operation("Approve recovery", account, [], () =>
    encodeFunctionData({ abi: accountAbiV2, functionName: "approveRecovery", args: [proposalId] }));

/** Withdraws a proposal once the threshold is reached. */
export const voteCancelRecovery = (account: Address, proposalId: Hex): Operation =>
  operation("Vote to withdraw recovery", account, [], () =>
    encodeFunctionData({ abi: accountAbiV2, functionName: "voteCancelRecovery", args: [proposalId] }));

/**
 * The latest expiry the contract accepts, less a day for clocks and waiting. A
 * shorter one can end before guardians alone may act.
 */
export const latestExpiry = (now: bigint, { lossRecoveryDelay }: Pick<RecoveryAccountState, "lossRecoveryDelay">) =>
  now + lossRecoveryDelay + RECOVERY_LIMITS.proposalLifetime - DAY;

export const voteFreeze = (account: Address, freeze: boolean): Operation =>
  operation(freeze ? "Vote to freeze" : "Vote to unfreeze", account, [], () =>
    encodeFunctionData({ abi: accountAbiV2, functionName: "voteFreeze", args: [freeze] }));

/** Anyone may send this once `executableAt` has passed. */
export const executeRecovery = (account: Address, proposalId: Hex): Operation =>
  operation("Finalize recovery", account, [], () =>
    encodeFunctionData({ abi: accountAbiV2, functionName: "executeRecovery", args: [proposalId] }));
