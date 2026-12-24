/**
 * Recovery V2: `npm run version -- 0x…` tells which version an account has. Needs no key.
 *
 * Version 2 is an unaudited prototype and not deployed on QMS Testnet. `recover` below
 * therefore needs the manifest of a deployment of your own, for example the one that
 * scripts/deploy-v2.sh writes for a local chain.
 */
import type { Account, Address, Chain, Hex, Transport, WalletClient } from "viem";
import {
  createReader, identifyAccount, isLive, recoveryOperations, testnetDeployment, type Operation, type RecoveryClient,
} from "qguard-sdk";

type Wallet = WalletClient<Transport, Chain, Account>;

/** Every guardian, and the veto key, sends from an own wallet. The owner key has no part in this. */
export async function recover(client: RecoveryClient, account: Address, newOwner: Address, guardians: readonly Wallet[], vetoKey: Wallet) {
  const send = async (wallet: Wallet, operation: Operation): Promise<Hex> => {
    // Checks the network and runs the call first. An operation that would fail never reaches the wallet.
    const transaction = await client.simulate(operation, wallet.account.address);
    const hash = await wallet.sendTransaction({ ...transaction, account: wallet.account });
    const { state, detail } = await client.waitForFinality(hash);
    if (state !== "FINALIZED_SUCCESS") throw new Error(`${operation.name}: ${detail}`);
    return hash;
  };
  const { threshold } = await client.getRecoveryPolicy(account);
  const [first, ...others] = guardians.slice(0, Number(threshold));
  await send(first, await client.buildRecoveryRequest(account, newOwner));
  const [request] = await client.getRecoveryRequests(account);
  for (const guardian of others) await send(guardian, recoveryOperations.approveRecovery(account, request.id));
  await send(vetoKey, recoveryOperations.confirmRecovery(account, request.id));
  // From here the chain decides. Ask it again later: `executableAt` says when, `status` says "ready".
  return (await client.getRecoveryRequests(account)).find(({ id }) => id === request.id)!;
}

if (process.argv[1]?.endsWith("recovery.ts")) {
  if (!isLive(testnetDeployment)) throw new Error("This package names no deployed contracts.");
  const address = (process.argv[2] ?? "0xcD22F8969edB57C771522F3Bca5AAFB5F6e6A669") as Address;
  const identity = await identifyAccount(createReader(undefined, { genesisHash: testnetDeployment.genesisHash }), [testnetDeployment], address);
  console.log(address, identity.status === "recognized" ? `version ${identity.version}` : identity.status);
}
