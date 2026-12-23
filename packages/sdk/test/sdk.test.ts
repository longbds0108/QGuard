import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createWalletClient, encodeFunctionData, erc20Abi, http, parseEther, parseUnits, type Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  accountAbi, askedStep, createQGuardActions, createQGuardClient, factoryAbi, QGuardError, qmsTestnet, reopenedStep, requireWalletNetwork, sentStep, testnetDeployment, testTokenAbi,
  type MigrationPlan, type Operation, type PlanAsset, type PreparedTransaction, type QGuardActions, type QGuardClient,
} from "qguard-sdk";
import {
  chain, close, d, finalize, funded, mined, newKey, noExplorer, open, startFaultyRpc, walletOf, write, type Key,
} from "../../../apps/web/test/kit";
import { migrate } from "../examples/migrate";
import { setFrozen } from "../examples/standalone/freeze";

const root = join(import.meta.dirname, "../../..");
let rpc: Awaited<ReturnType<typeof startFaultyRpc>>;
let qguard: QGuardClient;
let actions: QGuardActions;
beforeAll(async () => {
  await open(8575);
  rpc = await startFaultyRpc();
  qguard = createQGuardClient({ rpcUrl: rpc.url, deployment: d, explorer: noExplorer });
  actions = createQGuardActions(qguard);
});
afterAll(async () => {
  rpc?.stop();
  close();
});

/** What an integrator writes: its own wallets sign and send. The SDK never sees a key. */
const signAll = (operation: Operation, ...keys: Key[]) =>
  Promise.all(operation.signatures.map(({ by, typedData }) => keys.find(({ address }) => address === by)!.signTypedData(typedData as never)));
const send = (transaction: PreparedTransaction, key: Key) =>
  createWalletClient({ account: key, chain: qmsTestnet, transport: http(chain.rpc) }).sendTransaction({ ...transaction, account: key });
async function run(operation: Operation, sender: Key, ...signers: Key[]) {
  const hash = await send(await actions.prepareTransaction(operation, sender.address, await signAll(operation, ...signers)), sender);
  await mined(hash);
  await finalize();
  return qguard.finality.waitForFinality(hash, { pollingInterval: 100, timeout: 20_000 });
}
const codeOf = (promise: Promise<unknown>) => promise.then(() => "no error", (error) => (error instanceof QGuardError ? error.code : `untyped: ${error}`));
async function newAccount(signer = newKey(), guardians = [newKey(), newKey(), newKey()]) {
  const payer = await funded();
  const operation = await actions.createAccount({ signer: signer.address, guardians: guardians.map(({ address }) => address), threshold: 2n, recoveryDelay: 600n });
  const seen = await run(operation, payer, signer);
  expect(seen.state).toBe("FINALIZED_SUCCESS");
  return { account: operation.account, signer, guardians, payer, salt: operation.salt };
}
const native: PlanAsset = { kind: "native", token: null, symbol: "QMS", decimals: 18 };

describe("package", () => {
  it("offers every documented method", () => {
    expect(Object.keys(qguard.network)).toEqual(expect.arrayContaining(["checkCompatibility", "verifyChainId", "verifyGenesis"]));
    expect(Object.keys(qguard.scanner)).toEqual(["scanAccount", "getAssets", "getKnownApprovals", "detectKeyExposure", "getScanCoverage"]);
    expect(Object.keys(qguard.account)).toEqual(["getAccount", "getNonce", "getKeyEpoch", "getValidator", "predictAccountAddress"]);
    expect(Object.keys(qguard.migration)).toEqual([
      "createMigrationPlan", "simulateMigration", "estimateMigrationFee", "resumeMigration", "verifyMigration", "exportMigrationReport",
    ]);
    expect(Object.keys(qguard.finality)).toEqual(["getFinalizedBlock", "getTransactionStatus", "waitForFinality", "verifyCanonicalReceipt"]);
    expect(Object.keys(actions)).toEqual([
      "createAccount", "executeSignedCall", "rotateValidator", "updateGuardians", "freezeAccount", "unfreezeAccount",
      "proposeRecovery", "approveRecovery", "cancelRecovery", "finalizeRecovery", "prepareTransaction", "prepareTransfer",
    ]);
  });
  it("ships the ABI and the addresses that were compiled and deployed", () => {
    for (const [name, abi] of [["QGuardAccount", accountAbi], ["AccountFactory", factoryAbi], ["TestToken", testTokenAbi]] as const) {
      expect(abi).toEqual(JSON.parse(readFileSync(join(root, `contracts/out/${name}.sol/${name}.json`), "utf8")).abi);
    }
    expect(JSON.parse(readFileSync(join(root, "deployments/19480.json"), "utf8"))).toMatchObject(testnetDeployment as object);
  });
  it("publishes only the build, the readme and the license", () => {
    const [{ files }] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: join(import.meta.dirname, ".."), encoding: "utf8" }));
    const names = (files as { path: string }[]).map(({ path }) => path);
    expect(names).toEqual(expect.arrayContaining(["dist/index.js", "dist/index.d.ts", "README.md", "LICENSE", "package.json"]));
    expect(names.filter((name) => !/^(dist\/[a-z-]+\.(js|d\.ts)|README\.md|LICENSE|package\.json)$/.test(name))).toEqual([]);
  });
});

