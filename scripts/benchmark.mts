/**
 * Measures QMS Testnet as the app sees it. Read-only: no key, no transaction.
 *
 *   npx tsx scripts/benchmark.mts [seconds]     default 60
 *
 * Writes evidence/benchmark/<start time>.json, one file per run, so runs at different
 * times of day can be compared. Failed requests are counted, never dropped.
 *
 * The last part breaks the connection on purpose, with a small proxy on this
 * computer. The network itself is never disturbed.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { arch, cpus, platform, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { createPublicClient, http, type Hex } from "viem";
import {
  checkNetwork, createQGuardClient, createQmsscan, createReader, isLive, observeTx, QMS_ENDPOINTS, qmsTestnet, readAccount, readHeads, readHistory, reconcileStep,
  rpcPoolOf, scanAccount, verifyStep, type Deployment, type MigrationPlan, type Reader,
} from "../packages/sdk/src/index";

const root = resolve(import.meta.dirname, "..");
const seconds = Number(process.argv[2] ?? 60);
const rpc = process.env.QMS_RPC_URL ?? "https://rpc.testnet.qms.finance";
const reader = createReader(rpc);
// Without retries, so a slow or refused answer is seen as what it is.
const raw = createPublicClient({ chain: qmsTestnet, transport: http(rpc, { retryCount: 0, timeout: 12_000 }), cacheTime: 0 }) as Reader;
const d = JSON.parse(readFileSync(join(root, "deployments/19480.json"), "utf8")) as Deployment;
if (!isLive(d)) throw new Error("QGuard is not deployed");
const check = await checkNetwork(reader, d);
if (check.status !== "ok") throw new Error(`Network check: ${check.status}`);
const { plan } = JSON.parse(readFileSync(join(root, "evidence/migration-case-01.json"), "utf8")) as { plan: MigrationPlan };
const account = plan.destination;
const qmsscan = createQmsscan();
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const summary = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (share: number) => sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)];
  return sorted.length ? { min: sorted[0], median: at(0.5), p95: at(0.95), max: sorted.at(-1)! } : null;
};
async function time(label: string, runs: number, pause: number, run: () => Promise<unknown>) {
  const took: number[] = [];
  const errors: string[] = [];
  let timedOut = 0;
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    try {
      await run();
      took.push(Math.round(performance.now() - start));
    } catch (error) {
      errors.push(error instanceof Error ? error.message.split("\n")[0] : String(error));
      if (/took too long|timed out|timeout/i.test(errors.at(-1)!)) timedOut++;
    }
    await sleep(pause);
  }
  return { label, runs, failed: errors.length, timedOut, errors: [...new Set(errors)], milliseconds: summary(took) };
}

const startedAt = new Date().toISOString();

// ------------------------------------------------------------------ heads
/** How far finalized trails latest, and when each block was first seen as final. */
async function heads() {
  const lagBlocks: number[] = [];
  const lagSeconds: number[] = [];
  let failed = 0;
  const first = await reader.getBlock({ blockTag: "latest" });
  const end = Date.now() + seconds * 1000;
  let last = first;
  while (Date.now() < end) {
    try {
      const [latest, finalized] = await Promise.all([raw.getBlock({ blockTag: "latest" }), raw.getBlock({ blockTag: "finalized" })]);
      lagBlocks.push(Number(latest.number - finalized.number));
      lagSeconds.push(Number(latest.timestamp - finalized.timestamp));
      last = latest;
    } catch {
      failed++;
    }
    await sleep(2_000);
  }
  return {
    samples: lagBlocks.length, failed, seconds, fromBlock: `${first.number}`, toBlock: `${last.number}`,
    finalizedBehindLatestBlocks: summary(lagBlocks), finalizedBehindLatestSeconds: summary(lagSeconds),
  };
}

/** Time between blocks from their own timestamps, over a long stretch of history. */
async function blockTimes() {
  const latest = await reader.getBlockNumber();
  const spans: { from: string; to: string; averageSeconds: number }[] = [];
  const at = async (n: bigint) => Number((await reader.getBlock({ blockNumber: n })).timestamp);
  for (const size of [100n, 1_000n, 10_000n, 100_000n]) {
    const from = latest - size;
    if (from < 1n) continue;
    spans.push({ from: `${from}`, to: `${latest}`, averageSeconds: Number((((await at(latest)) - (await at(from))) / Number(size)).toFixed(2)) });
  }
  const recent: number[] = [];
  let before = await at(latest - 60n);
  for (let n = latest - 59n; n <= latest; n += 10n) {
    const times = await Promise.all(Array.from({ length: 10 }, (_, i) => at(n + BigInt(i))));
    for (const time of times) {
      recent.push(time - before);
      before = time;
    }
  }
  return { spans, gapsBetweenLast60Blocks: summary(recent) };
}

