import { createWalletClient, http, parseEther, type Hex } from "viem";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  askedStep, checkNetwork, createQGuardActions, createQGuardClient, createReader, observeTx, QGuardError, qmsTestnet, readHeads,
  rpcPoolOf, sentStep, testTokenAbi, type MigrationPlan, type PlanAsset, type Reader, type RpcEndpoint,
} from "qguard-sdk";
import {
  chain, close, createAccount, d, finalize, funded, mined, native, newKey, noExplorer, open, reader as direct, startFaultyRpc, write, type Fault,
} from "../../../apps/web/test/kit";

/** One real chain behind three endpoints that fail on request. */
type Rpc = Awaited<ReturnType<typeof startFaultyRpc>>;
let main: Rpc;
let backup: Rpc;
let limited: Rpc;
beforeAll(async () => {
  await open(8573);
  await chain.client.mine({ blocks: 20 });
  [main, backup, limited] = await Promise.all([startFaultyRpc(), startFaultyRpc(), startFaultyRpc()]);
});
afterAll(() => {
  for (const rpc of [main, backup, limited]) rpc?.stop();
  close();
});
beforeEach(() => {
  for (const rpc of [main, backup, limited]) rpc.state.calls.length = 0;
});
afterEach(() => {
  for (const rpc of [main, backup, limited]) rpc.state.fault = () => null;
});

const FAST = { retryDelay: 20, timeout: 400, cooldown: 300, maxCooldown: 600 };
const connect = (endpoints: RpcEndpoint[] = [{ url: main.url }, { url: backup.url }]) =>
  createReader(endpoints, { ...FAST, genesisHash: d.genesisHash });
const always = (fault: Fault) => () => fault;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const health = (reader: Reader) => rpcPoolOf(reader)!.health();
const codeOf = (promise: Promise<unknown>) => promise.then(() => "no error", (error) => (error instanceof QGuardError ? error.code : `untyped: ${error}`));
const raw = (method: string, params: unknown[]) =>
  fetch(chain.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })
    .then((answer) => answer.json() as Promise<{ result: Record<string, unknown> }>).then(({ result }) => result);
const hex = (n: bigint): Hex => `0x${n.toString(16)}`;
/** Changes what an endpoint says about blocks. */
const lying = (change: (block: Record<string, unknown>, tag: string) => Record<string, unknown> | null) => {
  const blocks = new Map<string, Record<string, unknown>>();
  return {
    learn: async (...tags: string[]) => {
      for (const tag of tags) blocks.set(tag, await raw("eth_getBlockByNumber", [tag, false]));
    },
    fault: (method: string, params: unknown[]): Fault | null => {
      const block = method === "eth_getBlockByNumber" ? blocks.get(params[0] as string) : undefined;
      const said = block && change(block, params[0] as string);
      return said ? { result: said } : null;
    },
  };
};

