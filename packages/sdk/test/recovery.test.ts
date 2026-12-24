import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWalletClient, encodeFunctionData, http, multicall3Abi, parseEther, parseUnits, zeroAddress, type Address, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildMoveReport, createRecoveryClient, MULTICALL3, moveReportToMarkdown, operations, policyProblems, QGuardError, qmsTestnet, readMoveBalances, readStateFinality, RECOVERY_DEFAULTS,
  RECOVERY_LIMITS, recoveryOperations, resumeAccountMove, rpcExplorer, setupProblems, testTokenAbi, testnetDeployment, toQGuardError, type Operation,
  type PlanAsset, type RecoveryAccountSetup, type RecoveryClient, type RecoveryDeployment, type RecoveryRequest,
} from "qguard-sdk";
import { recover } from "../examples/standalone/recovery";
import { chain, close, createAccount, d, finalize, funded, mined, newKey, open, reader, startFaultyRpc, write, type Key } from "../../../apps/web/test/kit";

let v2: RecoveryDeployment;
let client: RecoveryClient;
beforeAll(async () => {
  await open(8586);
  v2 = chain.recoveryDeployment;
  client = createRecoveryClient({ deployment: v2, legacy: d, reader, explorer: rpcExplorer(reader) });
});
afterAll(close);

const DAY = 86_400n;
const wallet = (account: Key) => createWalletClient({ account, chain: qmsTestnet, transport: http(chain.rpc) });
const sign = (operation: Operation, ...keys: Key[]) => Promise.all(operation.signatures.map((wanted) =>
  keys.find(({ address }) => address === wanted.by)!.signTypedData(wanted.typedData as never)));
/** The way an integrator would: sign, simulate, send with one's own wallet. */
async function run(operation: Operation, sender: Key, ...signers: Key[]) {
  const signatures = await sign(operation, ...signers);
  const { account, ...transaction } = await client.simulate(operation, sender.address, signatures);
  expect(account).toBe(sender.address);
  const receipt = await mined(await wallet(sender).sendTransaction({ ...transaction, account: sender, chain: qmsTestnet }));
  expect(receipt.status).toBe("success");
  return receipt;
}
const codeOf = (promise: Promise<unknown>) => promise.then(() => "no error", (error) => (error instanceof QGuardError ? error.code : `untyped: ${error}`));
const refusal = (promise: Promise<unknown>) => promise.then(() => "no error", (error) => toQGuardError(error).contractError);
const pass = async (seconds: bigint) => {
  await chain.client.increaseTime({ seconds: Number(seconds) });
  await chain.client.mine({ blocks: 1 });
};

async function people() {
  const [owner, veto, ...guardians] = await Promise.all(Array.from({ length: 5 }, () => funded()));
  const setup: RecoveryAccountSetup = {
    signer: owner.address, vetoKey: veto.address, guardians: guardians.map(({ address }) => address), threshold: 2n,
    recoveryDelay: RECOVERY_DEFAULTS.recoveryDelay, lossRecoveryDelay: RECOVERY_DEFAULTS.lossRecoveryDelay,
  };
  return { owner, veto, guardians, setup };
}
async function account(change: Partial<RecoveryAccountSetup> = {}) {
  const parties = await people();
  const setup = { ...parties.setup, ...change };
  const operation = await client.buildAccount(setup);
  await run(operation, await funded(), parties.owner, parties.veto);
  return { ...parties, setup, address: operation.account };
}
const requests = async (address: Address) => client.getRecoveryRequests(address);
const newest = async (address: Address): Promise<RecoveryRequest> => (await requests(address))[0];