async function operations() {
  const hash = plan.steps[0].txHash as Hex;
  const step = plan.steps[0];
  const results = [];
  results.push(await time("eth_blockNumber", 20, 150, () => raw.getBlockNumber({ cacheTime: 0 })));
  results.push(await time("Network check before a write", 8, 250, () => checkNetwork(raw, d as never)));
  results.push(await time("Read one smart account", 8, 250, () => readAccount(raw, d as never, account)));
  results.push(await time("Observe one transaction", 8, 250, () => observeTx(raw, hash).then((o) => { if (o.state === "UNKNOWN") throw new Error(o.detail); })));
  results.push(await time("Resume and verify one transfer", 6, 300, async () => {
    const { step: now, observation } = await reconcileStep(raw, plan, step);
    const { verdict } = await verifyStep(raw, plan, now, observation);
    if (verdict !== "verified") throw new Error(verdict);
  }));
  // The hash is thrown away, as if the page had closed before it was saved.
  results.push(await time("Find a transfer whose hash was lost", 3, 500, async () => {
    const { step: found } = await reconcileStep(raw, plan, { ...step, txHash: undefined, nonceSeen: undefined, status: "signing" });
    if (found.txHash !== hash) throw new Error(`found ${found.txHash}`);
  }));
  results.push(await time("Scan the source wallet", 5, 1_000, () => scanAccount({ reader: raw, explorer: qmsscan, deployment: d, address: plan.source })));
  results.push(await time("Read the account's history", 5, 1_000, () => readHistory(raw, qmsscan, account)));
  return results;
}

/** The same reads through the SDK as an integrator uses it, with its backups and comparisons. */
async function sdk() {
  const results = [];
  results.push(await time("SDK: first network check of a new client", 5, 500, () => createQGuardClient().network.checkCompatibility()));
  const client = createQGuardClient();
  results.push(await time("SDK: network check, client in use", 8, 250, () => client.network.checkCompatibility()));
  results.push(await time("SDK: read one smart account", 8, 250, () => client.account.getAccount(account)));
  results.push(await time("SDK: verify the whole migration", 4, 500, async () => {
    const { plan: seen } = await client.migration.verifyMigration(plan);
    if (seen.steps.some(({ status }) => status !== "verified")) throw new Error("not verified");
  }));
  return results;
}

/** Many different reads at once. Different ones, because the SDK sends equal ones only once. */
async function concurrent() {
  const results = [];
  const head = await reader.getBlockNumber();
  for (const parallel of [10, 25, 50]) {
    const took: number[] = [];
    let failed = 0;
    const start = performance.now();
    await Promise.all(Array.from({ length: parallel }, async (_, i) => {
      const began = performance.now();
      await raw.getBalance({ address: account, blockNumber: head - BigInt(i) }).then(() => took.push(Math.round(performance.now() - began)), () => failed++);
    }));
    results.push({ parallel, failed, allDoneAfter: Math.round(performance.now() - start), milliseconds: summary(took) });
    await sleep(3_000);
  }
  return results;
}

