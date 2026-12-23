/**
 * Opens every page of a deployed site in a real browser and asks every API
 * route. Only reads: no wallet, no key, no transaction.
 *
 *   npx tsx scripts/check-site.mts https://example.com [output.json]
 *
 * For a protected Vercel preview, put the project's bypass secret in
 * VERCEL_AUTOMATION_BYPASS_SECRET, or a share link's cookie in SITE_COOKIE. Neither is printed or saved.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { testnetDeployment as d } from "../packages/sdk/src/index";

const root = resolve(import.meta.dirname, "..");
const { chromium } = createRequire(join(root, "apps/web/package.json"))("@playwright/test") as typeof import("@playwright/test");
const site = new URL(process.argv[2] ?? "").origin;
const pages = ["/", "/docs", "/app", "/app/account", "/app/activity", "/app/assets", "/app/migration", "/app/recovery", "/app/scanner", "/app/security"];
const { report } = JSON.parse(readFileSync(join(root, "evidence/run-03/migration-case-01.json"), "utf8")) as { report: { source: string; destination: string; transactions: { hash: string }[] } };

const headers: Record<string, string> = {};
if (process.env.VERCEL_AUTOMATION_BYPASS_SECRET) headers["x-vercel-protection-bypass"] = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
if (process.env.SITE_COOKIE) headers.cookie = process.env.SITE_COOKIE;

const results: { check: string; ok: boolean; detail: string; warnings: string[] }[] = [];
const note = (check: string, ok: boolean, detail = "", warnings: string[] = []) => {
  results.push({ check, ok, detail, warnings });
  console.log(`${ok ? "PASS" : "FAIL"}  ${check}${detail ? `  ${detail}` : ""}${warnings.length ? `  (${warnings.length} warnings, first: ${warnings[0].slice(0, 160)})` : ""}`);
};

const browser = await chromium.launch();
for (const [size, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
  const context = await browser.newContext({ viewport });
  // Only the site itself may see the secret, not the RPC endpoints.
  await context.route(`${site}/**`, (route) => route.continue({ headers: { ...route.request().headers(), ...headers } }));
  await Promise.all(pages.map(async (path) => {
    const page = await context.newPage();
    const problems: string[] = [];
    const warnings: string[] = [];
    page.on("pageerror", (error) => problems.push(`error: ${error.message}`));
    page.on("console", (message) => {
      if (message.type() === "error") problems.push(`console: ${message.text()}`);
      if (message.type() === "warning") warnings.push(message.text());
    });
    page.on("requestfailed", (request) => !/ERR_ABORTED/.test(request.failure()?.errorText ?? "") && problems.push(`failed: ${request.url()} ${request.failure()?.errorText}`));
    page.on("response", (response) => response.status() >= 400 && problems.push(`${response.status()}: ${response.url()}`));
    const answer = await page.goto(site + path, { waitUntil: "load", timeout: 45_000 });
    await page.waitForTimeout(6_000); // The first reads from QMS Testnet.
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (wide > 0) problems.push(`scrolls sideways by ${wide}px`);
    if (new URL(page.url()).origin !== site) problems.push(`left the site for ${new URL(page.url()).host}`);
    if (path.startsWith("/app") && (await page.getByText(/sending is off|does not match|no longer exists/i).count())) problems.push("the app reports a network problem");
    note(`${size} ${path}`, answer?.status() === 200 && problems.length === 0, problems.slice(0, 4).join(" | "), warnings);
    await page.close();
  }));
  await context.close();
}
await browser.close();

const ask = async (path: string, body?: unknown) => {
  const answer = await fetch(site + path, { method: body ? "POST" : "GET", headers: { ...headers, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: answer.status, json: (await answer.json().catch(() => null)) as Record<string, unknown> | null };
};
const network = await ask("/api/network");
const said = JSON.stringify(network.json);
note("api: network", network.status === 200 && said.includes(d.genesisHash) && /"status":"ok"/.test(said), `${network.status} ${said.slice(0, 260)}`);
const account = await ask(`/api/accounts/${report.destination}`);
note("api: the testnet account of run 3", account.status === 200, `${account.status} ${JSON.stringify(account.json).slice(0, 200)}`);
const scan = await ask(`/api/scan/${report.source}`);
note("api: scan its former wallet", scan.status === 200, `${scan.status}`);
const transaction = await ask(`/api/transactions/${report.transactions[0].hash}`);
note("api: a migrated transfer is final", transaction.status === 200 && /FINALIZED_SUCCESS/.test(JSON.stringify(transaction.json)), `${transaction.status}`);
for (const [name, path, wanted, body] of [
  ["a wrong address", "/api/accounts/0x123", 400], ["a wallet that is no account", `/api/accounts/${report.source}`, 404],
  ["an empty plan", "/api/migrations/plan", 400, {}],
] as const) {
  const { status } = await ask(path, body);
  note(`api: refuses ${name}`, status === wanted, `${status}`);
}

const failed = results.filter(({ ok }) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
if (process.argv[3]) {
  writeFileSync(process.argv[3], `${JSON.stringify({
    site, checkedAt: new Date().toISOString(), scriptCommit: execFileSync("git", ["describe", "--always", "--dirty"], { cwd: root, encoding: "utf8" }).trim(),
    tool: `Playwright, Chromium ${browser.version()}`, passed: results.length - failed, failed, results,
  }, null, 1)}\n`);
}
process.exit(failed ? 1 : 0);