describe("an application that only has the SDK", () => {
  it("creates an account, migrates, survives a crash in between, and exports a report", async () => {
    expect(await qguard.network.checkCompatibility()).toEqual({ status: "ok" });
    const { account, signer, salt, guardians } = await newAccount();
    expect(await qguard.account.predictAccountAddress({ signer: signer.address, guardians: guardians.map((g) => g.address), threshold: 2n, recoveryDelay: 600n }, salt)).toBe(account);
    expect(await qguard.account.getValidator(account)).toMatchObject({ signer: signer.address, type: "ECDSA", quantumResistant: false });

    const source = await funded("10");
    const [token] = d.testTokens;
    await write(source, token.address, testTokenAbi, "mint", [parseUnits("100", token.decimals)]);
    const erc20: PlanAsset = { kind: "erc20", token: token.address, symbol: token.symbol, decimals: token.decimals };
    const { plan } = await qguard.migration.createMigrationPlan({
      source: source.address, destination: account, assets: [{ asset: erc20, amount: "max" }, { asset: native, amount: parseEther("2") }],
    });
    expect((await qguard.migration.simulateMigration(plan)).map(({ status }) => status)).toEqual(["exact", "exact"]);
    const fee = await qguard.migration.estimateMigrationFee(plan);
    expect(fee.reserve).toBeGreaterThan(fee.highestFee);

    let saved: MigrationPlan = plan;
    const keep = (step: MigrationPlan["steps"][number]) => (saved = { ...saved, steps: saved.steps.map((s) => (s.id === step.id ? step : s)) });
    const first = await actions.prepareTransfer(saved);
    keep(askedStep(first.step, first.transaction.nonce));
    await mined(await send(first.transaction, source));
    // The process dies here: the wallet sent it, but the hash was never saved.
    saved = JSON.parse(JSON.stringify(saved));
    expect(await codeOf(actions.prepareTransfer(saved))).toBe("PLAN_REJECTED");
    await finalize();
    const resumed = await qguard.migration.resumeMigration(saved);
    expect(resumed.plan.steps[0].status).toBe("verified");
    expect(resumed.next?.id).toBe("native");
    saved = resumed.plan;

    const second = await actions.prepareTransfer(saved);
    const hash = await send(second.transaction, source);
    keep(sentStep(second.step, second.transaction.nonce, hash));
    await mined(hash);
    expect((await qguard.migration.verifyMigration(saved)).verified).toBe(false);
    await finalize();
    const result = await qguard.migration.verifyMigration(saved);
    expect(result.verified).toBe(true);
    const { report, markdown, json } = await qguard.migration.exportMigrationReport(result);
    expect(report).toMatchObject({ status: "VERIFIED", evidenceLevel: "RPC_OBSERVED", authentication: { quantumResistant: false } });
    expect(JSON.parse(json).planId).toBe(plan.id);
    expect(markdown).toContain(token.symbol);
    expect(await qguard.finality.verifyCanonicalReceipt(hash)).toMatchObject({ final: true, succeeded: true, canonicality: "canonical" });

    // The account can spend what arrived.
    const recipient = newKey().address;
    await run(await actions.executeSignedCall(account, {
      target: token.address, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [recipient, 5n] }),
    }), source, signer);
    expect(await qguard.reader.readContract({ address: token.address, abi: erc20Abi, functionName: "balanceOf", args: [recipient] })).toBe(5n);
  });

  it("freezes, replaces the key, and recovers with guardians", async () => {
    const { account, signer, guardians, payer } = await newAccount();
    for (const guardian of guardians) await chain.client.setBalance({ address: guardian.address, value: parseEther("1") });
    await run(await actions.freezeAccount(account), payer, signer);
    expect((await qguard.account.getAccount(account)).freeze).toBe("owner");
    await run(await actions.unfreezeAccount(account), payer, signer);

    const second = newKey();
    const rotation = await actions.rotateValidator(account, second.address);
    expect(rotation.signatures.map(({ by }) => by)).toEqual([signer.address, second.address]);
    await run(rotation, payer, signer, second);
    expect(await qguard.account.getKeyEpoch(account)).toBe(2n);
    // Signatures of the replaced key are refused before anything is sent.
    const late = await actions.freezeAccount(account);
    expect(await codeOf(actions.prepareTransaction(late, payer.address, [await signer.signTypedData(late.signatures[0].typedData as never)]))).toBe("WRONG_SIGNER");

    for (const guardian of guardians.slice(0, 2)) await run(await actions.freezeAccount(account, "guardian"), guardian);
    expect((await qguard.account.getAccount(account)).freeze).toBe("guardians");

    const third = newKey();
    const idOf = async (operation: Operation, sender: Key) => {
      const { receipt } = await run(operation, sender);
      return receipt!.logs.find(({ topics }) => topics.length === 2)!.topics[1] as Hex;
    };
    const cancelled = await idOf(await actions.proposeRecovery(account, third.address), guardians[0]);
    await run(await actions.cancelRecovery(account, cancelled), payer, second);
    expect(await codeOf(actions.approveRecovery(account, cancelled).then((o) => actions.prepareTransaction(o, guardians[1].address)))).toBe("CONTRACT_REJECTED");

    const id = await idOf(await actions.proposeRecovery(account, third.address), guardians[0]);
    await run(await actions.approveRecovery(account, id), guardians[1]);
    const early = await actions.prepareTransaction(await actions.finalizeRecovery(account, id), payer.address).catch((error) => error);
    expect(early).toMatchObject({ code: "CONTRACT_REJECTED", contractError: "DelayNotElapsed" });
    await chain.client.increaseTime({ seconds: 601 });
    await finalize();
    await run(await actions.finalizeRecovery(account, id), payer);
    expect((await qguard.account.getAccount(account)).signer).toBe(third.address);
    await run(await actions.unfreezeAccount(account), payer, third);
    expect((await qguard.account.getAccount(account)).freeze).toBe("none");
  });

  it("never signs or sends on its own", () => {
    // Everything above went through this proxy, except what the test's wallets sent.
    expect(rpc.state.calls.length).toBeGreaterThan(200);
    expect(rpc.state.calls.filter((method) => /send|sign/i.test(method))).toEqual([]);
  });
});

