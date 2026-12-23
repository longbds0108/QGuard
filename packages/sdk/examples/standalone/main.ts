/** The page: shows an account, and freezes it with a browser wallet. */
import { createWalletClient, custom, isAddress, numberToHex, type EIP1193Provider } from "viem";
import { createQGuardClient } from "qguard-sdk";
import { setFrozen } from "./freeze.ts";

const qguard = createQGuardClient();
const find = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const tell = (message: string) => (find("status").textContent = message);
const address = () => {
  const value = find<HTMLInputElement>("address").value.trim();
  if (!isAddress(value)) throw new Error("Enter an account address.");
  return value;
};

async function show() {
  const { signer, keyEpoch, freeze } = await qguard.account.getAccount(address());
  find("account").textContent = `Key ${signer}\nEpoch ${keyEpoch}\nFreeze ${freeze}`;
  tell("Read from QMS Testnet.");
}

async function change(freeze: boolean) {
  const provider = (window as { ethereum?: EIP1193Provider }).ethereum;
  if (!provider) throw new Error("No browser wallet found.");
  const [account] = await provider.request({ method: "eth_requestAccounts" });
  const { chain } = qguard;
  // Adding the network also switches to it, in the wallets that support this.
  await provider.request({
    method: "wallet_addEthereumChain",
    params: [{
      chainId: numberToHex(chain.id), chainName: chain.name, nativeCurrency: chain.nativeCurrency,
      rpcUrls: [...chain.rpcUrls.default.http], blockExplorerUrls: chain.blockExplorers && [chain.blockExplorers.default.url],
    }],
  });
  const wallet = createWalletClient({ account, chain, transport: custom(provider) });
  await setFrozen(qguard, wallet, address(), freeze, tell);
  await show();
}

for (const [id, action] of [["read", show], ["freeze", () => change(true)], ["unfreeze", () => change(false)]] as const) {
  const button = find<HTMLButtonElement>(id);
  button.onclick = async () => {
    button.disabled = true;
    tell("Working…");
    await action().catch((error: Error) => tell(error.message));
    button.disabled = false;
  };
}
