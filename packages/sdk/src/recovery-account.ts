import { decodeAbiParameters, isAddressEqual, maxUint256, type Address, type Hex } from "viem";
import type { AccountState, FreezeState } from "./account.ts";
import type { Reader } from "./chain.ts";
import { requireVersion, type RecoveryDeployment } from "./deployment.ts";
import { readMany } from "./read.ts";
import { accountAbiV2 } from "./recovery-abi.ts";
import { requireAccount } from "./versions.ts";

/** An account of version 2. The fields it shares with version 1 mean the same. */
export interface RecoveryAccountState extends AccountState {
  version: "2";
  vetoKey: Address;
  /** Seconds guardians alone wait if both keys are lost. Zero: they never can. */
  lossRecoveryDelay: bigint;
  /** Unix seconds, zero if there was none. */
  lastSignOfLife: bigint;
}

const freezeStates: FreezeState[] = ["none", "owner", "guardians"];
const fields = [
  "validator", "validatorConfig", "nonce", "keyEpoch", "freezeState", "guardians", "guardianThreshold", "guardianSetVersion",
  "recoveryDelay", "vetoKey", "lossRecoveryDelay", "lastSignOfLife",
] as const;

/** Reads the whole account at one block. Throws unless it is a version 2 account of this deployment. */
export async function readRecoveryAccount(reader: Reader, d: RecoveryDeployment, address: Address): Promise<RecoveryAccountState> {
  requireVersion(d, "2");
  await requireAccount(reader, [d], address, "2");
  const blockNumber = await reader.getBlockNumber({ cacheTime: 0 });
  const { results } = await readMany(reader, fields.map((functionName) => ({ address, abi: accountAbiV2, functionName })), blockNumber);
  const failed = results.findIndex((result) => !result.ok);
  if (failed >= 0) throw new Error(`Could not read ${fields[failed]} from the account`);
  const [validator, config, nonce, keyEpoch, freeze, guardians, threshold, guardianSetVersion, recoveryDelay, vetoKey, lossRecoveryDelay, lastSignOfLife] =
    results.map((result) => (result as { value: unknown }).value) as [
      Address, Hex, bigint, bigint, number, readonly Address[], bigint, bigint, bigint, Address, bigint, bigint,
    ];
  return {
    version: "2", address, blockNumber, validator, nonce, keyEpoch, guardians, threshold, guardianSetVersion, recoveryDelay, vetoKey,
    lossRecoveryDelay, lastSignOfLife,
    signer: isAddressEqual(validator, d.contracts.ecdsaValidator.address) ? decodeAbiParameters([{ type: "address" }], config)[0] : null,
    freeze: freezeStates[freeze],
  };
}

export interface RecoveryProposalState {
  id: Hex;
  newValidator: Address;
  newConfig: Hex;
  approvals: bigint;
  /** Unix seconds, or null while the threshold is not reached. */
  approvedAt: bigint | null;
  /** Unix seconds, or null while the veto key has not confirmed. */
  confirmedAt: bigint | null;
  /** Unix seconds, or null while somebody still has to agree. A sign of life can move it back. */
  executableAt: bigint | null;
  expiry: bigint;
  closed: boolean;
  /** The key, the guardians or the veto key changed since, so it can never run. */
  stale: boolean;
}

export async function readRecoveryProposal(reader: Reader, account: RecoveryAccountState, id: Hex): Promise<RecoveryProposalState | null> {
  const read = { address: account.address, abi: accountAbiV2, args: [id], blockNumber: account.blockNumber } as const;
  const [p, approvals, executableAt] = await Promise.all([
    reader.readContract({ ...read, functionName: "recoveryProposal" }),
    reader.readContract({ ...read, functionName: "recoveryApprovals" }),
    reader.readContract({ ...read, functionName: "recoveryExecutableAt" }),
  ]);
  if (p.expiry === 0n) return null;
  return {
    id, newValidator: p.newValidator, newConfig: p.newConfig, approvals, expiry: p.expiry, closed: p.closed,
    approvedAt: p.approvedAt || null, confirmedAt: p.confirmedAt || null,
    executableAt: executableAt === maxUint256 ? null : executableAt,
    stale: p.keyEpoch !== account.keyEpoch || p.guardianSetVersion !== account.guardianSetVersion,
  };
}
