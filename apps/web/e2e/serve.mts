import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { startChain } from "../test/chain";

/** Local chain, contracts, and a production build of the app that points at them. */
const chain = await startChain(8571, ["--block-time", "1"]);
mkdirSync(".e2e", { recursive: true });
writeFileSync(".e2e/chain.json", JSON.stringify({ rpc: chain.rpc, deployment: chain.deployment, recoveryDeployment: chain.recoveryDeployment }));
const env = {
  ...process.env, NEXT_DIST_DIR: ".next-e2e", NEXT_PUBLIC_RPC_URL: chain.rpc, // The same chain under another name, so that a test can switch off one of them.
  NEXT_PUBLIC_RPC_BACKUP_URL: chain.rpc.replace("127.0.0.1", "localhost"), NEXT_PUBLIC_POLL_MS: "1000",
  NEXT_PUBLIC_MANIFEST: JSON.stringify(chain.deployment), NEXT_PUBLIC_RECOVERY_MANIFEST: JSON.stringify(chain.recoveryDeployment),
};
/** What the public site is: the same code without a manifest for version 2. It is also what a rollback gives. */
const withoutV2 = { ...env, NEXT_DIST_DIR: ".next-e2e-v1", NEXT_PUBLIC_RECOVERY_MANIFEST: "" };
const sites = [[env, "3458"], [withoutV2, "3459"]] as const;
for (const [vars] of sites) {
  if (spawnSync("npx", ["next", "build"], { env: vars, stdio: "inherit" }).status !== 0) {
    chain.stop();
    process.exit(1);
  }
}
const apps = sites.map(([vars, port]) => spawn("npx", ["next", "start", "-p", port], { env: vars, stdio: "inherit" }));
const stop = () => {
  apps.forEach((app) => app.kill());
  chain.stop();
  process.exit();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
