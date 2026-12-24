import type { Page } from "@playwright/test";
import { createTestClient, createWalletClient, http, keccak256, publicActions, type Address, type Hex, type PrivateKeyAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
import type { LiveDeployment, RecoveryDeployment } from "qguard-sdk";

export const chainInfo = () => JSON.parse(readFileSync(".e2e/chain.json", "utf8")) as { rpc: string; deployment: LiveDeployment; recoveryDeployment: RecoveryDeployment };
export const newKey = () => privateKeyToAccount(generatePrivateKey());
export const testClient = () => createTestClient({ mode: "anvil", transport: http(chainInfo().rpc) }).extend(publicActions);

/** A browser wallet with throwaway keys. It signs in this process, never in the page. */
export async function installWallet(page: Page, keys: PrivateKeyAccount[], chainId = 19480) {
  const { rpc } = chainInfo();
  const state = { shared: keys.map(({ address }) => address), chainId, rejectNext: false, allowed: false, requests: [] as string[], fakeGenesis: false, starveGas: false, ownNonceAndNoAnswer: false,
    /** The wallet is asked, then nothing is ever heard from it, whether or not it sends. */
    silent: null as null | "sends" | "does not send",
    /** What a person does in the wallet while the transaction waits. The page is told the first hash only. */
    replace: null as null | "faster" | "cancel",
    /** Declines to change the network when the page asks. */
    stayOnNetwork: false };
  const keyOf = (address: Address) => {
    const key = keys.find((k) => k.address.toLowerCase() === address.toLowerCase());
    if (!key) throw { code: 4100, message: "Unknown account" };
    return key;
  };
  await page.exposeFunction("__wallet", async (method: string, params: unknown[]) => {
    try {
      state.requests.push(method);
      const asks = ["eth_requestAccounts", "eth_sendTransaction", "eth_signTypedData_v4"].includes(method);
      if (asks && state.rejectNext) {
        state.rejectNext = false;
        throw { code: 4001, message: "User rejected the request." };
      }
      switch (method) {
        case "eth_requestAccounts":
          state.allowed = true;
          return { ok: state.shared };
        case "eth_accounts":
          return { ok: state.allowed ? state.shared : [] };
        case "wallet_requestPermissions":
          return { ok: [{ parentCapability: "eth_accounts", caveats: [{ type: "restrictReturnedAccounts", value: state.shared }] }] };
        case "eth_chainId":
          return { ok: `0x${state.chainId.toString(16)}` };
        case "wallet_switchEthereumChain":
          if (state.stayOnNetwork) throw { code: 4001, message: "User rejected the request." };
          state.chainId = Number((params[0] as { chainId: Hex }).chainId);
          return { ok: null, chainId: `0x${state.chainId.toString(16)}` };
        case "eth_signTypedData_v4": {
          const { domain, types, primaryType, message } = JSON.parse(params[1] as string);
          delete types.EIP712Domain;
          return { ok: await keyOf(params[0] as Address).signTypedData({ domain, types, primaryType, message }) };
        }
        case "eth_sendTransaction": {
          const tx = params[0] as Record<string, Hex>;
          const client = createWalletClient({ account: keyOf(tx.from), transport: http(rpc) });
          const fees = { chain: null, maxFeePerGas: BigInt(tx.maxFeePerGas), maxPriorityFeePerGas: BigInt(tx.maxPriorityFeePerGas) };
          let nonce = Number(tx.nonce);
          if (state.silent === "does not send") return await new Promise(() => {});
          if (state.replace) {
            const first = await keyOf(tx.from).signTransaction({ type: "eip1559", chainId: state.chainId, nonce, gas: BigInt(tx.gas), to: tx.to, data: tx.data, value: BigInt(tx.value ?? 0), maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas });
            const faster = { chain: null, nonce, maxFeePerGas: fees.maxFeePerGas * 2n, maxPriorityFeePerGas: fees.maxPriorityFeePerGas * 2n + 1n };
            await client.sendTransaction(state.replace === "faster" ? { ...faster, to: tx.to, data: tx.data, value: BigInt(tx.value ?? 0), gas: BigInt(tx.gas) } : { ...faster, to: tx.from, value: 0n, gas: 21_000n });
            return { ok: keccak256(first) };
          }
          // Something else in the wallet takes the suggested nonce first, as MetaMask allows.
          if (state.ownNonceAndNoAnswer) await client.sendTransaction({ ...fees, to: tx.from, value: 0n, gas: 21_000n, nonce: nonce++ });
          const hash = await client.sendTransaction({
            ...fees, to: tx.to, data: tx.data, value: BigInt(tx.value ?? 0), gas: state.starveGas ? 30_000n : BigInt(tx.gas), nonce,
          });
          if (state.silent) return await new Promise(() => {});
          if (state.ownNonceAndNoAnswer) throw { code: -32603, message: "The wallet closed before it answered." };
          return { ok: hash };
        }
        case "eth_getBlockByNumber":
          if (state.fakeGenesis) return { ok: { hash: `0x${"11".repeat(32)}` } };
      }
      const response = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      const body = (await response.json()) as { result?: unknown; error?: unknown };
      return body.error ? { error: body.error } : { ok: body.result };
    } catch (error) {
      const { code = -32603, message = String(error) } = error as { code?: number; message?: string };
      return { error: { code, message } };
    }
  });
  await page.addInitScript(() => {
    const listeners: Record<string, ((value: unknown) => void)[]> = {};
    const provider = {
      async request({ method, params = [] }: { method: string; params?: unknown[] }) {
        const reply = await (window as never as { __wallet: (m: string, p: unknown[]) => Promise<{ ok?: unknown; error?: { code: number; message: string }; chainId?: string }> }).__wallet(method, params);
        if (reply.error) throw Object.assign(new Error(reply.error.message), reply.error);
        if (reply.chainId) listeners.chainChanged?.forEach((notify) => notify(reply.chainId));
        return reply.ok;
      },
      on: (event: string, listener: (value: unknown) => void) => void (listeners[event] ??= []).push(listener),
      removeListener: (event: string, listener: (value: unknown) => void) => void (listeners[event] = (listeners[event] ?? []).filter((l) => l !== listener)),
    };
    (window as never as { __emit: (event: string, value: unknown) => void }).__emit = (event, value) => listeners[event]?.forEach((notify) => notify(value));
    const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", {
      detail: Object.freeze({
        info: { uuid: "7b1c1c1e-0000-4000-8000-000000000001", name: "Test Wallet", rdns: "test.wallet", icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>" },
        provider,
      }),
    }));
    window.addEventListener("eip6963:requestProvider", announce);
    announce();
  });
  const emit = (event: string, value: unknown) => page.evaluate(([e, v]) => (window as never as { __emit: (e: string, v: unknown) => void }).__emit(e as string, v), [event, value]);
  return {
    state,
    /** Changes the network in the wallet itself, not from the page. */
    async network(id: number) {
      state.chainId = id;
      await emit("chainChanged", `0x${id.toString(16)}`);
    },
    /** Makes these the shared accounts, first one active, as an account picker would. */
    async use(...accounts: PrivateKeyAccount[]) {
      state.shared = accounts.map(({ address }) => address);
      if (state.allowed) await emit("accountsChanged", state.shared);
    },
  };
}