describe("a new version 2 account", () => {
  it("starts with the owner's decisions: guardians alone never recover unless that is turned on, then after 90 days", async () => {
    expect(RECOVERY_DEFAULTS).toEqual({ recoveryDelay: 600n, mainnetRecoveryDelay: 172_800n, lossRecoveryDelay: 0n, lossRecoveryDelayWhenOn: 90n * DAY });
    const { address, setup } = await account();
    expect(await client.getRecoveryPolicy(address)).toMatchObject({ guardiansAlone: { enabled: false }, recoveryDelay: 600n, vetoKey: setup.vetoKey });
    const { address: other } = await account({ lossRecoveryDelay: RECOVERY_DEFAULTS.lossRecoveryDelayWhenOn });
    expect((await client.getRecoveryPolicy(other)).guardiansAlone).toEqual({ enabled: true, after: 90n * DAY, lastSignOfLife: null });
    expect(await client.getGuardians(address)).toEqual({ guardians: setup.guardians, threshold: 2n, version: 1n, vetoKey: setup.vetoKey });
    expect(await client.identify(address)).toMatchObject({ status: "recognized", version: "2" });
  });

  it("is created only after both keys signed that somebody holds them", async () => {
    const { owner, veto, setup } = await people();
    const operation = await client.buildAccount(setup);
    expect(operation.signatures.map(({ by }) => by)).toEqual([owner.address, veto.address]);
    const [first] = await sign(operation, owner, veto);
    expect(await codeOf(client.simulate(operation, owner.address, [first]))).toBe("SIGNATURE_MISSING");
    // Somebody who mistyped the veto key cannot sign for it.
    const forged = await newKey().signTypedData(operation.signatures[1].typedData as never);
    expect(await codeOf(client.simulate(operation, owner.address, [first, forged]))).toBe("WRONG_SIGNER");
  });

  it("is refused before anybody signs for exactly the setups that the contract refuses", async () => {
    const { setup } = await people();
    const g = Array.from({ length: 8 }, () => newKey().address);
    const cases: Partial<RecoveryAccountSetup>[] = [
      {}, { guardians: g.slice(0, 2) }, { guardians: g }, { guardians: g.slice(0, 7), threshold: 4n }, { guardians: g.slice(0, 7), threshold: 3n },
      { guardians: g.slice(0, 7), threshold: 7n }, { guardians: g.slice(0, 4), threshold: 2n }, { guardians: g.slice(0, 4), threshold: 3n },
      { threshold: 1n }, { threshold: 3n }, { guardians: [g[0], g[1], g[0]] }, { vetoKey: setup.guardians[0] }, { vetoKey: setup.signer },
      { guardians: [setup.signer, g[0], g[1]] }, { recoveryDelay: 599n }, { recoveryDelay: 30n * DAY }, { recoveryDelay: 30n * DAY + 1n },
      { lossRecoveryDelay: 1n }, { lossRecoveryDelay: 30n * DAY - 1n }, { lossRecoveryDelay: 30n * DAY }, { lossRecoveryDelay: 180n * DAY }, { lossRecoveryDelay: 180n * DAY + 1n },
    ];
    let refused = 0;
    for (const change of cases) {
      const wanted = { ...setup, ...change };
      const request = recoveryOperations.createAccount(v2, zeroAddress, wanted, generatePrivateKey(), "0x").toTransaction(["0x", "0x"]);
      const accepted = await reader.call({ account: setup.signer, ...request }).then(() => true, () => false);
      expect(setupProblems(wanted).length === 0, JSON.stringify(change, (_, v) => (typeof v === "bigint" ? `${v}` : v))).toBe(accepted);
      if (!accepted) refused++;
    }
    expect(refused).toBe(16);
    expect(await codeOf(client.buildAccount({ ...setup, threshold: 1n }))).toBe("INVALID_INPUT");
    expect(await codeOf(client.buildAccount({ ...setup, signer: d.testTokens[0].address }))).toBe("INVALID_INPUT");
    expect(RECOVERY_LIMITS.guardians).toEqual({ min: 3, max: 7 });
    expect(policyProblems({ ...setup, signer: null })).toEqual([]);
  });
});

