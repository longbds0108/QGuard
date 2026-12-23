import { keccak256, type Address, type Hex } from "viem";
import testnet from "../../../../deployments/19480.json";
import type { Reader } from "./chain";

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
export interface Deployment {
  status: "deployed" | "not-deployed";
  chainId: number;
  genesisHash: Hex;
  instanceId: Hex | null;
  contracts: { factory: Deployed; implementation: Deployed; ecdsaValidator: Deployed } | null;
  testTokens: TestToken[];
}
export interface LiveDeployment extends Deployment {
  status: "deployed";
  instanceId: Hex;
  contracts: NonNullable<Deployment["contracts"]>;
}

/** Local end-to-end runs pass their own manifest at build time. */
export const deployment: Deployment = process.env.NEXT_PUBLIC_MANIFEST
  ? (JSON.parse(process.env.NEXT_PUBLIC_MANIFEST) as Deployment)
  : (testnet as unknown as Deployment);

export const isLive = (d: Deployment): d is LiveDeployment =>
  d.status === "deployed" && d.contracts !== null && d.instanceId !== null;

/** Chain ID alone does not survive a testnet reset; this does. */
export const identityOf = (d: Deployment) =>
  `${d.chainId}:${d.genesisHash}:${d.instanceId ?? "none"}`;

export type NetworkCheck =
  | { status: "ok" }
  | { status: "not-deployed" }
  | { status: "wrong-chain"; chainId: number }
  | { status: "genesis-mismatch"; genesisHash: Hex }
  | { status: "code-mismatch"; contract: string }
  | { status: "unreachable"; reason: string };

/**
 * QMS-01 / QMS-14: writing is allowed only when the chain, its genesis and the
 * bytecode of every QGuard contract match the manifest.
 */
export async function checkNetwork(reader: Reader, d: Deployment): Promise<NetworkCheck> {
  try {
    const [chainId, genesis] = await Promise.all([
      reader.getChainId(),
      reader.getBlock({ blockNumber: 0n }),
    ]);
    if (chainId !== d.chainId) return { status: "wrong-chain", chainId };
    if (genesis.hash !== d.genesisHash) {
      return { status: "genesis-mismatch", genesisHash: genesis.hash };
    }
    if (!isLive(d)) return { status: "not-deployed" };
    const wrong = await Promise.all(
      Object.entries(d.contracts).map(async ([name, { address, codeHash }]) => {
        const code = await reader.getCode({ address });
        return code && keccak256(code) === codeHash ? null : name;
      }),
    );
    const contract = wrong.find((name) => name !== null);
    return contract ? { status: "code-mismatch", contract } : { status: "ok" };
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
    unreachable: "QMS Testnet is not answering. Data may be out of date, and sending is off.",
  })[status] ?? "The network could not be checked. Sending is off.";
