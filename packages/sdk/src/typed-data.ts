import { encodeAbiParameters, type Address, type Hex } from "viem";
import type { AccountVersion } from "./deployment.ts";
import { QGuardError } from "./errors.ts";

/** Everything a signature is bound to besides the operation itself. */
export interface SigningContext {
  account: Address;
  chainId: number;
  instanceId: Hex;
  nonce: bigint;
  keyEpoch: bigint;
  /** Unix seconds. */
  deadline: bigint;
  /** Part of the signed domain, so a signature for one version means nothing to the other. "1" when left out. */
  version?: AccountVersion;
}
/** Messages that only one version knows. */
function only(c: SigningContext, version: AccountVersion) {
  if ((c.version ?? "1") !== version) {
    throw new QGuardError("UNSUPPORTED_ACCOUNT_VERSION", `Accounts of version ${c.version ?? "1"} do not have this message.`);
  }
}

const auth = [
  { name: "nonce", type: "uint256" },
  { name: "keyEpoch", type: "uint256" },
  { name: "deadline", type: "uint256" },
  { name: "instanceId", type: "bytes32" },
] as const;

const domainOf = ({ account, chainId, version = "1" }: SigningContext) => ({
  name: "QGuardAccount",
  version,
  chainId,
  verifyingContract: account,
});
const authOf = ({ nonce, keyEpoch, deadline, instanceId }: SigningContext) => ({
  nonce,
  keyEpoch,
  deadline,
  instanceId,
});

/** Validator config of the ECDSA validator. */
export const signerConfig = (signer: Address): Hex =>
  encodeAbiParameters([{ type: "address" }], [signer]);

export const signedCall = (c: SigningContext, call: { target: Address; value: bigint; data: Hex }) =>
  ({
    domain: domainOf(c),
    types: {
      SignedCall: [
        { name: "target", type: "address" },
        { name: "value", type: "uint256" },
        { name: "data", type: "bytes" },
        ...auth,
      ],
    },
    primaryType: "SignedCall",
    message: { ...call, ...authOf(c) },
  }) as const;

export const rotateValidator = (
  c: SigningContext,
  key: { newValidator: Address; newConfig: Hex },
) =>
  ({
    domain: domainOf(c),
    types: {
      RotateValidator: [
        { name: "newValidator", type: "address" },
        { name: "newConfig", type: "bytes" },
        ...auth,
      ],
    },
    primaryType: "RotateValidator",
    message: { ...key, ...authOf(c) },
  }) as const;

/** Signed by the new key, to prove someone holds it. */
export const keyPossession = (
  c: SigningContext,
  key: { newValidator: Address; newConfig: Hex },
) =>
  ({
    domain: domainOf(c),
    types: {
      KeyPossession: [
        { name: "newValidator", type: "address" },
        { name: "newConfig", type: "bytes" },
        { name: "newEpoch", type: "uint256" },
        { name: "instanceId", type: "bytes32" },
      ],
    },
    primaryType: "KeyPossession",
    message: { ...key, newEpoch: c.keyEpoch + 1n, instanceId: c.instanceId },
  }) as const;

export const updateGuardians = (
  c: SigningContext,
  set: { guardians: readonly Address[]; threshold: bigint },
) => {
  only(c, "1");
  return {
    domain: domainOf(c),
    types: {
      UpdateGuardians: [
        { name: "guardians", type: "address[]" },
        { name: "threshold", type: "uint256" },
        ...auth,
      ],
    },
    primaryType: "UpdateGuardians",
    message: { ...set, ...authOf(c) },
  } as const;
};

export const setFrozen = (c: SigningContext, frozen: boolean) =>
  ({
    domain: domainOf(c),
    types: { SetFrozen: [{ name: "frozen", type: "bool" }, ...auth] },
    primaryType: "SetFrozen",
    message: { frozen, ...authOf(c) },
  }) as const;

export const cancelRecovery = (c: SigningContext, proposalId: Hex) => {
  only(c, "1");
  return {
    domain: domainOf(c),
    types: { CancelRecovery: [{ name: "proposalId", type: "bytes32" }, ...auth] },
    primaryType: "CancelRecovery",
    message: { proposalId, ...authOf(c) },
  } as const;
};

export interface BatchCall {
  target: Address;
  value: bigint;
  data: Hex;
}
/** Every call runs, or none. */
export const signedBatch = (c: SigningContext, calls: readonly BatchCall[]) =>
  ({
    domain: domainOf(c),
    types: {
      SignedBatch: [{ name: "calls", type: "Call[]" }, ...auth],
      Call: [
        { name: "target", type: "address" },
        { name: "value", type: "uint256" },
        { name: "data", type: "bytes" },
      ],
    },
    primaryType: "SignedBatch",
    message: { calls, ...authOf(c) },
  }) as const;

// ---------------------------------------------------------------- Recovery V2

export interface PolicyChange {
  guardians: readonly Address[];
  threshold: bigint;
  vetoKey: Address;
}
/** Bound to the policy it replaces instead of a nonce, so a copied owner key cannot get in its way. */
export const changePolicy = (c: SigningContext, change: PolicyChange, guardianSetVersion: bigint) => {
  only(c, "2");
  return {
    domain: domainOf(c),
    types: {
      ChangePolicy: [
        { name: "guardians", type: "address[]" },
        { name: "threshold", type: "uint256" },
        { name: "vetoKey", type: "address" },
        { name: "guardianSetVersion", type: "uint256" },
        { name: "keyEpoch", type: "uint256" },
        { name: "deadline", type: "uint256" },
        { name: "instanceId", type: "bytes32" },
      ],
    },
    primaryType: "ChangePolicy",
    message: { ...change, guardianSetVersion, keyEpoch: c.keyEpoch, deadline: c.deadline, instanceId: c.instanceId },
  } as const;
};

export const signOfLife = (c: SigningContext) => {
  only(c, "2");
  return { domain: domainOf(c), types: { SignOfLife: auth }, primaryType: "SignOfLife", message: authOf(c) } as const;
};

/** Off-chain check before creating an account that this key can sign. */
export const keyChallenge = (chainId: number, instanceId: Hex, signer: Address, nonce: Hex) =>
  ({
    domain: { name: "QGuard key check", version: "1", chainId },
    types: {
      KeyChallenge: [
        { name: "statement", type: "string" },
        { name: "signer", type: "address" },
        { name: "nonce", type: "bytes32" },
        { name: "instanceId", type: "bytes32" },
      ],
    },
    primaryType: "KeyChallenge",
    message: {
      statement: "I control this key. This signature moves nothing.",
      signer,
      nonce,
      instanceId,
    },
  }) as const;