describe("recovery requests", () => {
  it("say who still has to act, from the first guardian to the new key", async () => {
    const { address, veto, guardians, owner } = await account();
    const next = newKey();
    expect(await requests(address)).toEqual([]);
    const proposal = await run(await client.buildRecoveryRequest(address, next.address), guardians[0]);
    let seen = await newest(address);
    expect(seen).toMatchObject({
      status: "collecting", approvedBy: [guardians[0].address], approvals: 1n, withdrawnBy: [], approvedAt: null, confirmedAt: null, executableAt: null,
      byGuardiansAlone: false, proposedTx: proposal.transactionHash, executedTx: null,
    });
    const { id } = seen;

    await run(recoveryOperations.approveRecovery(address, id), guardians[2]);
    seen = await newest(address);
    // Turned off, so without the veto key there is no date at all.
    expect(seen).toMatchObject({ status: "needs-veto-key", approvedBy: [guardians[0].address, guardians[2].address], executableAt: null });
    expect((await client.getAccount(address)).freeze).toBe("guardians");
    expect(await refusal(reader.estimateGas({ account: owner.address, ...recoveryOperations.executeRecovery(address, id).toTransaction() }))).toBe("NotScheduled");

    await run(recoveryOperations.confirmRecovery(address, id), veto);
    seen = await newest(address);
    expect(seen).toMatchObject({ status: "waiting", executableAt: seen.confirmedAt! + 600n, byGuardiansAlone: false });
    await pass(601n);
    expect((await newest(address)).status).toBe("ready");
    const done = await run(recoveryOperations.executeRecovery(address, id), await funded());
    expect(await newest(address)).toMatchObject({ status: "executed", executedTx: done.transactionHash });
    expect(await client.getAccount(address)).toMatchObject({ signer: next.address, freeze: "owner", keyEpoch: 2n });
    const { events, problem } = await client.getHistory(address);
    expect(problem).toBeNull();
    expect(events.map(({ name }) => name)).toEqual([
      "ValidatorRotated", "GuardiansUpdated", "VetoKeyChanged", "RecoveryProposed", "RecoveryApproved", "FreezeVoted", "RecoveryApproved", "FreezeVoted",
      "FreezeChanged", "RecoveryScheduled", "RecoveryConfirmed", "RecoveryScheduled", "ValidatorRotated", "FreezeChanged", "RecoveryExecuted",
    ]);
    const veto_ = events.find((event) => event.name === "VetoKeyChanged");
    // `args` is typed by `name`: this line does not compile if it is not.
    expect(veto_?.name === "VetoKeyChanged" && veto_.args.vetoKey).toBe(veto.address);
  });

  it("tell refused, withdrawn, expired and replaced ones apart", async () => {
    const { address, veto, guardians, owner } = await account();
    const { timestamp } = await reader.getBlock();
    const propose = async (expiry?: bigint) => {
      await run(await client.buildRecoveryRequest(address, newKey().address, expiry), guardians[0]);
      return (await newest(address)).id;
    };
    const refused = await propose();
    await run(recoveryOperations.vetoRecovery(address, refused), veto);
    const withdrawn = await propose();
    await run(recoveryOperations.voteCancelRecovery(address, withdrawn), guardians[1]);
    expect(await newest(address)).toMatchObject({ status: "collecting", withdrawnBy: [guardians[1].address] });
    await run(recoveryOperations.voteCancelRecovery(address, withdrawn), guardians[2]);
    const short = await propose(timestamp + DAY);
    const open = await propose();
    await pass(2n * DAY);
    const status = async () => Object.fromEntries((await requests(address)).map(({ id, status: s }) => [id, s]));
    expect(await status()).toEqual({ [refused]: "cancelled", [withdrawn]: "cancelled", [short]: "expired", [open]: "collecting" });
    const next = newKey();
    await run(await client.buildKeyRotation(address, next.address), await funded(), owner, next);
    expect((await status())[open]).toBe("stale");
  });

  it("show the way without the veto key as such, and an owner who uses the account pushes it back", async () => {
    const { address, owner, guardians } = await account({ lossRecoveryDelay: 30n * DAY });
    await run(await client.buildRecoveryRequest(address, newKey().address), guardians[0]);
    const { id } = await newest(address);
    await run(recoveryOperations.approveRecovery(address, id), guardians[1]);
    let seen = await newest(address);
    expect(seen).toMatchObject({ status: "needs-veto-key", byGuardiansAlone: true, executableAt: seen.approvedAt! + 30n * DAY });
    // Guardians hide it: they unfreeze, and the account looks normal.
    for (const guardian of guardians.slice(0, 2)) await run(await client.buildFreeze(address, false, "guardian"), guardian);
    expect((await client.getAccount(address)).freeze).toBe("none");
    await pass(20n * DAY);
    const state = await client.getAccount(address);
    const context = await recoveryOperations.signingContext(reader, v2, state);
    await run(recoveryOperations.executeBatch(context, owner.address, [{ target: owner.address, value: 0n, data: "0x" }]), await funded(), owner);
    await pass(11n * DAY);
    seen = await newest(address);
    const { lastSignOfLife } = await client.getAccount(address);
    expect(seen).toMatchObject({ status: "needs-veto-key", executableAt: lastSignOfLife + 30n * DAY });
    expect(await refusal(reader.estimateGas({ account: owner.address, ...recoveryOperations.executeRecovery(address, id).toTransaction() }))).toBe("DelayNotElapsed");
    await pass(20n * DAY);
    expect((await newest(address)).status).toBe("ready");
  });

  it("live long enough for the way without the veto key", async () => {
    for (const lossRecoveryDelay of [0n, 180n * DAY]) {
      const { address, guardians } = await account({ lossRecoveryDelay });
      await run(await client.buildRecoveryRequest(address, newKey().address), guardians[0]);
      const { timestamp } = await reader.getBlock();
      expect((await newest(address)).expiry).toBeGreaterThan(timestamp + lossRecoveryDelay + 58n * DAY);
    }
  });

  it("refuse a key that already has a part", async () => {
    const { address, owner, veto, guardians } = await account();
    for (const key of [owner, veto, guardians[0]]) expect(await codeOf(client.buildRecoveryRequest(address, key.address))).toBe("INVALID_INPUT");
    expect(await codeOf(client.buildRecoveryRequest(address, "0x12"))).toBe("INVALID_INPUT");
  });
});

