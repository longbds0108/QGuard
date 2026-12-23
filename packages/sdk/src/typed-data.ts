import { encodeAbiParameters, type Address, type Hex } from "viem";

/** Everything a signature is bound to besides the operation itself. */
export interface SigningContext {
  account: Address;
  chainId: number;
  instanceId: Hex;
  nonce: bigint;
  keyEpoch: bigint;
  /** Unix seconds. */
  deadline: bigint;
}

const auth = [
  { name: "nonce", type: "uint256" },
  { name: "keyEpoch", type: "uint256" },
  { name: "deadline", type: "uint256" },
  { name: "instanceId", type: "bytes32" },
] as const;

const domainOf = ({ account, chainId }: SigningContext) => ({
  name: "QGuardAccount",
  version: "1",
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
) =>
  ({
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
  }) as const;

export const setFrozen = (c: SigningContext, frozen: boolean) =>
  ({
    domain: domainOf(c),
    types: { SetFrozen: [{ name: "frozen", type: "bool" }, ...auth] },
    primaryType: "SetFrozen",
    message: { frozen, ...authOf(c) },
  }) as const;

export const cancelRecovery = (c: SigningContext, proposalId: Hex) =>
  ({
    domain: domainOf(c),
    types: { CancelRecovery: [{ name: "proposalId", type: "bytes32" }, ...auth] },
    primaryType: "CancelRecovery",
    message: { proposalId, ...authOf(c) },
  }) as const;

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
