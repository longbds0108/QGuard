import { getAddress, isAddressEqual, keccak256, toBytes, type Address, type Hex } from "viem";
import { accountAbi, factoryAbi } from "./abi.ts";
import type { Reader } from "./chain.ts";
import { versionOf, type AccountVersion, type LiveDeployment, type RecoveryDeployment } from "./deployment.ts";
import { QGuardError } from "./errors.ts";
import { accountAbiV2, factoryAbiV2 } from "./recovery-abi.ts";

/**
 * What the SDK knows about each account contract. To add a version: its ABI, a
 * deployment type with its own `accountVersion`, and an entry here.
 */
export const accountVersions = {
  "1": { accountAbi, factoryAbi, status: "deployed", vetoKey: false },
  "2": { accountAbi: accountAbiV2, factoryAbi: factoryAbiV2, status: "prototype", vetoKey: true },
} as const satisfies Record<AccountVersion, object>;

export type KnownDeployment = LiveDeployment | RecoveryDeployment;

export type AccountIdentity =
  | { status: "recognized"; version: "1"; deployment: LiveDeployment }
  | { status: "recognized"; version: "2"; deployment: RecoveryDeployment }
  /** No code, or code that is not an account of any kind. */
  | { status: "not-an-account" }
  /** A clone of a contract that is in none of the given manifests. Do not guess its ABI. */
  | { status: "unknown-implementation"; implementation: Address }
  /** A bare clone that no factory set up. Anything sent there is lost. */
  | { status: "not-initialized"; version: AccountVersion }
  /** The contract contradicts the manifest that names it. */
  | { status: "mismatch"; version: AccountVersion; reason: string };

const CLONE = /^0x363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3$/;

/**
 * Finds out from the chain which version an account has. The implementation its
 * code points to has to be in a manifest, with that manifest's code. What the
 * account then says about itself has to agree. Nothing is tried out with an ABI
 * before that.
 */
export async function identifyAccount(
  reader: Reader, known: readonly KnownDeployment[], address: Address,
): Promise<AccountIdentity> {
  const target = CLONE.exec((await reader.getCode({ address }))?.toLowerCase() ?? "")?.[1];
  if (!target) return { status: "not-an-account" };
  const implementation = getAddress(`0x${target}`);
  const deployment = known.find(({ contracts }) => isAddressEqual(contracts.implementation.address, implementation));
  if (!deployment) return { status: "unknown-implementation", implementation };

  const version = versionOf(deployment);
  const mismatch = (reason: string): AccountIdentity => ({ status: "mismatch", version, reason });
  const chainId = await reader.getChainId();
  if (chainId !== deployment.chainId) return mismatch(`The manifest is for chain ${deployment.chainId}, not ${chainId}.`);
  const code = await reader.getCode({ address: implementation });
  if (!code || keccak256(code) !== deployment.contracts.implementation.codeHash) {
    return mismatch("The implementation does not have the code in the manifest.");
  }
  // Both versions answer these three in the same way.
  const read = { address, abi: accountAbi } as const;
  const [domain, instanceId, keyEpoch] = await Promise.all([
    reader.readContract({ ...read, functionName: "eip712Domain" }),
    reader.readContract({ ...read, functionName: "instanceId" }),
    reader.readContract({ ...read, functionName: "keyEpoch" }),
  ]);
  if (domain[2] !== version) return mismatch(`The account signs as version ${domain[2]}, the manifest says ${version}.`);
  if (instanceId !== deployment.instanceId) return mismatch("The account belongs to another deployment.");
  if (keyEpoch === 0n) return { status: "not-initialized", version };
  return { status: "recognized", version, deployment } as AccountIdentity;
}

/** The deployment of an account, or an error that says why it cannot be used. */
export async function requireAccount<V extends AccountVersion>(
  reader: Reader, known: readonly KnownDeployment[], address: Address, version: V,
): Promise<Extract<KnownDeployment, { accountVersion?: V }>> {
  const identity = await identifyAccount(reader, known, address);
  if (identity.status !== "recognized") {
    throw new QGuardError("NOT_A_QGUARD_ACCOUNT", `${address} is not a usable QGuard account (${identity.status}).`);
  }
  if (identity.version !== version) {
    throw new QGuardError("UNSUPPORTED_ACCOUNT_VERSION", `${address} has account version ${identity.version}, not ${version}.`);
  }
  return identity.deployment as Extract<KnownDeployment, { accountVersion?: V }>;
}

// ----------------------------------------------------------------- validators

export const ALGORITHMS = {
  "ECDSA secp256k1": keccak256(toBytes("ECDSA_SECP256K1")),
} as const;

/** A validator beyond the built-in one, for example a post-quantum one. None is in use. */
export interface ValidatorRecord {
  name: string;
  address: Address;
  codeHash: Hex;
  algorithmId: Hex;
  /** The SDK never prepares anything for `research`. */
  status: "research" | "reviewed";
}
export interface ValidatorInfo {
  name: string;
  algorithmId: Hex | null;
  /** Whether this SDK can build the signatures it needs. */
  supported: boolean;
  reason: string;
  /** Guardians, veto key and the paying wallet all use ECDSA, so no account is, whatever its validator. */
  accountQuantumResistant: false;
}

/** Says what a validator is by its address and code, never by what it claims about itself. */
export async function describeValidator(
  reader: Reader, d: KnownDeployment, validator: Address, records: readonly ValidatorRecord[] = [],
): Promise<ValidatorInfo> {
  const code = await reader.getCode({ address: validator });
  const hash = code ? keccak256(code) : null;
  const say = (name: string, algorithmId: Hex | null, supported: boolean, reason: string): ValidatorInfo =>
    ({ name, algorithmId, supported, reason, accountQuantumResistant: false });
  const builtIn = d.contracts.ecdsaValidator;
  if (isAddressEqual(validator, builtIn.address)) {
    return hash === builtIn.codeHash
      ? say("ECDSA secp256k1", ALGORITHMS["ECDSA secp256k1"], true, "")
      : say("unknown", null, false, "The built-in validator does not have the code in the manifest.");
  }
  const record = records.find(({ address }) => isAddressEqual(address, validator));
  if (!record) return say("unknown", null, false, "This validator is not in any manifest.");
  if (record.codeHash !== hash) return say("unknown", null, false, "The validator does not have the recorded code.");
  return say(
    record.name, record.algorithmId, false,
    record.status === "research" ? "This validator is research code. Do not protect assets with it." : "This SDK cannot sign for this scheme yet.",
  );
}