describe("policy changes", () => {
  it("can be finished by a guardian who has only the chain", async () => {
    const { address, owner, guardians, setup } = await account();
    const vetoKey = await funded();
    const change = await client.buildPolicyChange(address, { vetoKey: vetoKey.address });
    expect(change.change).toEqual({ guardians: setup.guardians, threshold: 2n, vetoKey: vetoKey.address });
    expect(change.signatures.map(({ by }) => by)).toEqual([owner.address, vetoKey.address]);
    await run(change, guardians[0], owner, vetoKey);

    const [seen] = await client.getPolicyChanges(address);
    expect(seen).toMatchObject({ status: "collecting", change: change.change, deadline: change.deadline, approvedBy: [guardians[0].address] });
    await run(recoveryOperations.approvePolicyChange(address, seen.change!, seen.deadline!, seen.ownerSignature!), guardians[1]);
    expect((await client.getAccount(address)).vetoKey).toBe(vetoKey.address);
    expect((await client.getPolicyChanges(address))[0]).toMatchObject({ status: "applied", approvedBy: guardians.slice(0, 2).map((k) => k.address) });
  });

  it("apply at once when the veto key sends them, and end the ones that were open", async () => {
    const { address, owner, veto, guardians, setup } = await account();
    const open = await client.buildPolicyChange(address, { threshold: 2n, guardians: [...setup.guardians, newKey().address, newKey().address].slice(0, 3).reverse() });
    await run(open, guardians[0], owner);
    const more = [...setup.guardians, newKey().address];
    await run(await client.buildPolicyChange(address, { guardians: more, threshold: 3n }), veto, owner);
    expect(await client.getGuardians(address)).toMatchObject({ guardians: more, threshold: 3n, version: 2n });
    expect((await client.getPolicyChanges(address)).map(({ status }) => status)).toEqual(["void"]);
  });

  it("expire, and stay unknown when their content cannot be seen", async () => {
    const guardian = await funded();
    const { address, owner } = await account({ guardians: [guardian.address, MULTICALL3, newKey().address] });
    const change = await client.buildPolicyChange(address, { guardians: [guardian.address, MULTICALL3, newKey().address] });
    const [signature] = await sign(change, owner);
    const { data } = change.toTransaction([signature]);
    // A guardian that is a contract: the transaction goes to the contract, not to the account.
    await mined(await wallet(guardian).sendTransaction({
      to: MULTICALL3, data: encodeFunctionData({ abi: multicall3Abi, functionName: "aggregate3", args: [[{ target: address, allowFailure: false, callData: data }]] }),
    }));
    expect((await client.getPolicyChanges(address))[0]).toMatchObject({ status: "unknown", change: null, ownerSignature: null, approvedBy: [MULTICALL3] });

    const late = await client.buildPolicyChange(address, { guardians: [guardian.address, newKey().address, newKey().address] });
    await run(late, guardian, owner);
    await pass(3_700n);
    expect((await client.getPolicyChanges(address))[0]).toMatchObject({ status: "expired", change: late.change });
  });

  it("need a proof from a new veto key, and are refused when the contract would refuse them", async () => {
    const { address, owner, veto, setup } = await account();
    const state = await client.getAccount(address);
    const context = await recoveryOperations.signingContext(reader, v2, state);
    const vetoKey = newKey().address;
    expect(() => recoveryOperations.changePolicy(context, state, owner.address, { guardians: setup.guardians, threshold: 2n, vetoKey })).toThrow(/prove/);
    expect(await codeOf(client.buildPolicyChange(address, { vetoKey: owner.address }))).toBe("INVALID_INPUT");
    expect(await codeOf(client.buildPolicyChange(address, { threshold: 3n }))).toBe("INVALID_INPUT");
    const change = await client.buildPolicyChange(address, { vetoKey });
    const [signature] = await sign({ ...change, signatures: change.signatures.slice(0, 1) }, owner);
    const forged = await veto.signTypedData(change.signatures[1].typedData as never);
    expect(await codeOf(client.simulate(change, veto.address, [signature, forged]))).toBe("WRONG_SIGNER");
  });
});