describe("an endpoint fails", () => {
  it("main offline: a backup answers, and the main one is used again once it is back", async () => {
    const reader = connect();
    main.state.fault = always("drop");
    const who = await funded("3");
    expect(await reader.getBalance({ address: who.address })).toBe(parseEther("3"));
    expect(health(reader).active).toBe(backup.url);
    main.state.fault = () => null;
    await sleep(700);
    await reader.getBalance({ address: who.address });
    expect(health(reader).active).toBe(main.url);
    expect(health(reader).endpoints[0].problem).toBeNull();
  });

  it("backup offline: nothing changes, and nobody waits for it", async () => {
    backup.state.fault = always("hang");
    const reader = connect();
    const started = Date.now();
    await readHeads(reader);
    expect(Date.now() - started).toBeLessThan(300);
    expect(await checkNetwork(reader, d)).toEqual({ status: "ok" });
    expect((await rpcPoolOf(reader)!.check()).agreement).toBe("single-source");
  });

  it("every endpoint offline: the read fails, and works again after the network returns", async () => {
    const reader = connect();
    main.state.fault = backup.state.fault = always("drop");
    await expect(reader.getBlockNumber({ cacheTime: 0 })).rejects.toThrow();
    expect((await checkNetwork(reader, d)).status).toBe("unreachable");
    main.state.fault = backup.state.fault = () => null;
    expect(await reader.getBlockNumber({ cacheTime: 0 })).toBeGreaterThan(20n);
  });

  it("HTTP 429: the endpoint is left alone for as long as it asked", async () => {
    main.state.fault = always({ retryAfter: 1 });
    const reader = connect();
    for (let i = 0; i < 5; i++) await reader.getBlockNumber({ cacheTime: 0 });
    // Reads of an earlier test may still be giving up, so only this test's method counts.
    expect(main.state.calls.filter((method) => method === "eth_blockNumber").length).toBe(1);
    expect(health(reader).endpoints[0].problem).toBe("rate-limited");
    // Longer than its own pause would be, but shorter than the endpoint asked for.
    await sleep(500);
    await reader.getBlockNumber({ cacheTime: 0 });
    expect(main.state.calls.filter((method) => method === "eth_blockNumber").length).toBe(1);
    main.state.fault = () => null;
    await sleep(600);
    await reader.getBlockNumber({ cacheTime: 0 });
    expect(health(reader).active).toBe(main.url);
  });

  it("timeout: paid once, not by every read", async () => {
    main.state.fault = always("hang");
    const reader = createReader([{ url: main.url }, { url: backup.url }], { ...FAST, cooldown: 5_000, genesisHash: d.genesisHash });
    await reader.getBlockNumber({ cacheTime: 0 });
    const started = Date.now();
    for (let i = 0; i < 5; i++) await reader.getBlockNumber({ cacheTime: 0 });
    expect(Date.now() - started).toBeLessThan(FAST.timeout);
    expect(main.state.calls.filter((method) => method === "eth_blockNumber").length).toBe(1);
  });

  it("circuit breaker: an endpoint that keeps failing is asked less and less, by one request at a time", async () => {
    main.state.fault = always("502");
    const reader = createReader([{ url: main.url }, { url: backup.url }], { ...FAST, cooldown: 500, maxCooldown: 60_000, genesisHash: d.genesisHash });
    const read = () => reader.getBlockNumber({ cacheTime: 0 });
    const until = Date.now() + 2_200;
    while (Date.now() < until) await read().then(() => sleep(100));
    expect(health(reader).endpoints[0].retryAt).not.toBeNull();
    main.state.calls.length = 0;
    await sleep(500);
    const address = () => newKey().address;
    await Promise.all(Array.from({ length: 10 }, () => reader.getBalance({ address: address() })));
    expect(main.state.calls.length).toBe(1);
  });

  it("an answer that is an error is not a failed endpoint", async () => {
    const reader = connect();
    await expect(reader.call({ to: d.contracts.factory.address, data: "0xdeadbeef" })).rejects.toThrow(/revert/i);
    expect(backup.state.calls).toEqual([]);
    expect(health(reader).endpoints[0].problem).toBeNull();
  });

  it("a node that is one moment behind its own head is asked again, not declared dead", async () => {
    const reader = connect([{ url: main.url }]);
    let failed = 0;
    // Seen from anvil in a browser test, when a read met a new block.
    main.state.fault = (method) => (method === "eth_getCode" && failed++ < 1
      ? { error: { code: -32602, message: "BlockOutOfRangeError: block height is 29 but requested was 30" } } : null);
    expect(await checkNetwork(reader, d)).toEqual({ status: "ok" });
    expect(failed).toBeGreaterThan(1);
  });

  it("the same read asked at the same moment is sent once", async () => {
    const reader = connect([{ url: main.url }]);
    const { address } = newKey();
    await Promise.all(Array.from({ length: 10 }, () => reader.getBalance({ address })));
    expect(main.state.calls).toEqual(["eth_getBalance"]);
  });
});

