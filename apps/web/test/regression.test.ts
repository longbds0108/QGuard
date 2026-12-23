import { concatHex, encodeFunctionData, keccak256, parseEther, parseUnits, type Address, type Hex } from "viem";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { accountAbi, testTokenAbi } from "../lib/qguard/abi";
import { cloneCode, isQGuardAccount, readAccount } from "../lib/qguard/account";
import { createReader } from "../lib/qguard/chain";
import { explain } from "../lib/qguard/errors";
import { readHistory } from "../lib/qguard/events";
import { qmsscan } from "../lib/qguard/explorer";
import { observeTx, readHeads } from "../lib/qguard/finality";
import { buildPlan, nextStep, prepareStep, reconcileStep, verifyStep, type PlanAsset } from "../lib/qguard/migration";
import { buildReport, reportToMarkdown } from "../lib/qguard/report";
import { scanAccount } from "../lib/qguard/scanner";
import { load, update } from "../lib/qguard/storage";
import * as typed from "../lib/qguard/typed-data";
import {
  authOf, chain, close, context, createAccount, d, deploy, finalize, funded, mined, native, newKey, noExplorer, open, reader, refresh, replace,
  sendNext, startFaultyRpc, walletOf, write,
} from "./kit";

/** Every test here failed before the fix it names. See docs/review.md. */
beforeAll(() => open(8562));
afterAll(close);
afterEach(() => vi.unstubAllGlobals());

const guardians = () => [newKey(), newKey(), newKey()];
async function nativePlan(amount: bigint | "max" = parseEther("1")) {
  const source = await funded("10");
  const account = await createAccount(newKey(), guardians());
  const { plan } = await buildPlan({ reader, deployment: d, source: source.address, destination: account, assets: [{ asset: native, amount }] });
  return { source, account, plan, step: plan.steps[0] };
}

describe("a wallet that picks its own nonce", () => {
  it("does not call a transfer replaced when another transaction used the suggested nonce", async () => {
    const { source, account, plan, step } = await nativePlan();
    const nonce = await reader.getTransactionCount({ address: source.address });
    // The wallet signed the transfer with the next nonce, and the node has not seen it yet.
    const wallet = walletOf(source);
    const request = await wallet.prepareTransactionRequest({ to: account, value: parseEther("1"), nonce: nonce + 1, gas: 60_000n });
    const raw = await wallet.signTransaction(request);
    await mined(await wallet.sendTransaction({ to: source.address, value: 0n, nonce }));

    const submitted = { ...step, status: "submitted" as const, nonce, txHash: keccak256(raw) };
    const early = await reconcileStep(reader, plan, submitted);
    expect(early.step.status).toBe("unknown");
    expect(nextStep(replace(plan, early.step))).toBeNull();

    await mined(await reader.sendRawTransaction({ serializedTransaction: raw }));
    const late = await reconcileStep(reader, plan, early.step);
    expect(late.step).toMatchObject({ status: "mined", txHash: keccak256(raw), nonce: nonce + 1 });
  });

  it("finds the transfer under another nonce when the hash was never saved", async () => {
    const { source, account, plan, step } = await nativePlan();
    const nonce = await reader.getTransactionCount({ address: source.address });
    const wallet = walletOf(source);
    await mined(await wallet.sendTransaction({ to: source.address, value: 0n, nonce }));
    const hash = await wallet.sendTransaction({ to: account, value: parseEther("1"), nonce: nonce + 1 });
    await mined(hash);
    const { step: found } = await reconcileStep(reader, plan, { ...step, status: "signing", nonce });
    expect(found).toMatchObject({ status: "mined", txHash: hash, nonce: nonce + 1 });
  });

  it("refuses to send again when the first attempt landed after all", async () => {
    const { source, account, plan, step } = await nativePlan();
    const nonce = await reader.getTransactionCount({ address: source.address });
    const hash = await walletOf(source).sendTransaction({ to: account, value: parseEther("1"), nonce });
    await mined(hash);
    // The person said nothing was pending, so the step is open again but remembers its nonce.
    const reopened = replace(plan, { ...step, status: "pending", nonce });
    expect(await prepareStep(reader, d, reopened, reopened.steps[0])).toMatchObject({ ok: false, landed: hash });
  });
});

