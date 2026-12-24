import {
  encodeFunctionData, isAddressEqual, recoverTypedDataAddress, type Address, type Hex, type RecoverTypedDataAddressParameters,
} from "viem";
import { accountAbi, factoryAbi } from "./abi.ts";
import type { AccountState } from "./account.ts";
import type { Reader } from "./chain.ts";
import type { LiveDeployment } from "./deployment.ts";
import { QGuardError } from "./errors.ts";
import { quoteFees, type FeeQuote } from "./migration.ts";
import * as typed from "./typed-data.ts";

/** A message one key has to sign. Pass `typedData` to a wallet's signTypedData. */
export interface SignatureRequest {
  by: Address;
  typedData: unknown;
}
export interface TransactionRequest {
  to: Address;
  data: Hex;
  value: bigint;
}
/** One thing to do: messages to sign first, then one transaction. Building it signs and sends nothing. */
export interface Operation {
  name: string;
  account: Address;
  signatures: readonly SignatureRequest[];
  /** Signatures go in the order of `signatures`. */
  toTransaction(signatures?: readonly Hex[]): TransactionRequest;
}

export function operation(
  name: string, account: Address, signatures: SignatureRequest[], encode: (signatures: readonly Hex[]) => Hex, to = account,
): Operation {
  return {
    name, account, signatures,
    toTransaction(given = []) {
      if (given.length !== signatures.length) {
        throw new QGuardError("SIGNATURE_MISSING", `${name} needs ${signatures.length} signature(s), but got ${given.length}.`);
      }
      return { to, value: 0n, data: encode(given) };
    },
  };
}

// ------------------------------------------------------------------- creation

export interface AccountSetup {
  signer: Address;
  guardians: readonly Address[];
  threshold: bigint;
  /** Seconds. Cannot be changed later. */
  recoveryDelay: bigint;
}
export const accountConfig = (d: LiveDeployment, { signer, guardians, threshold, recoveryDelay }: AccountSetup) => ({
  validator: d.contracts.ecdsaValidator.address, validatorConfig: typed.signerConfig(signer),
  guardians, guardianThreshold: threshold, recoveryDelay,
});

/** Do not send anything to this address before the account exists. */
export const predictAddress = (reader: Reader, d: LiveDeployment, setup: AccountSetup, salt: Hex) =>
  reader.readContract({ address: d.contracts.factory.address, abi: factoryAbi, functionName: "predictAddress", args: [accountConfig(d, setup), salt] });

/** The new key signs `challenge` first, which proves that somebody holds it. */
export const createAccount = (d: LiveDeployment, account: Address, setup: AccountSetup, salt: Hex, challenge: Hex) =>
  operation(
    "Create account", account,
    [{ by: setup.signer, typedData: typed.keyChallenge(d.chainId, d.instanceId, setup.signer, challenge) }],
    () => encodeFunctionData({ abi: factoryAbi, functionName: "createAccount", args: [accountConfig(d, setup), salt] }),
    d.contracts.factory.address,
  );

// ------------------------------------------------------ signed by the owner key

/** Long enough to sign twice and switch keys, short enough not to linger. */
const SIGNATURE_LIFETIME = 60n * 60n;

/** Reads nonce, epoch and chain time right before something is signed. */
export async function signingContext(
  reader: Reader, d: LiveDeployment, account: Address, lifetime = SIGNATURE_LIFETIME,
): Promise<typed.SigningContext> {
  const read = { address: account, abi: accountAbi } as const;
  const [nonce, keyEpoch, block] = await Promise.all([
    reader.readContract({ ...read, functionName: "nonce" }),
    reader.readContract({ ...read, functionName: "keyEpoch" }),
    reader.getBlock({ blockTag: "latest" }),
  ]);
  return { account, chainId: d.chainId, instanceId: d.instanceId, nonce, keyEpoch, deadline: block.timestamp + lifetime };
}
const authOf = ({ nonce, keyEpoch, deadline }: typed.SigningContext) => ({ nonce, keyEpoch, deadline });

/** The current key of an account, or an error if this SDK cannot sign for it. */
export function ownerOf({ signer }: Pick<AccountState, "signer">): Address {
  if (!signer) throw new QGuardError("UNSUPPORTED_VALIDATOR", "The account uses a validator this SDK does not know.");
  return signer;
}

export const executeSigned = (c: typed.SigningContext, owner: Address, call: { target: Address; value: bigint; data: Hex }) =>
  operation("Execute a signed call", c.account, [{ by: owner, typedData: typed.signedCall(c, call) }], ([signature]) =>
    encodeFunctionData({ abi: accountAbi, functionName: "executeSigned", args: [{ ...call, ...authOf(c) }, signature] }));

/** Every call runs, or none. */
export const executeBatch = (c: typed.SigningContext, owner: Address, calls: readonly typed.BatchCall[]) =>
  operation("Execute signed calls", c.account, [{ by: owner, typedData: typed.signedBatch(c, calls) }], ([signature]) =>
    encodeFunctionData({ abi: accountAbi, functionName: "executeBatchSigned", args: [calls, authOf(c), signature] }));

