import { keccak256, type Address, type Hex } from "viem";
import { manifest } from "./manifest.ts";
import type { Reader } from "./chain.ts";
import { rpcPoolOf } from "./rpc.ts";
import { QGuardError, type QGuardErrorCode } from "./errors.ts";

interface Deployed {
  address: Address;
  codeHash: Hex;
  txHash: Hex;
  block: number;
}
export interface TestToken extends Deployed {
  name: string;
  symbol: string;
  decimals: number;
}
/** Which account contract a deployment creates. The versions have different ABIs and signatures. */
export type AccountVersion = "1" | "2";
export interface Deployment {
  status: "deployed" | "not-deployed";
  /** Manifests written before versions existed have none and mean "1". */
  accountVersion?: AccountVersion;
  chainId: number;
  genesisHash: Hex;
  instanceId: Hex | null;
  contracts: { factory: Deployed; implementation: Deployed; ecdsaValidator: Deployed } | null;
  testTokens: TestToken[];
}
/** A deployment of the V1 contracts, the only ones on QMS Testnet. */
export interface LiveDeployment extends Deployment {
  status: "deployed";
  accountVersion?: "1";
  instanceId: Hex;
  contracts: NonNullable<Deployment["contracts"]>;
}

/** The contracts on QMS Testnet. */
export const testnetDeployment: Deployment = manifest;

/**
 * A deployment of the Recovery V2 contracts. None exists: the contracts are an
 * unaudited prototype. `accountVersion` is required, so a V1 manifest never fits.
 */
export interface RecoveryDeployment extends Deployment {
  status: "deployed";
  accountVersion: "2";
  instanceId: Hex;
  contracts: NonNullable<Deployment["contracts"]>;
}

export const versionOf = (d: Deployment): AccountVersion => d.accountVersion ?? "1";
const isDeployed = (d: Deployment): d is LiveDeployment | RecoveryDeployment =>
  d.status === "deployed" && d.contracts !== null && d.instanceId !== null;
export const isLive = (d: Deployment): d is LiveDeployment => isDeployed(d) && versionOf(d) === "1";
export const isRecoveryDeployment = (d: Deployment): d is RecoveryDeployment => isDeployed(d) && versionOf(d) === "2";

/** Types stop this in TypeScript; this stops it at run time, before an ABI is used on the wrong contract. */
export function requireVersion(d: Deployment, version: AccountVersion): void {
  if (versionOf(d) === version) return;
  throw new QGuardError(
    "UNSUPPORTED_ACCOUNT_VERSION",
    `This function is for account version ${version}, but the deployment has version ${versionOf(d)}.`,
  );
}

/** Chain ID alone does not survive a testnet reset; this does. */
export const identityOf = (d: Deployment) =>
  `${d.chainId}:${d.genesisHash}:${d.instanceId ?? "none"}`;

export type NetworkCheck =
  | { status: "ok" }
  | { status: "not-deployed" }
  | { status: "wrong-chain"; chainId: number }
  | { status: "genesis-mismatch"; genesisHash: Hex }
  | { status: "code-mismatch"; contract: string }
  /** Endpoints show different final blocks, so none can be believed. */
  | { status: "rpc-conflict" }
  /** Right network, but only a backup answers. Reading is fine, sending is not. */
  | { status: "read-only" }
  | { status: "unreachable"; reason: string };

/**
 * QMS-01 / QMS-14: writing is allowed only when the chain, its genesis and the
 * bytecode of every QGuard contract match the manifest.
 */
export async function checkNetwork(reader: Reader, d: Deployment): Promise<NetworkCheck> {
  const pool = rpcPoolOf(reader);
  // Starts now, because a slow backup would otherwise add its whole delay at the end. Never rejects.
  const agreement = pool?.agreement();
  try {
    const [chainId, genesis] = await Promise.all([
      reader.getChainId(),
      reader.getBlock({ blockNumber: 0n }),
    ]);
    if (chainId !== d.chainId) return { status: "wrong-chain", chainId };
    if (genesis.hash !== d.genesisHash) {
      return { status: "genesis-mismatch", genesisHash: genesis.hash };
    }
    if (!isDeployed(d)) return { status: "not-deployed" };
    const wrong = await Promise.all(
      Object.entries(d.contracts).map(async ([name, { address, codeHash }]) => {
        const code = await reader.getCode({ address });
        return code && keccak256(code) === codeHash ? null : name;
      }),
    );
    const contract = wrong.find((name) => name !== null);
    if (contract) return { status: "code-mismatch", contract };
    if ((await agreement) === "conflict") return { status: "rpc-conflict" };
    return { status: pool?.mainIsDown ? "read-only" : "ok" };
  } catch (error) {
    return { status: "unreachable", reason: error instanceof Error ? error.message : String(error) };
  }
}

export const networkProblem = (status: string) =>
  ({
    "not-deployed": "QGuard is not deployed on QMS Testnet yet. You can scan accounts, but creating an account and moving assets are not available.",
    "wrong-chain": "The RPC endpoint answers for a different chain. Sending is off.",
    "genesis-mismatch": "QMS Testnet was restarted, so the saved QGuard deployment no longer exists. Sending is off until it is deployed again.",
    "code-mismatch": "A QGuard contract does not have the expected code. Sending is off.",
    "rpc-conflict": "Two QMS endpoints show different final blocks, so neither can be trusted. Sending is off until they agree again.",
    "read-only": "The main QMS endpoint does not answer. Balances and history come from a backup, and sending is off until the main one is back.",
    unreachable: "QMS Testnet is not answering. Data may be out of date, and sending is off.",
  })[status] ?? "The network could not be checked. Sending is off.";

const problemCodes: Record<Exclude<NetworkCheck["status"], "ok">, QGuardErrorCode> = {
  "not-deployed": "NOT_DEPLOYED", "wrong-chain": "WRONG_CHAIN", "genesis-mismatch": "GENESIS_MISMATCH",
  "code-mismatch": "CODE_MISMATCH", "rpc-conflict": "RPC_CONFLICT", "read-only": "RPC_READ_ONLY", unreachable: "RPC_UNREACHABLE",
};

/** Statuses that allow reading. Only `ok` allows sending. */
export const canRead = (status: NetworkCheck["status"]) => status === "ok" || status === "read-only";

/** Throws unless the chain, its genesis and every QGuard contract match the manifest. */
export async function requireNetwork(reader: Reader, d: Deployment, purpose: "send" | "read" = "send"): Promise<void> {
  const { status } = await checkNetwork(reader, d);
  if (status !== "ok" && !(purpose === "read" && canRead(status))) throw new QGuardError(problemCodes[status], networkProblem(status));
}

/**
 * A wallet uses its own RPC, so its chain is checked too. Call this right
 * before asking a wallet to sign or send.
 */
export async function requireWalletNetwork(wallet: { request: (args: never) => Promise<unknown> }, d: Deployment): Promise<void> {
  const genesis = (await wallet
    .request({ method: "eth_getBlockByNumber", params: ["0x0", false] } as never)
    .catch(() => null)) as { hash?: Hex } | null;
  if (!genesis?.hash) {
    throw new QGuardError("RPC_UNREACHABLE", "Your wallet could not show which network it is connected to. Check its QMS Testnet settings, then try again.");
  }
  if (genesis.hash !== d.genesisHash) {
    throw new QGuardError("GENESIS_MISMATCH", "Your wallet is connected to a different network that uses the same chain ID. Remove it and add QMS Testnet again.");
  }
}