it("runs the recovery of the standalone example, and stops where the chain has to decide", async () => {
  const { address, guardians, veto } = await account();
  const heir = newKey();
  const mining = setInterval(() => void chain.client.mine({ blocks: 1 }), 200);
  try {
    const request = await recover(client, address, heir.address, guardians.map(wallet), wallet(veto));
    expect(request).toMatchObject({ status: "waiting", approvedBy: guardians.slice(0, 2).map((key) => key.address), byGuardiansAlone: false });
    expect(request.executableAt).toBe(request.confirmedAt! + 600n);
  } finally {
    clearInterval(mining);
  }
}, 60_000);

it("calls a state final only when the newest final block has the same", async () => {
  const { address, owner } = await account();
  await finalize();
  const before = await client.getAccount(address);
  expect((await readStateFinality(reader, before)).final).toBe(true);
  await run(await client.buildFreeze(address, true), await funded(), owner);
  const after = await client.getAccount(address);
  expect(after.freeze).toBe("owner");
  expect((await readStateFinality(reader, after)).final).toBe(false);
  await finalize();
  expect((await readStateFinality(reader, after)).final).toBe(true);
  // An account that the final block does not have yet.
  const young = await account();
  expect((await readStateFinality(reader, await client.getAccount(young.address))).final).toBe(false);
});

