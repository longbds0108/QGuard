import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { startChain } from "../test/chain";

/** Local chain, contracts, and a production build of the app that points at them. */
const chain = await startChain(8571, ["--block-time", "1"]);
mkdirSync(".e2e", { recursive: true });
writeFileSync(".e2e/chain.json", JSON.stringify({ rpc: chain.rpc, deployment: chain.deployment }));
const env = {
  ...process.env, NEXT_DIST_DIR: ".next-e2e", NEXT_PUBLIC_RPC_URL: chain.rpc, // The same chain under another name, so that a test can switch off one of them.
  NEXT_PUBLIC_RPC_BACKUP_URL: chain.rpc.replace("127.0.0.1", "localhost"), NEXT_PUBLIC_POLL_MS: "1000",
  NEXT_PUBLIC_MANIFEST: JSON.stringify(chain.deployment),
};
if (spawnSync("npx", ["next", "build"], { env, stdio: "inherit" }).status !== 0) {
  chain.stop();
  process.exit(1);
}
const app = spawn("npx", ["next", "start", "-p", "3458"], { env, stdio: "inherit" });
const stop = () => {
  app.kill();
  chain.stop();
  process.exit();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