describe("endpoints disagree", () => {
  it("another hash for a final block: the backup is refused, and sending stops", async () => {
    const reader = connect();
    const { finalized } = await readHeads(reader);
    const lie = lying((block) => ({ ...block, hash: `0x${"ee".repeat(32)}` }));
    await lie.learn("finalized", hex(finalized.number));
    backup.state.fault = lie.fault;

    expect(await checkNetwork(reader, d)).toEqual({ status: "rpc-conflict" });
    const client = createQGuardClient({ reader, deployment: d, explorer: noExplorer });
    expect((await client.network.getHealth())?.agreement).toBe("conflict");
    expect(await codeOf(createQGuardActions(client).freezeAccount(newKey().address))).toBe("RPC_CONFLICT");

    main.state.fault = always("drop");
    await expect(reader.getBalance({ address: newKey().address })).rejects.toThrow();
    expect(health(reader).endpoints[1].problem).toBe("conflict");
    expect(backup.state.calls).not.toContain("eth_getBalance");
  });

  it("the only endpoint changes a block it called final: refused", async () => {
    const reader = connect([{ url: main.url }]);
    const { finalized } = await readHeads(reader);
    const other = { ...(await raw("eth_getBlockByNumber", [hex(finalized.number), false])), hash: `0x${"ee".repeat(32)}` };
    main.state.fault = (method, [tag]) => (method === "eth_getBlockByNumber" && tag === "finalized" ? { result: other } : null);
    await expect(readHeads(reader)).rejects.toThrow(/another block at a height that is final/);
    expect(health(reader).endpoints[0].problem).toBe("conflict");
  });

  it("a stale finalized head is not used, and finality never goes back", async () => {
    const reader = connect();
    const before = (await readHeads(reader)).finalized;
    await chain.client.mine({ blocks: 12 });
    const now = (await readHeads(reader)).finalized;
    expect(now.number).toBeGreaterThan(before.number + 6n);

    const old = await raw("eth_getBlockByNumber", [hex(before.number), false]);
    main.state.fault = (method, [tag]) => (method === "eth_getBlockByNumber" && tag === "finalized" ? { result: old } : null);
    expect((await readHeads(reader)).finalized.number).toBe(now.number);
    expect(health(reader).endpoints[0].problem).toBe("stale");

    // One block late is normal behind a load balancer. The higher block stays final.
    const late = await raw("eth_getBlockByNumber", [hex(now.number - 1n), false]);
    const again = connect();
    main.state.fault = () => null;
    await readHeads(again);
    main.state.fault = (method, [tag]) => (method === "eth_getBlockByNumber" && tag === "finalized" ? { result: late } : null);
    expect((await readHeads(again)).finalized.number).toBe(now.number);
    expect(health(again).endpoints[0].problem).toBeNull();
  });

  it("a slow answer from before the finding does not bring a stale endpoint back", async () => {
    const reader = connect();
    await readHeads(reader);
    const old = await raw("eth_getBlockByNumber", [hex(3n), false]);
    main.state.fault = (method, [tag]) =>
      method === "eth_getBalance" ? { delay: 100 } : method === "eth_getBlockByNumber" && tag === "finalized" ? { result: old } : null;
    const slow = reader.getBalance({ address: newKey().address });
    await readHeads(reader);
    await slow;
    expect(health(reader).endpoints[0]).toMatchObject({ problem: "stale", retryAt: expect.any(Number) });
  });

  it("finality that stands still at the main endpoint only is noticed", async () => {
    const reader = connect();
    const old = await raw("eth_getBlockByNumber", [hex(3n), false]);
    main.state.fault = (method, [tag]) => (method === "eth_getBlockByNumber" && tag === "finalized" ? { result: old } : null);
    expect((await readHeads(reader)).finalized.number).toBe(3n);
    expect(await checkNetwork(reader, d)).toEqual({ status: "read-only" });
    expect((await readHeads(reader)).finalized.number).toBeGreaterThan(20n);
  });

  it("an endpoint that stopped following the chain is noticed by its age", async () => {
    const stopped = await raw("eth_getBlockByNumber", [hex(3n), false]);
    main.state.fault = (method, [tag]) =>
      method === "eth_getBlockByNumber" && tag === "latest" ? { result: { ...stopped, timestamp: hex(BigInt(Math.floor(Date.now() / 1_000) - 600)) } } : null;
    const reader = connect();
    const { latest } = await readHeads(reader);
    expect(latest.number).toBeGreaterThan(20n);
    expect(health(reader).endpoints[0].problem).toBe("stale");
  });

  it("a backup that lags is refused", async () => {
    const reader = connect();
    await readHeads(reader);
    const old = await raw("eth_getBlockByNumber", [hex(3n), false]);
    backup.state.fault = (method, [tag]) => (method === "eth_getBlockByNumber" && tag === "latest" ? { result: old } : null);
    main.state.fault = always("drop");
    await expect(reader.getBalance({ address: newKey().address })).rejects.toThrow();
    expect(health(reader).endpoints[1].problem).toBe("stale");
  });

  it("wrong genesis: a backup is refused, and on the main endpoint it is shown instead of hidden", async () => {
    const lie = lying((block) => ({ ...block, hash: `0x${"11".repeat(32)}` }));
    await lie.learn("0x0");
    backup.state.fault = lie.fault;
    main.state.fault = always("drop");
    const reader = connect();
    await expect(reader.getBalance({ address: newKey().address })).rejects.toThrow();
    expect(health(reader).endpoints[1].problem).toBe("wrong-network");

    backup.state.fault = () => null;
    main.state.fault = lie.fault;
    expect((await checkNetwork(connect(), d)).status).toBe("genesis-mismatch");
  });

  it("a limited endpoint is asked neither for finality nor for gas", async () => {
    const reader = connect([{ url: main.url }, { url: limited.url, limited: true }]);
    main.state.fault = always("drop");
    const who = await funded("2");
    expect(await reader.getBalance({ address: who.address })).toBe(parseEther("2"));
    await expect(readHeads(reader)).rejects.toThrow();
    await expect(reader.estimateGas({ account: who.address, to: newKey().address, value: 1n })).rejects.toThrow();
    expect(limited.state.calls).not.toContain("eth_estimateGas");
    expect((await observeTx(reader, `0x${"ab".repeat(32)}`)).state).toBe("NOT_FOUND");
  });
});

