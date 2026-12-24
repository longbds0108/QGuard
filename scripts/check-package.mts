/**
 * Packs qguard-sdk and uses it the way a stranger would: installed from the
 * tarball in an empty project, with the oldest and the newest viem and
 * TypeScript, on Node 20 and this Node, and in three browsers.
 * Publishes nothing. Only reads from QMS Testnet.
 *
 *   npx tsx scripts/check-package.mts [output.txt]
 */
import { execFile, execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";

const root = resolve(import.meta.dirname, "..");
const browsers = createRequire(join(root, "apps/web/package.json"))("@playwright/test") as typeof import("@playwright/test");
const lines = [`# Commit ${execFileSync("git", ["describe", "--always", "--dirty", "--abbrev=40"], { cwd: root, encoding: "utf8" }).trim()}, ${new Date().toISOString()}, Node ${process.version}, ${process.platform} ${process.arch}`];
let failed = 0;
async function check(name: string, run: () => string | Promise<string>) {
  let line: string;
  try {
    line = `PASS  ${name}  ${await run()}`;
  } catch (error) {
    failed++;
    const { stdout, stderr, message } = error as { stdout?: string; stderr?: string; message: string };
    line = `FAIL  ${name}  ${(stdout || stderr || message).trim().slice(0, 600)}`;
  }
  lines.push(line);
  console.log(line);
}
const work = mkdtempSync(join(tmpdir(), "qguard-package-"));
const run = async (command: string, args: string[], cwd = work) => (await promisify(execFile)(command, args, { cwd, encoding: "utf8", timeout: 180_000 })).stdout;
const version = (name: string) => JSON.parse(readFileSync(join(work, "node_modules", name, "package.json"), "utf8")).version as string;

try {
  const [{ filename, size, files }] = JSON.parse((await run("npm", ["pack", "-w", "qguard-sdk", "--json", "--silent", "--pack-destination", work], root)).replace(/^[^[]*/, ""));
  cpSync(join(root, "packages/sdk/examples/standalone"), work, { recursive: true, filter: (path) => !/node_modules|dist$|package-lock|\.tgz$/.test(path) });
  lines.push(`# ${filename}: ${files.length} files, ${size} bytes packed`);

  // Checks the package's own declarations as well, which projects usually skip.
  writeFileSync(join(work, "strict.json"), JSON.stringify({ extends: "./tsconfig.json", compilerOptions: { skipLibCheck: false, types: [] }, include: [], files: ["node_modules/qguard-sdk/dist/index.d.ts"] }));
  for (const [viem, typescript] of [["2.58.0", "5.9"], ["latest", "latest"]]) {
    await run("npm", ["install", "--no-audit", "--no-fund", `viem@${viem}`, `typescript@${typescript}`]);
    const label = `viem ${version("viem")}, TypeScript ${version("typescript")}`;
    const quiet = (...args: string[]) => run("npx", ["tsc", ...args]).then(() => "");
    await Promise.all([
      check(`types, ${label}, NodeNext`, () => quiet()),
      check(`types, ${label}, Bundler`, () => quiet("--module", "esnext", "--moduleResolution", "bundler")),
      check(`types of the package itself, ${label}`, () => quiet("-p", "strict.json")),
      check(`npm run read, ${label}`, async () => (await run("npm", ["run", "--silent", "read"])).replace(/\s+/g, " ").trim()),
      check(`npm run version, ${label}`, async () => (await run("npm", ["run", "--silent", "version"])).trim()),
    ]);
  }
  await check("Node 20 imports and reads", async () => {
    writeFileSync(join(work, "node20.mjs"), 'import { createQGuardClient } from "qguard-sdk";\nconst { status } = await createQGuardClient().network.checkCompatibility();\nconsole.log(process.version, status);\nif (status !== "ok") process.exit(1);\n');
    return (await run("npx", ["--yes", "node@20", "node20.mjs"])).trim();
  });
  await check("CommonJS can require it", async () => {
    writeFileSync(join(work, "common.cjs"), 'const { createQGuardClient } = require("qguard-sdk");\nif (typeof createQGuardClient !== "function") process.exit(1);\nconsole.log(process.version);\n');
    return `${(await run("node", ["common.cjs"])).trim()}, ${(await run("npx", ["--yes", "node@20", "common.cjs"])).trim()}`;
  });
  await check("only viem is imported", () => {
    const folder = join(work, "node_modules/qguard-sdk/dist");
    const imported = new Set(readdirSync(folder).filter((name) => name.endsWith(".js")).flatMap((name) => [...readFileSync(join(folder, name), "utf8").matchAll(/from "([^".][^"]*)"/g)].map(([, from]) => from)));
    const other = [...imported].filter((name) => name !== "viem" && !name.startsWith("viem/"));
    if (other.length) throw new Error(other.join(", "));
    return [...imported].join(", ");
  });
  await check("bundle for browsers", async () => {
    await run("npm", ["run", "--silent", "build"]);
    const file = join(work, "dist/main.js");
    return `${statSync(file).size} bytes, ${gzipSync(readFileSync(file)).length} with gzip, viem included`;
  });

  const server = createServer((request, response) => {
    const file = { "/": "index.html", "/dist/main.js": "dist/main.js" }[request.url ?? ""];
    response.writeHead(file ? 200 : 404, { "content-type": file?.endsWith(".js") ? "text/javascript" : "text/html" }).end(file && readFileSync(join(work, file)));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  await Promise.all((["chromium", "firefox", "webkit"] as const).map((name) =>
    check(`page in ${name}`, async () => {
      const browser = await browsers[name].launch();
      try {
        const page = await browser.newPage();
        const problems: string[] = [];
        page.on("pageerror", (error) => problems.push(error.message));
        await page.goto(`http://127.0.0.1:${port}/`);
        await page.getByRole("button", { name: "Read" }).click();
        await page.getByText("Read from QMS Testnet.").waitFor({ timeout: 30_000 });
        const shown = (await page.locator("#account").innerText()).replace(/\s+/g, " ");
        await page.getByRole("button", { name: "Freeze", exact: true }).click();
        await page.getByText("No browser wallet found.").waitFor();
        if (problems.length) throw new Error(problems.join(" | "));
        return `${browser.version()}: ${shown}`;
      } finally {
        await browser.close();
      }
    })));
  server.close();
} finally {
  rmSync(work, { recursive: true, force: true });
}
lines.push(`# ${failed ? `${failed} failed` : "all passed"}. Not checked here: signing in a real browser wallet.`);
if (process.argv[2]) writeFileSync(process.argv[2], `${lines.join("\n")}\n`);
process.exitCode = failed ? 1 : 0;