describe("the migration example", () => {
  async function planned() {
    const { account } = await newAccount();
    const source = await funded("10");
    const [token] = d.testTokens;
    await write(source, token.address, testTokenAbi, "mint", [100n]);
    const erc20: PlanAsset = { kind: "erc20", token: token.address, symbol: token.symbol, decimals: token.decimals };
    const { plan } = await qguard.migration.createMigrationPlan({
      source: source.address, destination: account, assets: [{ asset: erc20, amount: "max" }, { asset: native, amount: parseEther("1") }],
    });
    return { source, plan, sent: () => qguard.reader.getTransactionCount({ address: source.address }) };
  }
  /** Fails the way a wallet or a browser does, before or after the transaction left. */
  const walletWith = (source: Key, after: (calls: number) => void = () => {}, before: (calls: number) => void = () => {}) => {
    const wallet = createWalletClient({ account: source, chain: qmsTestnet, transport: http(chain.rpc) });
    let calls = 0;
    return Object.assign(wallet, {
      sendTransaction: async (request: Parameters<typeof wallet.sendTransaction>[0]) => {
        before(++calls);
        const hash = await createWalletClient({ account: source, chain: qmsTestnet, transport: http(chain.rpc) }).sendTransaction(request);
        after(calls);
        return hash;
      },
    });
  };
  let mining: ReturnType<typeof setInterval>;
  const mine = () => {
    clearInterval(mining);
    mining = setInterval(() => void finalize().catch(() => {}), 250);
  };
  beforeAll(mine);
  afterAll(() => clearInterval(mining));

  it("finishes a plan, and picks it up after the answer to a sent transfer was lost", async () => {
    const { source, plan, sent } = await planned();
    const before = await sent();
    let saved: MigrationPlan = plan;
    const save = async (next: MigrationPlan) => void (saved = JSON.parse(JSON.stringify(next)));
    const lost = walletWith(source, () => { throw new Error("socket hang up"); });
    await expect(migrate(qguard, lost, saved, save, 100)).rejects.toThrow("socket hang up");
    expect(saved.steps[0].status).toBe("signing");
    expect(await migrate(qguard, walletWith(source), saved, save, 100)).toMatchObject({ verified: true });
    expect((await sent()) - before).toBe(2);
  });

  it("waits for a sent transfer that is in no block yet, instead of ending without a result", async () => {
    const { source, plan, sent } = await planned();
    const before = await sent();
    let saved: MigrationPlan = plan;
    const save = async (next: MigrationPlan) => void (saved = JSON.parse(JSON.stringify(next)));
    clearInterval(mining); // Blocks stop, as between two blocks of a slow network.
    await chain.client.setAutomine(false);
    try {
      await expect(migrate(qguard, walletWith(source, () => { throw new Error("socket hang up"); }), saved, save, 100)).rejects.toThrow("socket hang up");
      const again = migrate(qguard, walletWith(source), saved, save, 100);
      await new Promise((done) => setTimeout(done, 1_500));
      expect(saved.steps[0].status).toBe("unknown");
      await chain.client.setAutomine(true);
      mine();
      expect(await again).toMatchObject({ verified: true });
    } finally {
      await chain.client.setAutomine(true);
      mine();
    }
    expect((await sent()) - before).toBe(2);
  });

  it("does not repeat a declined transfer by itself", async () => {
    const { source, plan, sent } = await planned();
    const before = await sent();
    let saved: MigrationPlan = plan;
    const save = async (next: MigrationPlan) => void (saved = next);
    const declines = walletWith(source, undefined, () => { throw Object.assign(new Error("User rejected the request."), { code: 4001 }); });
    await expect(migrate(qguard, declines, saved, save, 100)).rejects.toThrow("rejected");
    expect(saved.steps[0].status).toBe("rejected");
    expect((await migrate(qguard, walletWith(source), saved, save, 100)).verified).toBe(false);
    expect(await sent()).toBe(before);
  });

  it("finds the first attempt when a person opened the step again", async () => {
    const { source, plan } = await planned();
    const first = await actions.prepareTransfer(plan);
    await mined(await send(first.transaction, source));
    const reopened = { ...plan, steps: plan.steps.map((step) => (step.id === first.step.id ? reopenedStep(askedStep(step, first.transaction.nonce)) : step)) };
    expect(await codeOf(actions.prepareTransfer(reopened))).toBe("PLAN_REJECTED");
    await finalize();
    const { plan: current, next } = await qguard.migration.resumeMigration(reopened);
    expect(current.steps[0].status).toBe("verified");
    expect(next?.id).toBe("native");
  });
});