/** Breaks the way to the main endpoint, on this computer only, and measures what the SDK does. */
async function outage(kind: "refuse" | "hang" | "limit") {
  let mode: "forward" | typeof kind = "forward";
  const held = new Set<ServerResponse>();
  const proxy = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (mode === "refuse") return void response.socket?.destroy();
    if (mode === "hang") return void held.add(response);
    if (mode === "limit") return void response.writeHead(429).end();
    try {
      const answer = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body });
      response.writeHead(answer.status, { "content-type": "application/json" }).end(await answer.text());
    } catch {
      response.socket?.destroy();
    }
  });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  const main = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const reader = createReader([{ url: main }, ...QMS_ENDPOINTS.slice(1)], { genesisHash: d.genesisHash });
  const pool = rpcPoolOf(reader)!;
  await checkNetwork(reader, d);
  const before = await readHeads(reader);

  mode = kind;
  const broken = performance.now();
  const reads: number[] = [];
  let failed = 0;
  let wentBack = false;
  let firstAnswer: number | null = null;
  // The next read comes when the last one is done, as in the app.
  while (performance.now() - broken < 12_000) {
    const start = performance.now();
    try {
      const { finalized } = await readHeads(reader);
      firstAnswer ??= Math.round(performance.now() - broken);
      if (finalized.number < before.finalized.number) wentBack = true;
      reads.push(Math.round(performance.now() - start));
    } catch {
      failed++;
    }
    await sleep(500);
  }
  const during = await checkNetwork(reader, d);

  mode = "forward";
  for (const response of held) response.socket?.destroy();
  const restored = performance.now();
  let usedAgainAfter: number | null = null;
  while (usedAgainAfter === null && performance.now() - restored < 60_000) {
    await reader.getBlockNumber({ cacheTime: 0 }).catch(() => failed++);
    if (!pool.mainIsDown && pool.health().active === main && (await checkNetwork(reader, d)).status === "ok") {
      usedAgainAfter = Math.round(performance.now() - restored);
    } else await sleep(500);
  }
  proxy.closeAllConnections();
  proxy.close();
  return {
    mainEndpoint: { refuse: "connection cut", limit: "answers 429", hang: "never answers" }[kind],
    firstAnswerAfter: firstAnswer, reads: reads.length, failed, milliseconds: summary(reads),
    statusDuringOutage: during.status, finalityWentBack: wentBack, sendingAllowedAgainAfter: usedAgainAfter,
  };
}

/** Planned amount against what the finalized block says arrived. */
async function amounts() {
  const rows = [];
  for (const step of plan.steps) {
    const { balances, verdict } = await verifyStep(reader, plan, step, await observeTx(reader, step.txHash!));
    const arrived = balances ? BigInt(balances.destinationAfter) - BigInt(balances.destinationBefore) : null;
    rows.push({ asset: step.asset.symbol, planned: step.amount, arrived: arrived?.toString() ?? null, difference: arrived === null ? null : `${arrived - BigInt(step.amount)}`, verdict });
  }
  return rows;
}

const [headResult, operationResult, blocks, amountResult] = await Promise.all([heads(), operations(), blockTimes(), amounts()]);
// One after another, so that they do not slow each other down.
const sdkResult = await sdk();
const concurrentResult = await concurrent();
const outageResult = await Promise.all((["refuse", "limit", "hang"] as const).map(outage));
const indexed = await qmsscan.indexedTo().catch(() => null);
const latest = await reader.getBlockNumber({ cacheTime: 0 });
const result = {
  environment: {
    network: "QMS Testnet", rpc, chainId: d.chainId, genesisHash: d.genesisHash, client: await reader.request({ method: "web3_clientVersion" } as never),
    commit: execFileSync("git", ["describe", "--always", "--dirty"], { cwd: root, encoding: "utf8" }).trim(),
    machine: `${cpus()[0].model}, ${Math.round(totalmem() / 2 ** 30)} GB, ${platform()} ${arch()}`, node: process.version, startedAt, finishedAt: new Date().toISOString(),
  },
  note: "Read-only requests from one computer and one connection. The reads under `operations` ran while finality was sampled, without retries. `sdk` and `outages` use the SDK's own retries and backups. Times are in milliseconds.",
  finality: headResult, blockTimes: blocks, operations: operationResult, sdk: sdkResult, concurrentReads: concurrentResult, outages: outageResult, migrationAmounts: amountResult,
  explorer: { indexedTo: indexed?.toString() ?? null, latest: `${latest}`, behindBlocks: indexed === null ? null : Number(latest - indexed) },
};
mkdirSync(join(root, "evidence/benchmark"), { recursive: true });
const file = `evidence/benchmark/${startedAt.slice(0, 16).replace(":", "")}Z.json`;
writeFileSync(join(root, file), `${JSON.stringify(result, null, 2)}\n`);
const line = ({ label, runs, failed, milliseconds: ms }: Awaited<ReturnType<typeof time>>) => `${label}: median ${ms?.median} ms, p95 ${ms?.p95} ms, ${failed}/${runs} failed`;
console.log([...operationResult, ...sdkResult].map(line).join("\n"));
console.log(JSON.stringify({ concurrentResult, outageResult }, null, 1));
console.log(file);
