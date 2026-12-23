import {
  createWalletClient, encodeFunctionData, http, parseEther, parseUnits, type Abi, type Address, type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accountAbi, factoryAbi, testTokenAbi } from "../lib/qguard/abi";
import { isQGuardAccount, readAccount } from "../lib/qguard/account";
import { createReader, MULTICALL3, qmsTestnet, type Reader } from "../lib/qguard/chain";
import { checkNetwork, type LiveDeployment } from "../lib/qguard/deployment";
import { explain } from "../lib/qguard/errors";
import type { Explorer } from "../lib/qguard/explorer";
import {
  buildPlan, planStatus, prepareStep, reconcileStep, nextStep, verifyStep, type MigrationPlan, type PlanAsset,
} from "../lib/qguard/migration";
import { buildReport, reportToMarkdown } from "../lib/qguard/report";
import { scanAccount } from "../lib/qguard/scanner";
import * as typed from "../lib/qguard/typed-data";
import { artifact, startChain } from "./chain";

let chain: Awaited<ReturnType<typeof startChain>>;
let reader: Reader;
let d: LiveDeployment;
const native: PlanAsset = { kind: "native", token: null, symbol: "QMS", decimals: 18 };

const newKey = () => privateKeyToAccount(generatePrivateKey());
type Key = ReturnType<typeof newKey>;
const walletOf = (account: Key) => createWalletClient({ account, chain: qmsTestnet, transport: http(chain.rpc) });