describe("the standalone example", () => {
  it("freezes with one wallet that signs and sends, and refuses another key", async () => {
    const mining = setInterval(() => void finalize().catch(() => {}), 250);
    try {
      const signer = await funded();
      const { account } = await newAccount(signer);
      const walletFor = (key: Key) => createWalletClient({ account: key, chain: qmsTestnet, transport: http(chain.rpc) });
      const said: string[] = [];
      await setFrozen(qguard, walletFor(signer), account, true, (message) => said.push(message), 100);
      expect((await qguard.account.getAccount(account)).freeze).toBe("owner");
      expect(said).toHaveLength(3);
      const stranger = await funded();
      const before = await qguard.reader.getTransactionCount({ address: stranger.address });
      await expect(setFrozen(qguard, walletFor(stranger), account, false, undefined, 100)).rejects.toThrow("Only the account's key");
      expect(await qguard.reader.getTransactionCount({ address: stranger.address })).toBe(before);
      await setFrozen(qguard, walletFor(signer), account, false, undefined, 100);
      expect((await qguard.account.getAccount(account)).freeze).toBe("none");
    } finally {
      clearInterval(mining);
    }
  });
});

describe("errors have a code", () => {
  it("for input, accounts and keys", async () => {
    const { account, signer, guardians, payer } = await newAccount();
    const other = await funded();
    expect(await codeOf(qguard.account.getAccount("0x123"))).toBe("INVALID_INPUT");
    expect(await codeOf(qguard.account.getNonce(other.address))).toBe("NOT_A_QGUARD_ACCOUNT");
    expect(await codeOf(actions.rotateValidator(account, signer.address))).toBe("INVALID_INPUT");
    expect(await codeOf(actions.rotateValidator(account, guardians[0].address))).toBe("INVALID_INPUT");
    expect(await codeOf(actions.rotateValidator(account, d.contracts.factory.address))).toBe("INVALID_INPUT");
    expect(await codeOf(qguard.migration.createMigrationPlan({ source: other.address, destination: account, assets: [{ asset: native, amount: parseEther("99") }] }))).toBe("PLAN_REJECTED");
    const operation = await actions.freezeAccount(account);
    expect(await codeOf(actions.prepareTransaction(operation, payer.address))).toBe("SIGNATURE_MISSING");
    expect(await codeOf(actions.prepareTransaction(operation, payer.address, ["0x1234"]))).toBe("WRONG_SIGNER");
    const broke = newKey().address;
    expect(await codeOf(actions.prepareTransaction(operation, broke, await signAll(operation, signer)))).toBe("INSUFFICIENT_FUNDS");
    // A guardian that is not one is stopped by the contract, in the simulation.
    expect(await codeOf(actions.prepareTransaction(await actions.freezeAccount(account, "guardian"), other.address))).toBe("CONTRACT_REJECTED");
  });

  it("for networks", async () => {
    const restarted = { ...d, genesisHash: `0x${"11".repeat(32)}` as Hex };
    const stale = createQGuardClient({ rpcUrl: chain.rpc, deployment: restarted, explorer: noExplorer });
    expect((await stale.network.checkCompatibility()).status).toBe("genesis-mismatch");
    expect(await stale.network.verifyGenesis()).toBe(false);
    expect(await codeOf(createQGuardActions(stale).freezeAccount(newKey().address))).toBe("GENESIS_MISMATCH");
    const missing = createQGuardClient({ rpcUrl: chain.rpc, deployment: { ...d, status: "not-deployed", contracts: null, instanceId: null }, explorer: noExplorer });
    expect(await codeOf(missing.account.getAccount(newKey().address))).toBe("NOT_DEPLOYED");
    const hash: Hex = `0x${"ab".repeat(32)}`;
    expect(await codeOf(qguard.finality.waitForFinality(hash, { timeout: 200, pollingInterval: 100 }))).toBe("TIMEOUT");
    // A new client each time: a read that is still retrying is shared with the next one that asks the same.
    const finalized = () => codeOf(createQGuardClient({ rpcUrl: rpc.url, deployment: d, explorer: noExplorer }).finality.getFinalizedBlock());
    rpc.state.fault = () => "429";
    expect(await finalized()).toBe("RATE_LIMITED");
    rpc.state.fault = () => "502";
    expect(await finalized()).toBe("RPC_UNREACHABLE");
    rpc.state.fault = () => null;
    expect(await finalized()).toBe("no error");
  });

  it("for a wallet that uses another network than the reader", async () => {
    const wallet = walletOf(newKey());
    expect(await codeOf(requireWalletNetwork(wallet, d))).toBe("no error");
    expect(await codeOf(requireWalletNetwork(wallet, { ...d, genesisHash: `0x${"11".repeat(32)}` }))).toBe("GENESIS_MISMATCH");
    expect(await codeOf(requireWalletNetwork({ request: async () => { throw new Error("offline"); } }, d))).toBe("RPC_UNREACHABLE");
  });
});
