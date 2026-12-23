/**
 * Joins the runs in evidence/benchmark and the finality observations of the
 * testnet demos into the tables of docs/benchmark.md. Prints Markdown, asks nothing.
 *
 *   npx tsx scripts/benchmark-summary.mts
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const evidence = join(resolve(import.meta.dirname, ".."), "evidence");
interface Stats { min: number; median: number; p95: number; max: number }
interface Reads { label: string; runs: number; failed: number; timedOut?: number; milliseconds: Stats | null }
interface Outage { mainEndpoint: string; firstAnswerAfter: number; reads: number; failed: number; statusDuringOutage: string; finalityWentBack: boolean; sendingAllowedAgainAfter: number | null }
interface Run {
  environment: { startedAt: string; commit: string };
  finality: { samples: number; failed: number; finalizedBehindLatestBlocks: Stats; finalizedBehindLatestSeconds: Stats };
  blockTimes: { gapsBetweenLast60Blocks: Stats };
  operations: Reads[]; sdk?: Reads[]; outages?: Outage[];
  concurrentReads?: { parallel: number; failed: number; allDoneAfter: number; milliseconds: Stats }[];
}
const load = (file: string) => JSON.parse(readFileSync(join(evidence, file), "utf8")) as Run;
const runs = [load("network-benchmark.json"), ...readdirSync(join(evidence, "benchmark")).sort().map((name) => load(`benchmark/${name}`))];
const row = (...cells: unknown[]) => `| ${cells.join(" | ")} |`;
const range = (values: number[], unit = "") => {
  const [low, high] = [Math.min(...values), Math.max(...values)];
  return low === high ? `${low.toLocaleString("en-US")}${unit}` : `${low.toLocaleString("en-US")} to ${high.toLocaleString("en-US")}${unit}`;
};
const quantile = (values: number[], share: number) => [...values].sort((a, b) => a - b)[Math.ceil(share * values.length) - 1];
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length / 2;
  return Math.round((Number.isInteger(half) ? (sorted[half - 1] + sorted[half]) / 2 : sorted[Math.floor(half)]) * 10) / 10;
};
const out: string[] = [];

out.push("### Sent to finalized", "", row("Demo run", "Transactions", "Median", "p95", "Slowest", "Failed"), "|---|---:|---:|---:|---:|---:|");
const all: number[] = [];
for (const folder of ["", ...readdirSync(evidence).filter((name) => /^run-\d+$/.test(name)).sort()]) {
  const file = join(evidence, folder, "finality-observations.csv");
  if (!existsSync(file)) continue;
  const lines = readFileSync(file, "utf8").trim().split("\n").slice(1).map((line) => line.split(","));
  const took = lines.map((cells) => Number(cells[5]));
  const { length } = (JSON.parse(readFileSync(join(evidence, folder, "transactions.json"), "utf8")) as { transactions?: { status: string }[] }).transactions?.filter(({ status }) => status !== "success") ?? [];
  all.push(...took);
  out.push(row(`${lines[0][3].slice(0, 16).replace("T", " ")} UTC`, took.length, `${median(took)} s`, `${quantile(took, 0.95)} s`, `${Math.max(...took)} s`, length));
}
out.push(row("All", all.length, `${median(all)} s`, `${quantile(all, 0.95)} s`, `${Math.max(...all)} s`, ""));

out.push("", "### Finality and blocks", "", row("Benchmark run", "Samples", "Final head behind, blocks", "Median, seconds", "p95", "Median gap between blocks"), "|---|---:|---:|---:|---:|---:|");
for (const { environment, finality: f, blockTimes: b } of runs) {
  out.push(row(`${environment.startedAt.slice(0, 16).replace("T", " ")} UTC`, f.samples, range([f.finalizedBehindLatestBlocks.min, f.finalizedBehindLatestBlocks.max]), f.finalizedBehindLatestSeconds.median, f.finalizedBehindLatestSeconds.p95, `${b.gapsBetweenLast60Blocks.median} s`));
}

out.push("", "### Reads", "", row("Operation", "Runs", "Failed", "Timed out", "Median of each run", "Highest p95"), "|---|---:|---:|---:|---:|---:|");
const labels = [...new Set(runs.flatMap((run) => [...run.operations, ...(run.sdk ?? [])].map(({ label }) => label)))];
for (const label of labels) {
  const found = runs.flatMap((run) => [...run.operations, ...(run.sdk ?? [])].filter((o) => o.label === label));
  const sum = (key: "runs" | "failed" | "timedOut") => found.reduce((n, o) => n + (o[key] ?? 0), 0);
  const stats = found.flatMap(({ milliseconds }) => (milliseconds ? [milliseconds] : []));
  out.push(row(label, sum("runs"), sum("failed"), sum("timedOut"), range(stats.map(({ median }) => median), " ms"), `${Math.max(...stats.map(({ p95 }) => p95)).toLocaleString("en-US")} ms`));
}

const parallel = runs.flatMap(({ concurrentReads }) => concurrentReads ?? []);
out.push("", "### Many reads at once", "", row("At once", "Runs", "Failed reads", "All done after"), "|---:|---:|---:|---:|");
for (const n of [...new Set(parallel.map((p) => p.parallel))]) {
  const found = parallel.filter((p) => p.parallel === n);
  out.push(row(n, found.length, `${found.reduce((sum, p) => sum + p.failed, 0)} of ${n * found.length}`, range(found.map((p) => p.allDoneAfter), " ms")));
}

const outages = runs.flatMap((run) => run.outages ?? []);
out.push("", "### Main endpoint fails", "", row("What happens to it", "Runs", "First answer from a backup", "Reads that failed", "Finality went back", "Sending on again after it returns"), "|---|---:|---:|---:|---:|---:|");
for (const kind of [...new Set(outages.map((o) => o.mainEndpoint))]) {
  const found = outages.filter((o) => o.mainEndpoint === kind);
  const back = found.map((o) => o.sendingAllowedAgainAfter);
  out.push(row(kind, found.length, range(found.map((o) => o.firstAnswerAfter), " ms"), `${found.reduce((n, o) => n + o.failed, 0)} of ${found.reduce((n, o) => n + o.reads + o.failed, 0)}`, found.some((o) => o.finalityWentBack) ? "yes" : "no", back.includes(null) ? "not within a minute" : range(back.map((ms) => Math.round(ms! / 100) / 10), " s")));
}
console.log(out.join("\n"));