describe("transactions", () => {
  const client = (reader = connect()) => createQGuardClient({ reader, deployment: d, explorer: noExplorer });
  const walletOn = (key: ReturnType<typeof newKey>, url: string) => createWalletClient({ account: key, chain: qmsTestnet, transport: http(url, { retryCount: 0 }) });
  async function planned(qguard: ReturnType<typeof client>) {
    const [source, account] = [await funded("10"), await createAccount(newKey(), [newKey(), newKey(), newKey()])];
    const [token] = d.testTokens;
    await write(source, token.address, testTokenAbi, "mint", [100n]);
    await finalize();
    const erc20: PlanAsset = { kind: "erc20", token: token.address, symbol: token.symbol, decimals: token.decimals };
    const { plan } = await qguard.migration.createMigrationPlan({
      source: source.address, destination: account, assets: [{ asset: erc20, amount: "max" }, { asset: native, amount: parseEther("1") }],
    });
    return { source, plan, sent: () => direct.getTransactionCount({ address: source.address }) };
  }
  const put = (plan: MigrationPlan, step: MigrationPlan["steps"][number]) => ({ ...plan, steps: plan.steps.map((old) => (old.id === step.id ? step : old)) });

  it("the read connection passes on nothing that sends or signs", async () => {
    const reader = connect();
    for (const method of ["eth_sendRawTransaction", "eth_sendTransaction", "eth_signTypedData_v4", "personal_sign"]) {
      await expect(reader.request({ method, params: ["0x"] } as never)).rejects.toThrow(/only reads/);
    }
    expect([...main.state.calls, ...backup.state.calls]).toEqual([]);
  });

  it("a waiting transaction is looked up on the main endpoint only", async () => {
    const reader = connect();
    main.state.fault = always("drop");
    await expect(reader.getTransactionCount({ address: newKey().address, blockTag: "pending" })).rejects.toThrow();
    expect(backup.state.calls).toEqual([]);
  });

  it("submitted, but the answer got lost: found on chain and not sent again", async () => {
    const qguard = client();
    const { source, plan, sent } = await planned(qguard);
    const before = await sent();
    const { step, transaction } = await createQGuardActions(qguard).prepareTransfer(plan);
    main.state.fault = (method) => (method === "eth_sendRawTransaction" ? "lose-answer" : null);
    await expect(walletOn(source, main.url).sendTransaction({ ...transaction, account: source })).rejects.toThrow();
    main.state.fault = () => null;
    await finalize();
    const { plan: now, next } = await qguard.migration.resumeMigration(put(plan, askedStep(step, transaction.nonce)));
    expect(now.steps[0].status).toBe("verified");
    expect(next?.id).toBe("native");
    expect((await sent()) - before).toBe(1);
  });

  it("replaced in the wallet: reported as replaced, not as done", async () => {
    const qguard = client();
    const { source, plan } = await planned(qguard);
    const { step, transaction } = await createQGuardActions(qguard).prepareTransfer(plan);
    await chain.client.setAutomine(false);
    let hash: Hex;
    try {
      const wallet = walletOn(source, chain.rpc);
      hash = await wallet.sendTransaction({ ...transaction, account: source });
      expect((await qguard.finality.getTransactionStatus(hash)).state).toBe("PENDING");
      // Seen while waiting, the way the app polls.
      const waiting = await qguard.migration.resumeMigration(put(plan, sentStep(step, transaction.nonce, hash)));
      const other = await wallet.sendTransaction({
        to: source.address, value: 0n, nonce: transaction.nonce, gas: 21_000n,
        maxFeePerGas: transaction.maxFeePerGas * 3n, maxPriorityFeePerGas: transaction.maxPriorityFeePerGas * 3n,
      });
      await chain.client.mine({ blocks: 4 });
      await mined(other);
      const { plan: now } = await qguard.migration.resumeMigration(waiting.plan);
      expect(now.steps[0].status).toBe("replaced");
    } finally {
      await chain.client.setAutomine(true);
    }
  });

  it("the main endpoint fails halfway: reading goes on, sending waits, and the plan finishes afterwards", async () => {
    const qguard = client();
    const actions = createQGuardActions(qguard);
    const { source, plan, sent } = await planned(qguard);
    const before = await sent();
    const first = await actions.prepareTransfer(plan);
    const hash = await walletOn(source, chain.rpc).sendTransaction({ ...first.transaction, account: source });
    await finalize();

    main.state.fault = always("hang");
    const halfway = await qguard.migration.resumeMigration(put(plan, sentStep(first.step, first.transaction.nonce, hash)));
    expect(halfway.plan.steps.map(({ status }) => status)).toEqual(["verified", "pending"]);
    expect(await codeOf(actions.prepareTransfer(halfway.plan))).toBe("RPC_READ_ONLY");
    const { report } = await qguard.migration.exportMigrationReport(halfway);
    expect(report.dataSource).toBe(backup.url);

    main.state.fault = () => null;
    await sleep(700);
    const second = await actions.prepareTransfer(halfway.plan);
    const last = await walletOn(source, chain.rpc).sendTransaction({ ...second.transaction, account: source });
    await finalize();
    const done = await qguard.migration.verifyMigration(put(halfway.plan, sentStep(second.step, second.transaction.nonce, last)));
    expect(done.verified).toBe(true);
    expect((await sent()) - before).toBe(2);
  });
});
