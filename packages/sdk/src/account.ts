import { decodeAbiParameters, type Address, type Hex } from "viem";
import { accountAbi } from "./abi.ts";
import type { Reader } from "./chain.ts";
import { requireVersion, type LiveDeployment } from "./deployment.ts";
import { readMany } from "./read.ts";

export type FreezeState = "none" | "owner" | "guardians";
const freezeStates: FreezeState[] = ["none", "owner", "guardians"];

export interface AccountState {
  address: Address;
  blockNumber: bigint;
  validator: Address;
  /** Set while the ECDSA validator is in use. */
  signer: Address | null;
  nonce: bigint;
  keyEpoch: bigint;
  freeze: FreezeState;
  guardians: readonly Address[];
  threshold: bigint;
  guardianSetVersion: bigint;
  recoveryDelay: bigint;
}

/** Runtime code of an EIP-1167 clone of the reviewed implementation. */
export const cloneCode = (implementation: Address): Hex =>
  `0x363d3d373d3d3d363d73${implementation.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3`;

/**
 * The right code is not enough. Anyone can deploy a bare clone, and because only
 * the factory may initialize one, nothing sent there could ever leave again.
 */
export async function isQGuardAccount(reader: Reader, d: LiveDeployment, address: Address) {
  requireVersion(d, "1");
  const code = await reader.getCode({ address });
  return code?.toLowerCase() === cloneCode(d.contracts.implementation.address) && isInitialized(reader, address);
}
export const isInitialized = async (reader: Reader, address: Address) =>
  (await reader.readContract({ address, abi: accountAbi, functionName: "keyEpoch" })) > 0n;

const fields = [
  "validator", "validatorConfig", "nonce", "keyEpoch", "freezeState",
  "guardians", "guardianThreshold", "guardianSetVersion", "recoveryDelay",
] as const;

/** Reads the whole account at one block, or returns null if it is not ours. */
export async function readAccount(
  reader: Reader,
  d: LiveDeployment,
  address: Address,
): Promise<AccountState | null> {
  if (!(await isQGuardAccount(reader, d, address))) return null;
  const blockNumber = await reader.getBlockNumber({ cacheTime: 0 });
  const { results } = await readMany(
    reader,
    fields.map((functionName) => ({ address, abi: accountAbi, functionName })),
    blockNumber,
  );
  const failed = results.findIndex((result) => !result.ok);
  if (failed >= 0) throw new Error(`Could not read ${fields[failed]} from the account`);
  const [validator, config, nonce, keyEpoch, freeze, guardians, threshold, guardianSetVersion, recoveryDelay] =
    results.map((result) => (result as { value: unknown }).value) as [
      Address, Hex, bigint, bigint, number, readonly Address[], bigint, bigint, bigint,
    ];
  return {
    address, blockNumber, validator, nonce, keyEpoch, guardians, threshold, guardianSetVersion, recoveryDelay,
    signer:
      validator === d.contracts.ecdsaValidator.address
        ? decodeAbiParameters([{ type: "address" }], config)[0]
        : null,
    freeze: freezeStates[freeze],
  };
}
