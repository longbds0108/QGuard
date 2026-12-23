/**
 * How evenly blocks came at every hour of the day, read from the timestamps in
 * past block headers. Sends no transaction and needs no key.
 *
 *   npx tsx scripts/block-history.mts [days]     default 7
 *
 * Writes evidence/block-history.json. Shows the pace of the chain, not how
 * fast an endpoint answered at that hour; only scripts/benchmark.mts shows that.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createPublicClient, http } from "viem";

const root = resolve(import.meta.dirname, "..");
const days = Number(process.argv[2] ?? 7);
const PER_SAMPLE = 17; // 17 blocks have 16 gaps between them.
const HOUR_IN_BLOCKS = 360n; // At the long-term average of 10 seconds.
// All blocks of a sample travel in one request.
const reader = createPublicClient({ transport: http("https://rpc.testnet.qms.finance", { batch: true, retryCount: 4, retryDelay: 1_000 }) });
const quantile = (values: number[], share: number) => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(share * values.length) - 1)];
const summary = (values: number[]) => ({ median: quantile(values, 0.5), p95: quantile(values, 0.95), max: Math.max(...values) });

const latest = await reader.getBlock({ blockTag: "finalized" });
const starts = Array.from({ length: days * 24 }, (_, i) => latest.number - BigInt(PER_SAMPLE) - BigInt(i) * HOUR_IN_BLOCKS).filter((n) => n > 0n);
const samples: { hour: number; day: string; gaps: number[]; twoBlocks: number[] }[] = [];
let failed = 0;
// One request after another, to stay polite to a public endpoint.
for (const first of starts) {
  await new Promise((done) => setTimeout(done, 100));
  const blocks = await Promise.all(Array.from({ length: PER_SAMPLE }, (_, i) => reader.getBlock({ blockNumber: first + BigInt(i) }))).catch(() => null);
  if (!blocks) {
    failed++;
    continue;
  }
  const times = blocks.map(({ timestamp }) => Number(timestamp));
  const at = new Date(times[0] * 1000);
  samples.push({
    hour: at.getUTCHours(), day: at.toISOString().slice(0, 10),
    gaps: times.slice(1).map((time, i) => time - times[i]), twoBlocks: times.slice(2).map((time, i) => time - times[i]),
  });
}

const group = (chosen: typeof samples) => ({
  samples: chosen.length, gaps: chosen.flatMap(({ gaps }) => gaps).length,
  secondsBetweenBlocks: summary(chosen.flatMap(({ gaps }) => gaps)), secondsForTwoBlocks: summary(chosen.flatMap(({ twoBlocks }) => twoBlocks)),
});
const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, ...group(samples.filter((sample) => sample.hour === hour)) })).filter((row) => row.samples);
const byDay = [...new Set(samples.map(({ day }) => day))].sort().map((day) => ({ day, ...group(samples.filter((sample) => sample.day === day)) }));
const evidence = {
  environment: {
    network: "QMS Testnet", rpc: "https://rpc.testnet.qms.finance", at: new Date().toISOString(),
    commit: execFileSync("git", ["describe", "--always", "--dirty"], { cwd: root, encoding: "utf8" }).trim(),
    fromBlock: `${starts.at(-1)}`, toBlock: `${latest.number}`, headersRead: samples.length * PER_SAMPLE, samplesFailed: failed,
  },
  method: `${PER_SAMPLE} blocks in a row about once an hour over ${days} days. Two blocks is how far the finalized head trailed in every benchmark run, so the time for two blocks approximates the wait for finality. It is not a measurement of finality.`,
  all: group(samples), byHour, byDay,
};
writeFileSync(join(root, "evidence/block-history.json"), `${JSON.stringify(evidence, null, 2)}\n`);
const row = (name: string, g: ReturnType<typeof group>) => console.log(`| ${name} | ${g.gaps} | ${g.secondsBetweenBlocks.median} | ${g.secondsBetweenBlocks.p95} | ${g.secondsBetweenBlocks.max} | ${g.secondsForTwoBlocks.median} | ${g.secondsForTwoBlocks.p95} |`);
for (const g of byHour) row(`${`${g.hour}`.padStart(2, "0")}:00`, g);
for (const g of byDay) row(g.day, g);
row("All", evidence.all);
console.log(`${evidence.environment.headersRead} headers, ${failed} samples failed`);