describe("transaction state", () => {
  it("does not call a hash pending when no node knows it", async () => {
    expect((await observeTx(reader, `0x${"cd".repeat(32)}`)).state).toBe("NOT_FOUND");
  });

  it("waits for a revert to be final before offering the transfer again", async () => {
    const source = await funded("10");
    const account = await createAccount(newKey(), guardians());
    const token = await deploy("PausableToken");
    await write(source, token.address, token.abi, "mint", [source.address, 9n]);
    const asset: PlanAsset = { kind: "erc20", token: token.address, symbol: "PAUSE", decimals: 18 };
    const { plan } = await buildPlan({ reader, deployment: d, source: source.address, destination: account, assets: [{ asset, amount: 9n }] });
    await write(source, token.address, token.abi, "setPaused", [true]);
    const nonce = await reader.getTransactionCount({ address: source.address });
    const txHash = await walletOf(source).sendTransaction({
      to: token.address, data: encodeFunctionData({ abi: testTokenAbi, functionName: "transfer", args: [account, 9n] }), gas: 100_000n,
    });
    await reader.waitForTransactionReceipt({ hash: txHash, pollingInterval: 50 });
    let step = { ...plan.steps[0], status: "submitted" as const, nonce, txHash } as typeof plan.steps[0];
    ({ step } = await reconcileStep(reader, plan, step));
    // The block could still be replaced, and the same transaction could then succeed.
    expect(nextStep(replace(plan, step))).toBeNull();
    await finalize();
    ({ step } = await reconcileStep(reader, plan, step));
    expect(step.status).toBe("failed");
    expect(nextStep(replace(plan, step))?.id).toBe(step.id);
  });

  it("keeps a verified transfer verified while the RPC is down", async () => {
    const { source, plan } = await nativePlan();
    const sent = await sendNext(plan, source);
    await mined(sent.steps[0].txHash!);
    await finalize();
    const { plan: done } = await refresh(sent);
    expect(done.steps[0].status).toBe("verified");
    const rpc = await startFaultyRpc();
    rpc.state.fault = () => "502";
    const down = createReader(rpc.url, { retryCount: 0 });
    const { step, observation } = await reconcileStep(down, done, done.steps[0]);
    expect(step.status).toBe("verified");
    // The report still says that this check has no data.
    expect((await verifyStep(down, done, step, observation)).verdict).toBe("unknown");
    rpc.stop();
  });

  it("verifies a token transfer when the account sent some of that token in the same block", async () => {
    const source = await funded("10");
    const owner = newKey();
    const relayer = await funded();
    const account = await createAccount(owner, guardians());
    const [a] = d.testTokens;
    await write(source, a.address, testTokenAbi, "mint", [parseUnits("9", 18)]);
    await write(source, a.address, testTokenAbi, "transfer", [account, parseUnits("2", 18)]);
    const asset: PlanAsset = { kind: "erc20", token: a.address, symbol: a.symbol, decimals: a.decimals };
    const { plan } = await buildPlan({ reader, deployment: d, source: source.address, destination: account, assets: [{ asset, amount: "max" }] });
    const c = await context(account);
    const call = { target: a.address, value: 0n, data: encodeFunctionData({ abi: testTokenAbi, functionName: "transfer", args: [relayer.address, parseUnits("1", 18)] }) };
    const signature = await owner.signTypedData(typed.signedCall(c, call));
    await chain.client.setAutomine(false);
    try {
      const sent = await sendNext(plan, source);
      await walletOf(relayer).writeContract({ address: account, abi: accountAbi, functionName: "executeSigned", args: [{ ...call, ...authOf(c) }, signature], gas: 300_000n });
      await chain.client.mine({ blocks: 1 });
      await finalize();
      const { verifications } = await refresh(sent);
      expect(verifications[0]).toMatchObject({ verdict: "verified" });
    } finally {
      await chain.client.setAutomine(true);
    }
  });
});

