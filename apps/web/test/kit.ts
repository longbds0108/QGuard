import { createServer } from "node:http";
import { createWalletClient, http, parseEther, type Abi, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { factoryAbi } from "../lib/qguard/abi";
import { readAccount } from "../lib/qguard/account";
import { createReader, qmsTestnet, type Reader } from "../lib/qguard/chain";
import type { LiveDeployment } from "../lib/qguard/deployment";
import type { Explorer } from "../lib/qguard/explorer";
import { nextStep, prepareStep, reconcileStep, verifyStep, type MigrationPlan, type PlanAsset } from "../lib/qguard/migration";
import * as typed from "../lib/qguard/typed-data";
import { artifact, startChain } from "./chain";

/** One local chain per test file. These stay live after open(). */
export let chain: Awaited<ReturnType<typeof startChain>>;
export let reader: Reader;
export let d: LiveDeployment;
export async function open(port: number) {
  chain = await startChain(port);
  reader = createReader(chain.rpc);
  d = chain.deployment;
}
export const close = () => chain?.stop();

export const native: PlanAsset = { kind: "native", token: null, symbol: "QMS", decimals: 18 };
export const newKey = () => privateKeyToAccount(generatePrivateKey());
export type Key = ReturnType<typeof newKey>;
export const walletOf = (account: Key) => createWalletClient({ account, chain: qmsTestnet, transport: http(chain.rpc) });

export async function funded(amount = "10") {
  const key = newKey();
  await chain.client.setBalance({ address: key.address, value: parseEther(amount) });
  return key;
}
export async function mined(hash: Hex) {
  return reader.waitForTransactionReceipt({ hash, pollingInterval: 50 });
}
export async function deploy(name: string, args: unknown[] = []) {
  const from = await funded();
  const { abi, bytecode } = artifact(name);
  const receipt = await mined(await walletOf(from).deployContract({ abi, bytecode, args }));
  return { address: receipt.contractAddress as Address, abi: abi as Abi };
}
export async function write(key: Key, address: Address, abi: Abi, functionName: string, args: unknown[]) {
  return mined(await walletOf(key).writeContract({ address, abi, functionName, args }));
}
export async function createAccount(signer: Key, guardians: Key[], recoveryDelay = 86_400n) {
  const payer = await funded();
  const config = {
    validator: d.contracts.ecdsaValidator.address, validatorConfig: typed.signerConfig(signer.address),
    guardians: guardians.map((g) => g.address), guardianThreshold: 2n, recoveryDelay,
  };
  const salt = generatePrivateKey();
  const predicted = await reader.readContract({ address: d.contracts.factory.address, abi: factoryAbi, functionName: "predictAddress", args: [config, salt] });
  await write(payer, d.contracts.factory.address, factoryAbi, "createAccount", [config, salt]);
  return predicted;
}
export async function context(account: Address): Promise<typed.SigningContext> {
  const state = (await readAccount(reader, d, account))!;
  const { timestamp } = await reader.getBlock();
  return { account, chainId: 19480, instanceId: d.instanceId, nonce: state.nonce, keyEpoch: state.keyEpoch, deadline: timestamp + 3600n };
}
export const authOf = ({ nonce, keyEpoch, deadline }: typed.SigningContext) => ({ nonce, keyEpoch, deadline });
export const finalize = () => chain.client.mine({ blocks: 3 });

export const noExplorer: Explorer = {
  tokensOf: async () => [], approvalsOf: async () => ({ pairs: [], truncated: false }),
  outboundTx: async () => null, nftCount: async () => ({ count: 0, more: false }),
  logsOf: async () => ({ logs: [], truncated: false }), indexedTo: () => reader.getBlockNumber({ cacheTime: 0 }),
};

/** Sends the next step the way the app does. */
export async function sendNext(plan: MigrationPlan, key: Key) {
  const step = nextStep(plan)!;
  const ready = await prepareStep(reader, d, plan, step);
  if (!ready.ok) throw new Error(ready.reason);
  const txHash = await walletOf(key).sendTransaction({ ...ready.request, gas: ready.gas, nonce: ready.nonce, maxFeePerGas: ready.fees.maxFeePerGas, maxPriorityFeePerGas: ready.fees.maxPriorityFeePerGas });
  return replace(plan, { ...step, txHash, nonce: ready.nonce, status: "submitted" });
}
export const replace = (plan: MigrationPlan, step: MigrationPlan["steps"][number]) => ({
  ...plan, steps: plan.steps.map((s) => (s.id === step.id ? step : s)),
});
export async function refresh(plan: MigrationPlan) {
  const observations: Record<string, Awaited<ReturnType<typeof reconcileStep>>["observation"]> = {};
  const verifications = [];
  for (const step of plan.steps) {
    const result = await reconcileStep(reader, plan, step);
    observations[step.id] = result.observation;
    const verification = await verifyStep(reader, plan, result.step, result.observation);
    verifications.push(verification);
    plan = replace(plan, verification.verdict === "verified" ? { ...result.step, status: "verified" } : result.step);
  }
  return { plan, observations, verifications };
}

export type Fault = "429" | "502" | "hang" | { result: unknown };
/** The same chain behind an RPC that misbehaves on request. */
export async function startFaultyRpc() {
  const state = { fault: (() => null) as (method: string, params: unknown[]) => Fault | null, calls: [] as string[] };
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const part of request) text += part;
    const { id, method, params } = JSON.parse(text) as { id: number; method: string; params: unknown[] };
    state.calls.push(method);
    const fault = state.fault(method, params);
    if (fault === "hang") return;
    if (fault === "429" || fault === "502") return void response.writeHead(Number(fault)).end("no");
    response.setHeader("content-type", "application/json");
    if (fault) return void response.end(JSON.stringify({ jsonrpc: "2.0", id, result: fault.result }));
    const answer = await fetch(chain.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: text });
    response.end(await answer.text());
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  return {
    state, url: `http://127.0.0.1:${port}`,
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
