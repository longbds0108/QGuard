import {
  createQmsscan, createReader, defineQmsTestnet, EXPLORER_URL, isRecoveryDeployment, QMS_ENDPOINTS, RPC_URL, testnetDeployment,
  type Deployment, type RecoveryDeployment,
} from "qguard-sdk";

/** What this site points at. Local end-to-end runs replace all three at build time. */
export const rpcUrl = process.env.NEXT_PUBLIC_RPC_URL || RPC_URL;
export const explorerUrl = (process.env.NEXT_PUBLIC_EXPLORER_URL || EXPLORER_URL).replace(/\/$/, "");
export const deployment: Deployment = process.env.NEXT_PUBLIC_MANIFEST
  ? (JSON.parse(process.env.NEXT_PUBLIC_MANIFEST) as Deployment)
  : testnetDeployment;
/**
 * The Recovery V2 prototype. Null on the public site, because it is not deployed
 * on QMS Testnet. Removing the variable is also the way to switch it off again.
 */
const manifestV2 = process.env.NEXT_PUBLIC_RECOVERY_MANIFEST ? (JSON.parse(process.env.NEXT_PUBLIC_RECOVERY_MANIFEST) as Deployment) : null;
export const recoveryDeployment: RecoveryDeployment | null =
  manifestV2 && isRecoveryDeployment(manifestV2) && manifestV2.genesisHash === deployment.genesisHash ? manifestV2 : null;

export const qmsTestnet = defineQmsTestnet({ rpcUrl, explorerUrl });
// An endpoint of one's own comes with a backup only if that is configured too.
const ownEndpoints = [process.env.NEXT_PUBLIC_RPC_URL, process.env.NEXT_PUBLIC_RPC_BACKUP_URL].flatMap((url) => (url ? [{ url }] : []));
const endpoints = rpcUrl === RPC_URL ? QMS_ENDPOINTS : ownEndpoints;
/** The one reader of this site. A reader made elsewhere would miss the configured endpoint. */
export const reader = createReader(endpoints, { genesisHash: deployment.genesisHash });
export const qmsscan = createQmsscan(explorerUrl);

export const explorerLink = {
  tx: (hash: string) => `${explorerUrl}/tx/${hash}`,
  address: (address: string) => `${explorerUrl}/address/${address}`,
  block: (number: string | bigint) => `${explorerUrl}/block/${number}`,
};