describe("destination", () => {
  it("refuses a clone that was never initialized, because nobody can ever spend from it", async () => {
    const maker = await funded();
    const code = cloneCode(d.contracts.implementation.address);
    const hash = await walletOf(maker).sendTransaction({ data: concatHex(["0x3d602d80600a3d3981f3", code]) });
    const clone = (await mined(hash)).contractAddress as Address;
    expect(await reader.getCode({ address: clone })).toBe(code);
    expect(await isQGuardAccount(reader, d, clone)).toBe(false);
    expect(await readAccount(reader, d, clone)).toBeNull();
    await expect(buildPlan({ reader, deployment: d, source: maker.address, destination: clone, assets: [{ asset: native, amount: 1n }] })).rejects.toThrow(/not a deployed QGuard account/);
    expect((await scanAccount({ reader, deployment: d, address: clone, explorer: noExplorer })).accountType).toBe("contract");
  });

  it("warns when the destination is frozen or still uses the source's key", async () => {
    const source = await funded();
    const account = await createAccount(source, guardians());
    const c = await context(account);
    await write(source, account, accountAbi, "setFrozen", [true, authOf(c), await source.signTypedData(typed.setFrozen(c, true))]);
    const { warnings } = await buildPlan({ reader, deployment: d, source: source.address, destination: account, assets: [{ asset: native, amount: 1n }] });
    expect(warnings.join(" ")).toMatch(/frozen/);
    expect(warnings.join(" ")).toMatch(/same key/);
  });
});

describe("scanner coverage", () => {
  const answer = (body: unknown, status = 200) => vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body), { status }));

  it("treats an error from QMSScan as an error, not as an empty list", async () => {
    // The real answer to a bad query: HTTP 200 with a null result.
    answer({ message: "Something went wrong", result: null, status: "0" });
    await expect(qmsscan.approvalsOf(newKey().address)).rejects.toThrow(/QMSScan/);
    await expect(qmsscan.logsOf(newKey().address)).rejects.toThrow(/QMSScan/);
    answer({ message: "No logs found", result: [], status: "0" });
    expect(await qmsscan.approvalsOf(newKey().address)).toEqual({ pairs: [], truncated: false });
  });

  it("finds an approval that QMSScan has not indexed yet", async () => {
    const owner = await funded();
    const spender = newKey().address;
    await write(owner, d.testTokens[0].address, testTokenAbi, "approve", [spender, 5n]);
    const scan = await scanAccount({ reader, deployment: d, address: owner.address, explorer: noExplorer });
    expect(scan.approvals).toMatchObject([{ spender, amount: 5n }]);
  });

  it("does not claim complete coverage while QMSScan is behind", async () => {
    await chain.client.mine({ blocks: 200 });
    const behind = { ...noExplorer, indexedTo: async () => 1n };
    const { coverage } = await scanAccount({ reader, deployment: d, address: newKey().address, explorer: behind });
    expect(coverage.find(({ item }) => item === "Token approvals")).toMatchObject({ status: "partial", detail: expect.stringContaining("not indexed") });
    const history = await readHistory(reader, behind, await createAccount(newKey(), guardians()));
    expect(history.problem).toMatch(/behind/);
  });

  it("does not claim complete coverage when an allowance could not be read", async () => {
    const pair = { token: d.contracts.ecdsaValidator.address, spender: newKey().address };
    const scan = await scanAccount({ reader, deployment: d, address: newKey().address, explorer: { ...noExplorer, approvalsOf: async () => ({ pairs: [pair], truncated: false }) } });
    expect(scan.coverage.find(({ item }) => item === "Token approvals")?.status).toBe("partial");
    expect(scan.findings.map(({ title }) => title).join()).not.toMatch(/still let/);
  });

  it("reports the genesis it saw and drops the old deployment after a testnet reset", async () => {
    const old = { ...d, genesisHash: `0x${"77".repeat(32)}` as Hex };
    const scan = await scanAccount({ reader, deployment: old, address: newKey().address, explorer: noExplorer });
    expect(scan.genesisHash).toBe(d.genesisHash);
    expect(scan.tokens).toEqual([]);
  });
});