it("counts freeze votes by guardian, and drops them after a week", async () => {
  const { address, guardians, owner } = await account();
  expect(await client.getFreezeVotes(address)).toEqual({ freeze: [], unfreeze: [] });
  await run(await client.buildFreeze(address, true, "guardian"), guardians[1]);
  expect(await client.getFreezeVotes(address)).toEqual({ freeze: [guardians[1].address], unfreeze: [] });
  await run(await client.buildFreeze(address, true), await funded(), owner);
  await run(await client.buildFreeze(address, false, "guardian"), guardians[2]);
  expect(await client.getFreezeVotes(address)).toEqual({ freeze: [guardians[1].address], unfreeze: [guardians[2].address] });
  await pass(8n * DAY);
  expect(await client.getFreezeVotes(address)).toEqual({ freeze: [], unfreeze: [] });
});

describe("the client", () => {
  it("does not start without version 2 contracts, and rejects only with typed errors", async () => {
    const start = (deployment: unknown) => () => createRecoveryClient({ deployment: deployment as RecoveryDeployment, reader });
    // There is no version 2 on QMS Testnet.
    expect(start(testnetDeployment)).toThrow(expect.objectContaining({ code: "UNSUPPORTED_ACCOUNT_VERSION" }));
    expect(start({ ...v2, status: "not-deployed", contracts: null })).toThrow(expect.objectContaining({ code: "NOT_DEPLOYED" }));
    expect(await client.checkCompatibility()).toEqual({ status: "ok" });
    expect(await codeOf(client.getAccount("nonsense"))).toBe("INVALID_INPUT");
    expect(await codeOf(client.getAccount(newKey().address))).toBe("NOT_A_QGUARD_ACCOUNT");
    const one = await createAccount(newKey(), [newKey(), newKey(), newKey()]);
    expect(await client.identify(one)).toMatchObject({ status: "recognized", version: "1" });
    expect(await codeOf(client.getAccount(one))).toBe("UNSUPPORTED_ACCOUNT_VERSION");
    const moved = createRecoveryClient({ deployment: { ...v2, genesisHash: `0x${"22".repeat(32)}` }, reader });
    expect(await codeOf(moved.buildAccount((await people()).setup))).toBe("GENESIS_MISMATCH");
  });

  it("holds no key and offers nothing that signs or sends", () => {
    const source = Object.values(client).filter((part) => typeof part === "function").map(String).join();
    expect(source).not.toMatch(/sendTransaction|sendRawTransaction|signTypedData|signMessage|privateKey/);
    expect(Object.keys(client).filter((name) => /send|sign(?!OfLife)/i.test(name) && !name.startsWith("build"))).toEqual([]);
  });
});

