/** Freezes or unfreezes an account with the user's own wallet. The SDK never sees a key. */
import { isAddressEqual, type Account, type Address, type Chain, type Hex, type Transport, type WalletClient } from "viem";
import { createQGuardActions, requireWalletNetwork, type QGuardClient } from "qguard-sdk";

export async function setFrozen(
  qguard: QGuardClient, wallet: WalletClient<Transport, Chain, Account>, address: Address, freeze: boolean,
  tell: (message: string) => void = () => {}, pollingInterval = 4_000,
) {
  const actions = createQGuardActions(qguard);
  const operation = await (freeze ? actions.freezeAccount(address) : actions.unfreezeAccount(address));
  await requireWalletNetwork(wallet, qguard.deployment);

  const signatures: Hex[] = [];
  for (const { by, typedData } of operation.signatures) {
    if (!isAddressEqual(by, wallet.account.address)) throw new Error(`Only the account's key can sign this: ${by}`);
    tell("Sign the message in your wallet.");
    signatures.push(await wallet.signTypedData({ ...(typedData as Parameters<typeof wallet.signTypedData>[0]), account: wallet.account }));
  }
  // Simulates the call too, so a transaction that would fail never reaches the wallet.
  const transaction = await actions.prepareTransaction(operation, wallet.account.address, signatures);
  tell("Confirm the transaction in your wallet.");
  const hash = await wallet.sendTransaction({ ...transaction, account: wallet.account });
  tell(`Sent: ${hash}. Waiting until it is final.`);
  // A reverted transaction can be final too, so look at the state.
  const { state } = await qguard.finality.waitForFinality(hash, { pollingInterval });
  if (state !== "FINALIZED_SUCCESS") throw new Error(`The transaction ended as ${state}`);
  return hash;
}