describe("browser storage", () => {
  const plan = { id: "0x1", steps: [] } as never;
  const stub = (values: Map<string, string>, full = false) => vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw new DOMException("full", "QuotaExceededError");
      values.set(key, value);
    },
  });

  it("keeps every change for this visit when storage is full", () => {
    stub(new Map([["qguard:v1:full", JSON.stringify({ accounts: ["0xa"] })]]), true);
    update("full", (saved) => ({ ...saved, plans: [plan] }));
    update("full", (saved) => ({ ...saved, selected: "0xb" }));
    expect(load("full")).toMatchObject({ accounts: ["0xa"], plans: [plan], selected: "0xb" });
  });

  it("replaces damaged fields instead of crashing the app", () => {
    stub(new Map([["qguard:v1:bad", JSON.stringify({ plans: null, sent: "x", accounts: ["0xa"] })]]));
    expect(load("bad")).toMatchObject({ plans: [], sent: [], accounts: ["0xa"] });
  });
});

describe("text", () => {
  it("does not let a token name add links or code to a report", async () => {
    const { plan } = await nativePlan();
    const symbol = "[x](https://e.vil)`<b>";
    const named = { ...plan, steps: [{ ...plan.steps[0], asset: { ...plan.steps[0].asset, symbol } }] };
    const text = reportToMarkdown(buildReport({ plan: named, observations: {}, verifications: [], account: null, approvals: null, coverage: [], rpcUrl: "" }));
    expect(text).not.toContain("[x](");
    expect(text).not.toContain("<b>");
  });

  it("explains a repeated guardian vote without calling it an approval", async () => {
    const guards = [await funded(), newKey(), newKey()];
    const account = await createAccount(newKey(), guards);
    await write(guards[0], account, accountAbi, "voteFreeze", [true]);
    const again = await reader.simulateContract({ address: account, abi: accountAbi, functionName: "voteFreeze", args: [true], account: guards[0].address }).catch(explain);
    expect(again).toMatchObject({ kind: "contract", message: expect.stringContaining("already voted") });
  });
});

describe("RPC behaviour", () => {
  it("QMS-03: retries a rate-limited read with growing pauses, then says so", async () => {
    const rpc = await startFaultyRpc();
    let left = 2;
    rpc.state.fault = () => (left-- > 0 ? "429" : null);
    const started = Date.now();
    expect(await createReader(rpc.url).getChainId()).toBe(19480);
    expect(rpc.state.calls).toHaveLength(3);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_100);
    rpc.state.fault = () => "429";
    expect(await createReader(rpc.url, { retryCount: 0 }).getChainId().catch(explain)).toMatchObject({ kind: "rate-limit" });
    rpc.stop();
  });

  it("a hanging RPC ends as unknown within the time limit", async () => {
    const rpc = await startFaultyRpc();
    rpc.state.fault = () => "hang";
    const started = Date.now();
    const seen = await observeTx(createReader(rpc.url, { retryCount: 1, timeout: 200 }), `0x${"ab".repeat(32)}`);
    expect(seen.state).toBe("UNKNOWN");
    expect(Date.now() - started).toBeLessThan(3_000);
    rpc.stop();
  });

  it("QMS-07: finality comes from the finalized tag, never from safe", async () => {
    const rpc = await startFaultyRpc();
    const tags: unknown[] = [];
    rpc.state.fault = (method, params) => {
      if (method === "eth_getBlockByNumber") tags.push(params[0]);
      return null;
    };
    await readHeads(createReader(rpc.url));
    expect(tags.sort()).toEqual(["finalized", "latest"]);
    rpc.stop();
  });
});