describe("a move from version 1", () => {
  const native: PlanAsset = { kind: "native", token: null, symbol: "QMS", decimals: 18 };
  async function setting() {
    const owner = await funded();
    const source = await createAccount(owner, [newKey(), newKey(), newKey()]);
    await chain.client.setBalance({ address: source, value: parseEther("5") });
    const [token] = d.testTokens;
    await write(owner, token.address, testTokenAbi, "mint", [parseUnits("100", token.decimals)]);
    await write(owner, token.address, testTokenAbi, "transfer", [source, parseUnits("100", token.decimals)]);
    const { address: destination, setup } = await account();
    const erc20: PlanAsset = { kind: "erc20", token: token.address, symbol: token.symbol, decimals: token.decimals };
    const plan = (amount: bigint | "max" = "max") =>
      client.planMove({ source, destination, wanted: setup, assets: [{ asset: erc20, amount }, { asset: native, amount: "max" }] });
    return { owner, source, destination, plan };
  }

  it("goes from the plan to a report that says VERIFIED only when everything arrived", async () => {
    const { owner, plan, destination } = await setting();
    const { move } = await plan();
    let { report } = await client.reportMove(move);
    expect(report).toMatchObject({ status: "OPEN", missing: [{ asset: "QTA", amount: "100" }, { asset: "QMS", amount: "5" }] });
    const receipt = await run(await client.buildMoveBatch(move), await funded(), owner);
    const waiting = await client.resumeMove(move);
    expect(waiting.next).toBeNull();
    expect((await client.reportMove(waiting.move)).report.status).toBe("OPEN");
    expect(await codeOf(client.buildMoveBatch(waiting.move))).toBe("PLAN_REJECTED");
    await finalize();
    const done = await client.resumeMove(move);
    const result = await client.reportMove(done.move);
    report = result.report;
    expect(report).toMatchObject({
      status: "VERIFIED", missing: [], destination, batches: [{ status: "verified", txHash: receipt.transactionHash }],
      balances: [{ asset: "QTA", source: "0", destination: "100" }, { asset: "QMS", source: "0", destination: "5" }],
    });
    expect(JSON.parse(result.json)).toEqual(report);
    expect(result.markdown).toContain("**Status: VERIFIED**");
    expect(result.markdown).toContain("NFTs");
    expect(result.markdown).toContain("unaudited");
    // Balances that could not be read are unknown, never zero.
    const blind = buildMoveReport({ move: done.move, balances: null, account: null });
    expect(blind.balances).toBeNull();
    expect(moveReportToMarkdown(blind)).toContain("Could not be read.");
  });

  it("stays INCOMPLETE when a batch never ran, and names what is missing", async () => {
    const { owner, source, plan } = await setting();
    const { move } = await plan();
    // The owner sends something else first, which takes the nonce.
    const context = await operations.signingContext(reader, d, source);
    await run(operations.executeSigned(context, owner.address, { target: owner.address, value: 1n, data: "0x" }), await funded(), owner);
    await finalize();
    const { move: seen, next } = await client.resumeMove(move);
    expect(next).toBeNull();
    const { report } = await client.reportMove(seen);
    expect(report.status).toBe("INCOMPLETE");
    expect(report.missing.map(({ asset }) => asset)).toEqual(["QTA", "QMS"]);
    expect(report.balances).toEqual([{ asset: "QTA", source: "100", destination: "0" }, { asset: "QMS", source: "4.999999999999999999", destination: "0" }]);
  });

  it("does not offer a second transaction after an answer got lost", async () => {
    const { owner, plan } = await setting();
    const { move } = await plan();
    const operation = await client.buildMoveBatch(move);
    const signatures = await sign(operation, owner);
    const sender = await funded();
    const { account: from, ...transaction } = await client.simulate(operation, sender.address, signatures);
    expect(from).toBe(sender.address);
    const rpc = await startFaultyRpc();
    rpc.state.fault = (method) => (method === "eth_sendRawTransaction" ? "lose-answer" : null);
    const unreliable = createWalletClient({ account: sender, chain: qmsTestnet, transport: http(rpc.url, { retryCount: 0 }) });
    await expect(unreliable.sendTransaction({ ...transaction, account: sender, chain: qmsTestnet })).rejects.toThrow();
    rpc.stop();
    await finalize();
    const { move: seen, next } = await client.resumeMove(move);
    expect(next).toBeNull();
    expect(seen.batches[0].status).toBe("verified");
    // The signature is used up, whoever tries again.
    expect(await refusal(reader.estimateGas({ account: sender.address, ...operation.toTransaction(signatures) }))).toBe("InvalidNonce");
  });

  it("reads balances at a final block, and marks the ones it cannot read", async () => {
    const { plan } = await setting();
    const { move } = await plan();
    await finalize();
    const broken = { ...move, batches: [{ ...move.batches[0], items: move.batches[0].items.map((item) => (
      item.asset.token ? { ...item, asset: { ...item.asset, token: newKey().address } } : item)) }] };
    const { block, assets } = await readMoveBalances(reader, broken);
    expect(BigInt(block.number)).toBeLessThan(await reader.getBlockNumber({ cacheTime: 0 }));
    expect(assets.map(({ source }) => source)).toEqual([null, parseEther("5").toString()]);
    expect((await resumeAccountMove(reader, move)).batches[0].status).toBe("pending");
  });
});