async function funded(amount = "10") {
  const key = newKey();
  await chain.client.setBalance({ address: key.address, value: parseEther(amount) });
  return key;
}
async function mined(hash: Hex) {
  return reader.waitForTransactionReceipt({ hash, pollingInterval: 50 });
}
async function deploy(name: string, args: unknown[] = []) {
  const from = await funded();
  const { abi, bytecode } = artifact(name);
  const receipt = await mined(await walletOf(from).deployContract({ abi, bytecode, args }));
  return { address: receipt.contractAddress as Address, abi: abi as Abi };
}
async function write(key: Key, address: Address, abi: Abi, functionName: string, args: unknown[]) {
  return mined(await walletOf(key).writeContract({ address, abi, functionName, args }));
}
async function createAccount(signer: Key, guardians: Key[], recoveryDelay = 86_400n) {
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
async function context(account: Address): Promise<typed.SigningContext> {
  const state = (await readAccount(reader, d, account))!;
  const { timestamp } = await reader.getBlock();
  return { account, chainId: 19480, instanceId: d.instanceId, nonce: state.nonce, keyEpoch: state.keyEpoch, deadline: timestamp + 3600n };
}
const authOf = ({ nonce, keyEpoch, deadline }: typed.SigningContext) => ({ nonce, keyEpoch, deadline });
const finalize = () => chain.client.mine({ blocks: 3 });

const noExplorer: Explorer = {
  tokensOf: async () => [], approvalsOf: async () => ({ pairs: [], truncated: false }),
  outboundTx: async () => null, nftCount: async () => ({ count: 0, more: false }),
  logsOf: async () => ({ logs: [], truncated: false }),
};

/** Sends the next step the way the app does. */
async function sendNext(plan: MigrationPlan, key: Key) {
  const step = nextStep(plan)!;
  const ready = await prepareStep(reader, d, plan, step);
  if (!ready.ok) throw new Error(ready.reason);
  const txHash = await walletOf(key).sendTransaction({ ...ready.request, gas: ready.gas, nonce: ready.nonce, maxFeePerGas: ready.fees.maxFeePerGas, maxPriorityFeePerGas: ready.fees.maxPriorityFeePerGas });
  return replace(plan, { ...step, txHash, nonce: ready.nonce, status: "submitted" });
}
const replace = (plan: MigrationPlan, step: MigrationPlan["steps"][number]) => ({
  ...plan, steps: plan.steps.map((s) => (s.id === step.id ? step : s)),
});
async function refresh(plan: MigrationPlan) {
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

beforeAll(async () => {
  chain = await startChain(8561);
  reader = createReader(chain.rpc);
  d = chain.deployment;
});
afterAll(() => chain?.stop());

describe("signatures made by the app are accepted by the contract", () => {
  it("creates, executes, freezes, changes guardians, rotates and cancels a recovery", async () => {
    const [owner, next, ...guardians] = [newKey(), newKey(), await funded(), await funded(), await funded()];
    const relayer = await funded();
    const account = await createAccount(owner, guardians);
    expect(await isQGuardAccount(reader, d, account)).toBe(true);
    await chain.client.setBalance({ address: account, value: parseEther("5") });
    const send = (functionName: string, args: unknown[]) => write(relayer, account, accountAbi, functionName, args);

    const target = newKey().address;
    let c = await context(account);
    const call = { target, value: parseEther("1"), data: "0x" as Hex };
    const signature = await owner.signTypedData(typed.signedCall(c, call));
    await send("executeSigned", [{ ...call, ...authOf(c) }, signature]);
    expect(await reader.getBalance({ address: target })).toBe(parseEther("1"));
    // AUTH-03, and the error the app would show.
    const replay = await send("executeSigned", [{ ...call, ...authOf(c) }, signature]).catch(explain);
    expect(replay).toMatchObject({ kind: "contract", message: expect.stringContaining("changed since") });

    c = await context(account);
    await send("setFrozen", [true, authOf(c), await owner.signTypedData(typed.setFrozen(c, true))]);
    expect((await readAccount(reader, d, account))!.freeze).toBe("owner");
    c = await context(account);
    await send("setFrozen", [false, authOf(c), await owner.signTypedData(typed.setFrozen(c, false))]);

    c = await context(account);
    const set = [guardians[0].address, guardians[1].address, newKey().address];
    await send("updateGuardians", [set, 2n, authOf(c), await owner.signTypedData(typed.updateGuardians(c, { guardians: set, threshold: 2n }))]);

    await write(guardians[0], account, accountAbi, "proposeRecovery", [d.contracts.ecdsaValidator.address, typed.signerConfig(next.address), (await reader.getBlock()).timestamp + 200_000n]);
    const [log] = await reader.getContractEvents({ address: account, abi: accountAbi, eventName: "RecoveryProposed", fromBlock: 0n });
    c = await context(account);
    await send("cancelRecovery", [log.args.proposalId, authOf(c), await owner.signTypedData(typed.cancelRecovery(c, log.args.proposalId!))]);

    c = await context(account);
    const key = { newValidator: d.contracts.ecdsaValidator.address, newConfig: typed.signerConfig(next.address) };
    await send("rotateValidator", [key.newValidator, key.newConfig, authOf(c), await owner.signTypedData(typed.rotateValidator(c, key)), await next.signTypedData(typed.keyPossession(c, key))]);
    const state = (await readAccount(reader, d, account))!;
    expect(state).toMatchObject({ signer: next.address, keyEpoch: 2n, address: account });

    c = await context(account);
    const old = await owner.signTypedData(typed.signedCall(c, call));
    expect((await send("executeSigned", [{ ...call, ...authOf(c) }, old]).catch(explain)) as object).toMatchObject({ message: expect.stringContaining("current key") });
    await send("executeSigned", [{ ...call, ...authOf(c) }, await next.signTypedData(typed.signedCall(c, call))]);
    expect(await reader.getBalance({ address: target })).toBe(parseEther("2"));
  });
});

describe("network check", () => {
  it("accepts the deployment and notices replaced code", async () => {
    expect(await checkNetwork(reader, d)).toEqual({ status: "ok" });
    const wrong = { ...d, contracts: { ...d.contracts, factory: { ...d.contracts.factory, codeHash: d.genesisHash } } };
    expect(await checkNetwork(reader, wrong)).toEqual({ status: "code-mismatch", contract: "factory" });
  });
});

describe("scanner", () => {
  it("reads balances, approvals and proves key exposure from a signature", async () => {
    const owner = await funded();
    const [a, b] = d.testTokens;
    await write(owner, a.address, testTokenAbi, "mint", [parseUnits("7", 18)]);
    const spender = newKey().address;
    const { transactionHash } = await write(owner, a.address, testTokenAbi, "approve", [spender, 2n ** 256n - 1n]);
    const scan = await scanAccount({
      reader, deployment: d, address: owner.address,
      explorer: { ...noExplorer, approvalsOf: async () => ({ pairs: [{ token: a.address, spender }], truncated: false }), outboundTx: async () => transactionHash },
    });
    expect(scan.accountType).toBe("eoa");
    expect(scan.keyExposure).toEqual({ status: "observed", txHash: transactionHash });
    expect(scan.tokens.find((t) => t.symbol === "QTA")).toMatchObject({ balance: parseUnits("7", 18), decimals: 18 });
    expect(scan.tokens.find((t) => t.symbol === "QTB")).toMatchObject({ balance: 0n, decimals: 6, address: b.address });
    expect(scan.approvals).toMatchObject([{ spender, unlimited: true, via: "erc20" }]);

    const stranger = await scanAccount({ reader, deployment: d, address: newKey().address, explorer: { ...noExplorer, outboundTx: async () => transactionHash } });
    expect(stranger.keyExposure.status).toBe("unknown");
    const unused = await scanAccount({ reader, deployment: d, address: newKey().address, explorer: noExplorer });
    expect(unused.keyExposure.status).toBe("notObservedWithinCoverage");
  });

  it("QMS-02: works without Multicall3 and keeps failed reads unknown", async () => {
    const code = await reader.getCode({ address: MULTICALL3 });
    const notAToken = d.contracts.ecdsaValidator.address;
    const run = () => scanAccount({ reader, deployment: d, address: newKey().address, explorer: noExplorer, extraTokens: [notAToken] });
    for (const bytecode of [code!, "0x" as Hex]) {
      await chain.client.setCode({ address: MULTICALL3, bytecode });
      const scan = await run();
      expect(scan.tokens.find((t) => t.address === notAToken)).toMatchObject({ balance: null });
      expect(scan.tokens.find((t) => t.symbol === "QTA")?.balance).toBe(0n);
      expect(scan.coverage[0].status).toBe("partial");
    }
    await chain.client.setCode({ address: MULTICALL3, bytecode: code! });
  });

  it("says what is missing when the explorer is down", async () => {
    const down = async () => { throw new Error("QMSScan answered 503"); };
    const scan = await scanAccount({ reader, deployment: d, address: newKey().address, explorer: { tokensOf: down, approvalsOf: down, outboundTx: down, nftCount: down, logsOf: down } });
    expect(scan.keyExposure.status).toBe("unknown");
    expect(scan.coverage.find((c) => c.item === "Token approvals")?.status).toBe("unavailable");
    expect(scan.nfts).toBeNull();
  });
});

describe("migration", () => {
  async function setup() {
    const source = await funded("10");
    const account = await createAccount(newKey(), [newKey(), newKey(), newKey()]);
    const [a, b] = d.testTokens;
    await write(source, a.address, testTokenAbi, "mint", [parseUnits("7", 18)]);
    await write(source, b.address, testTokenAbi, "mint", [parseUnits("3.5", 6)]);
    const asset = (t: typeof a): PlanAsset => ({ kind: "erc20", token: t.address, symbol: t.symbol, decimals: t.decimals });
    return { source, account, a, b, assets: [{ asset: native, amount: "max" as const }, { asset: asset(a), amount: "max" as const }, { asset: asset(b), amount: "max" as const }] };
  }

  it("MIG-01 / MIG-02 / FIN: moves two tokens and QMS, then verifies and reports", async () => {
    const { source, account, a, b, assets } = await setup();
    const draft = await buildPlan({ reader, deployment: d, source: source.address, destination: account, assets });
    let { plan } = draft;
    expect(plan.steps.map((s) => s.asset.symbol)).toEqual(["QTA", "QTB", "QMS"]);

    plan = await sendNext(plan, source);
    await mined(plan.steps[0].txHash!);
    // FIN-01 on a real chain: in a block, not final.
    let view = await refresh(plan);
    expect(view.plan.steps[0].status).toBe("mined");
    expect(view.verifications[0].verdict).toBe("pending");
    plan = view.plan;
    for (let i = 1; i < 3; i++) {
      plan = await sendNext(plan, source);
      await mined(plan.steps[i].txHash!);
      plan = (await refresh(plan)).plan;
    }
    await finalize();
    view = await refresh(plan);
    expect(planStatus(view.plan)).toBe("VERIFIED");
    expect(await reader.readContract({ address: a.address, abi: testTokenAbi, functionName: "balanceOf", args: [account] })).toBe(parseUnits("7", 18));
    expect(await reader.readContract({ address: b.address, abi: testTokenAbi, functionName: "balanceOf", args: [account] })).toBe(parseUnits("3.5", 6));
    // QMS-06: gas was covered and something is left.
    expect(await reader.getBalance({ address: source.address })).toBeGreaterThan(0n);
    expect(await reader.getBalance({ address: account })).toBe(BigInt(view.plan.steps[2].amount));

    const report = buildReport({ ...view, account: await readAccount(reader, d, account), approvals: [], coverage: [], rpcUrl: chain.rpc });
    expect(report).toMatchObject({ status: "VERIFIED", evidenceLevel: "RPC_OBSERVED", missing: [], authentication: { type: "ECDSA", quantumResistant: false } });
    expect(() => JSON.stringify(report)).not.toThrow();
    expect(reportToMarkdown(report)).toContain("| QTB | 3.5 | verified |");

    // Missing data can never read as verified.
    const blind = buildReport({ plan: view.plan, observations: {}, verifications: [], account: null, approvals: null, coverage: [], rpcUrl: chain.rpc });
    expect(blind.status).not.toBe("VERIFIED");
    expect(blind.missing).toContain("finalizedBlock");
  });

  it("MIG-04: a failing second step leaves a partial plan that resumes without repeating", async () => {
    const source = await funded("10");
    const account = await createAccount(newKey(), [newKey(), newKey(), newKey()]);
    const [a] = d.testTokens;
    const pausable = await deploy("PausableToken");
    await write(source, a.address, testTokenAbi, "mint", [5n]);
    await write(source, pausable.address, pausable.abi, "mint", [source.address, 9n]);
    const erc20 = (token: Address, symbol: string): PlanAsset => ({ kind: "erc20", token, symbol, decimals: 18 });
    let { plan } = await buildPlan({ reader, deployment: d, source: source.address, destination: account, assets: [{ asset: erc20(a.address, "QTA"), amount: 5n }, { asset: erc20(pausable.address, "PAUSE"), amount: 9n }] });
    plan = await sendNext(plan, source);
    await mined(plan.steps[0].txHash!);
    plan = (await refresh(plan)).plan;

    await write(source, pausable.address, pausable.abi, "setPaused", [true]);
    // The app refuses to send into a transfer that would fail.
    expect(await prepareStep(reader, d, plan, nextStep(plan)!)).toMatchObject({ ok: false });
    // Force it on chain, as if the pause had landed in between.
    const step = nextStep(plan)!;
    const nonce = await reader.getTransactionCount({ address: source.address });
    const txHash = await walletOf(source).sendTransaction({ to: pausable.address, data: encodeFunctionData({ abi: testTokenAbi, functionName: "transfer", args: [account, 9n] }), gas: 100_000n });
    await reader.waitForTransactionReceipt({ hash: txHash, pollingInterval: 50 });
    plan = replace(plan, { ...step, txHash, nonce, status: "submitted" });
    await finalize();
    plan = (await refresh(plan)).plan;
    expect(plan.steps.map((s) => s.status)).toEqual(["verified", "failed"]);
    expect(planStatus(plan)).toBe("PARTIAL");

    await write(source, pausable.address, pausable.abi, "setPaused", [false]);
    const first = plan.steps[0].txHash;
    plan = await sendNext(plan, source);
    await mined(plan.steps[1].txHash!);
    await finalize();
    plan = (await refresh(plan)).plan;
    expect(planStatus(plan)).toBe("VERIFIED");
    expect(plan.steps[0].txHash).toBe(first);
    expect(nextStep(plan)).toBeNull();
  });

  it("MIG-06: refuses a token that keeps a fee", async () => {
    const source = await funded();
    const account = await createAccount(newKey(), [newKey(), newKey(), newKey()]);
    const token = await deploy("FeeToken");
    await write(source, token.address, token.abi, "mint", [source.address, 1000n]);
    await expect(
      buildPlan({ reader, deployment: d, source: source.address, destination: account, assets: [{ asset: { kind: "erc20", token: token.address, symbol: "FEE", decimals: 18 }, amount: 1000n }] }),
    ).rejects.toThrow(/differs from the amount sent/);
  });

  it("MIG-03: refuses amounts the source cannot cover, and unsafe destinations", async () => {
    const { source, account, assets } = await setup();
    const build = (over: object) => buildPlan({ reader, deployment: d, source: source.address, destination: account, assets, ...over });
    await expect(build({ assets: [{ asset: native, amount: parseEther("10") }] })).rejects.toThrow(/too little for gas/);
    await expect(build({ assets: [{ ...assets[1], amount: parseUnits("8", 18) }] })).rejects.toThrow(/more than the balance/);
    await expect(build({ destination: newKey().address })).rejects.toThrow(/not a deployed QGuard account/);
    await expect(build({ destination: d.contracts.implementation.address })).rejects.toThrow(/not a deployed QGuard account/);
    await expect(build({ assets: [assets[1], assets[1]] })).rejects.toThrow(/twice/);
    const poor = await funded("0");
    await expect(build({ source: poor.address, assets: [{ asset: native, amount: "max" }] })).rejects.toThrow(/no QMS left/);
  });

  it("QMS-05 / QMS-14: asks for a new amount when fees rise, and drops plans from another deployment", async () => {
    const { source, account } = await setup();
    const { plan } = await buildPlan({ reader, deployment: d, source: source.address, destination: account, assets: [{ asset: native, amount: "max" }] });
    await chain.client.setNextBlockBaseFeePerGas({ baseFeePerGas: 10n ** 14n });
    await chain.client.mine({ blocks: 1 });
    const later = await prepareStep(reader, d, plan, plan.steps[0]);
    expect(later).toMatchObject({ ok: false, reason: expect.stringContaining("Fees or the balance changed") });
    expect((later as { suggestedAmount: bigint }).suggestedAmount).toBeLessThan(BigInt(plan.steps[0].amount));
    await chain.client.setNextBlockBaseFeePerGas({ baseFeePerGas: 7n });
    await chain.client.mine({ blocks: 1 });
    expect(await prepareStep(reader, { ...d, instanceId: d.genesisHash }, plan, plan.steps[0])).toMatchObject({ ok: false, reason: expect.stringContaining("earlier deployment") });
    expect(await prepareStep(reader, d, plan, plan.steps[0], Date.now() + 2 * 86_400_000)).toMatchObject({ ok: false, reason: expect.stringContaining("expired") });
  });

  it("MIG-05 / UI-03: recovers a lost hash by nonce and spots a replacement", async () => {
    const { source, account } = await setup();
    const { plan } = await buildPlan({ reader, deployment: d, source: source.address, destination: account, assets: [{ asset: native, amount: parseEther("1") }] });
    const step = plan.steps[0];
    const nonce = await reader.getTransactionCount({ address: source.address });

    // Nothing sent: stays unknown, so the app does not offer a second send on its own.
    const waiting = await reconcileStep(reader, plan, { ...step, status: "signing", nonce });
    expect(waiting.step.status).toBe("unknown");

    // Sent, but the page closed before the hash was saved.
    const hash = await walletOf(source).sendTransaction({ to: account, value: parseEther("1"), nonce });
    await mined(hash);
    const found = await reconcileStep(reader, plan, { ...step, status: "signing", nonce });
    expect(found.step).toMatchObject({ txHash: hash, status: "mined" });

    // Cancelled in the wallet: a different transaction took the nonce.
    const other = await walletOf(source).sendTransaction({ to: source.address, value: 0n, nonce: nonce + 1 });
    await mined(other);
    const replaced = await reconcileStep(reader, plan, { ...step, status: "submitted", nonce: nonce + 1, txHash: `0x${"ab".repeat(32)}` });
    expect(replaced.step).toMatchObject({ status: "replaced", txHash: undefined });
    expect(nextStep(replace(plan, replaced.step))?.id).toBe("native");
  });

  it("QMS-11: a reward in the balance is not counted as migrated", async () => {
    const { source, account } = await setup();
    let { plan } = await buildPlan({ reader, deployment: d, source: source.address, destination: account, assets: [{ asset: native, amount: parseEther("1") }] });
    await chain.client.setBalance({ address: account, value: parseEther("50") });
    // The balance is already far above the target, but no transfer happened.
    expect((await refresh(plan)).verifications[0].verdict).toBe("pending");
    plan = await sendNext(plan, source);
    await mined(plan.steps[0].txHash!);
    await finalize();
    const view = await refresh(plan);
    expect(view.verifications[0]).toMatchObject({ verdict: "verified" });
    const report = buildReport({ ...view, account: null, approvals: null, coverage: [], rpcUrl: "" });
    expect(report.assets[0].amount).toBe("1");
  });
});