export function rotateValidator(c: typed.SigningContext, d: LiveDeployment, owner: Address, newSigner: Address) {
  const next = { newValidator: d.contracts.ecdsaValidator.address, newConfig: typed.signerConfig(newSigner) };
  return operation(
    "Replace key", c.account,
    [{ by: owner, typedData: typed.rotateValidator(c, next) }, { by: newSigner, typedData: typed.keyPossession(c, next) }],
    ([approval, proof]) => encodeFunctionData({
      abi: accountAbi, functionName: "rotateValidator", args: [next.newValidator, next.newConfig, authOf(c), approval, proof],
    }),
  );
}

export const setFrozen = (c: typed.SigningContext, owner: Address, frozen: boolean) =>
  operation(frozen ? "Freeze account" : "Unfreeze account", c.account, [{ by: owner, typedData: typed.setFrozen(c, frozen) }], ([signature]) =>
    encodeFunctionData({ abi: accountAbi, functionName: "setFrozen", args: [frozen, authOf(c), signature] }));

export const updateGuardians = (c: typed.SigningContext, owner: Address, set: { guardians: readonly Address[]; threshold: bigint }) =>
  operation("Change guardians", c.account, [{ by: owner, typedData: typed.updateGuardians(c, set) }], ([signature]) =>
    encodeFunctionData({ abi: accountAbi, functionName: "updateGuardians", args: [set.guardians, set.threshold, authOf(c), signature] }));

export const cancelRecovery = (c: typed.SigningContext, owner: Address, proposalId: Hex) =>
  operation("Cancel recovery", c.account, [{ by: owner, typedData: typed.cancelRecovery(c, proposalId) }], ([signature]) =>
    encodeFunctionData({ abi: accountAbi, functionName: "cancelRecovery", args: [proposalId, authOf(c), signature] }));

// -------------------------------------------------- sent by a guardian's wallet

export const voteFreeze = (account: Address, freeze: boolean) =>
  operation(freeze ? "Vote to freeze" : "Vote to unfreeze", account, [], () =>
    encodeFunctionData({ abi: accountAbi, functionName: "voteFreeze", args: [freeze] }));

export const proposeRecovery = (d: LiveDeployment, account: Address, newSigner: Address, expiry: bigint) =>
  operation("Propose recovery", account, [], () =>
    encodeFunctionData({
      abi: accountAbi, functionName: "proposeRecovery", args: [d.contracts.ecdsaValidator.address, typed.signerConfig(newSigner), expiry],
    }));

export const approveRecovery = (account: Address, proposalId: Hex) =>
  operation("Approve recovery", account, [], () =>
    encodeFunctionData({ abi: accountAbi, functionName: "approveRecovery", args: [proposalId] }));

export const voteCancelRecovery = (account: Address, proposalId: Hex) =>
  operation("Vote to cancel recovery", account, [], () =>
    encodeFunctionData({ abi: accountAbi, functionName: "voteCancelRecovery", args: [proposalId] }));

/** Anyone may send this one. */
export const executeRecovery = (account: Address, proposalId: Hex) =>
  operation("Finalize recovery", account, [], () =>
    encodeFunctionData({ abi: accountAbi, functionName: "executeRecovery", args: [proposalId] }));

// ------------------------------------------------------------- before a wallet

/** Throws unless the key that was asked for made the signature. */
export async function requireSigner({ by, typedData }: SignatureRequest, signature: Hex) {
  let signer: Address;
  try {
    signer = await recoverTypedDataAddress({ ...(typedData as object), signature } as RecoverTypedDataAddressParameters);
  } catch (cause) {
    throw new QGuardError("WRONG_SIGNER", "This is not a valid signature.", { cause });
  }
  if (!isAddressEqual(signer, by)) {
    throw new QGuardError("WRONG_SIGNER", `The wallet signed with ${signer}, but ${by} is needed.`);
  }
}

export interface TransactionQuote {
  gas: bigint;
  fees: FeeQuote;
  nonce: number;
}

const GAS_MARGIN_PERCENT = 120n;
/** Runs the transaction against the current state, so one that would fail is refused before a wallet sees it. */
export async function quoteTransaction(reader: Reader, from: Address, request: TransactionRequest): Promise<TransactionQuote> {
  const [estimated, fees, nonce, balance] = await Promise.all([
    reader.estimateGas({ account: from, ...request }),
    quoteFees(reader),
    reader.getTransactionCount({ address: from, blockTag: "pending" }),
    reader.getBalance({ address: from }),
  ]);
  const gas = (estimated * GAS_MARGIN_PERCENT) / 100n;
  if (balance < gas * fees.maxFeePerGas + request.value) {
    throw new QGuardError("INSUFFICIENT_FUNDS", "This wallet does not have enough QMS for the amount plus gas.");
  }
  return { gas, fees, nonce };
}