describe("the deployment script of version 2", () => {
  const script = join(import.meta.dirname, "../../../scripts/deploy-v2.sh");
  it("wrote a manifest that matches the chain, and used the validator of version 1", async () => {
    expect(v2).toMatchObject({ accountVersion: "2", status: "deployed", chainId: 19480, genesisHash: d.genesisHash, testTokens: [] });
    expect(v2.contracts.ecdsaValidator).toEqual(d.contracts.ecdsaValidator);
    expect(v2.instanceId).not.toBe(d.instanceId);
    expect(await client.checkCompatibility()).toEqual({ status: "ok" });
  });

  it("does not broadcast to the testnet without an approval of this very commit", () => {
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: join(script, ".."), encoding: "utf8" }).trim();
    for (const approved of ["", "yes", `${head.slice(0, -1)}${head.endsWith("0") ? "1" : "0"}`]) {
      const { status, stderr } = spawnSync(script, ["testnet", "", "--broadcast"], {
        // The local chain in place of the testnet, so that a broken check could not reach it.
        env: { ...process.env, QMS_RPC_URL: chain.rpc, QGUARD_V2_APPROVED_COMMIT: approved }, encoding: "utf8",
      });
      expect(status).toBe(1);
      expect(stderr).toContain("Not approved");
    }
  });

  it("does not broadcast an approved commit with changes on top, or a second time", () => {
    // A small repository of its own, so that the approval can be right without touching this one.
    const folder = mkdtempSync(join(tmpdir(), "qguard-v2-"));
    for (const name of ["scripts", "contracts", "deployments"]) mkdirSync(join(folder, name));
    copyFileSync(script, join(folder, "scripts/deploy-v2.sh"));
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", ...args], { cwd: folder, encoding: "utf8" }).trim();
    const commit = () => {
      git("add", "-A");
      git("commit", "-q", "-m", "test");
      return git("rev-parse", "HEAD");
    };
    const attempt = (approved: string) => spawnSync(join(folder, "scripts/deploy-v2.sh"), ["testnet", "", "--broadcast"], {
      env: { ...process.env, QMS_RPC_URL: chain.rpc, QGUARD_V2_APPROVED_COMMIT: approved }, encoding: "utf8",
    });
    git("init", "-q");
    const first = commit();
    writeFileSync(join(folder, "contracts/changed.sol"), "");
    expect(attempt(first)).toMatchObject({ status: 1, stderr: expect.stringContaining("The tree has changes") });
    writeFileSync(join(folder, "deployments/19480-v2.json"), "{}");
    expect(attempt(commit())).toMatchObject({ status: 1, stderr: expect.stringContaining("deployed before") });
  });

  it("stops at another network and at a validator with other code", () => {
    const folder = mkdtempSync(join(tmpdir(), "qguard-v2-"));
    const attempt = (change: (manifest: typeof d) => unknown) => {
      const file = join(folder, "v1.json");
      writeFileSync(file, JSON.stringify(change(structuredClone(d))));
      return spawnSync(script, ["local"], {
        env: { ...process.env, QGUARD_LOCAL_RPC: chain.rpc, QGUARD_LOCAL_MANIFEST: file, QGUARD_LOCAL_MANIFEST_V2: join(folder, "v2.json") }, encoding: "utf8",
      });
    };
    expect(attempt((m) => ({ ...m, genesisHash: `0x${"33".repeat(32)}` as Hex })).stderr).toContain("not the network");
    const wrong = attempt((m) => {
      m.contracts.ecdsaValidator.codeHash = `0x${"44".repeat(32)}`;
      return m;
    });
    expect(wrong.status).not.toBe(0);
    expect(wrong.stderr + wrong.stdout).toContain("WrongValidator");
    expect(() => readFileSync(join(folder, "v2.json"))).toThrow();
  });
});
