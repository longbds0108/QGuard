import { encodeFunctionData, type Address, type Hex } from "viem";
import type { Reader } from "./chain.ts";
import { requireVersion, type RecoveryDeployment } from "./deployment.ts";
import { operation, type AccountSetup, type Operation } from "./operations.ts";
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

export const setFrozen = (c: typed.SigningContext, owner: Address, frozen: boolean): Operation =>
  operation(frozen ? "Freeze account" : "Unfreeze account", c.account, [{ by: owner, typedData: typed.setFrozen(c, frozen) }], ([signature]) =>
    encodeFunctionData({ abi: accountAbiV2, functionName: "setFrozen", args: [frozen, authOf(c), signature] }));

/**
 * New guardians, threshold or veto key. The owner key signs once. Then either the
 * veto key sends the transaction, which applies the change, or guardians each
 * send the same one until the threshold is reached.
 */
export const changePolicy = (c: typed.SigningContext, account: RecoveryAccountState, owner: Address, change: typed.PolicyChange): Operation =>
  operation("Change guardians or veto key", c.account, [{ by: owner, typedData: typed.changePolicy(c, change, account.guardianSetVersion) }], ([signature]) =>
    encodeFunctionData({
      abi: accountAbiV2, functionName: "approvePolicyChange", args: [change.guardians, change.threshold, change.vetoKey, c.deadline, signature],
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

export const voteFreeze = (account: Address, freeze: boolean): Operation =>
  operation(freeze ? "Vote to freeze" : "Vote to unfreeze", account, [], () =>
    encodeFunctionData({ abi: accountAbiV2, functionName: "voteFreeze", args: [freeze] }));

/** Anyone may send this once `executableAt` has passed. */
export const executeRecovery = (account: Address, proposalId: Hex): Operation =>
  operation("Finalize recovery", account, [], () =>
    encodeFunctionData({ abi: accountAbiV2, functionName: "executeRecovery", args: [proposalId] }));
