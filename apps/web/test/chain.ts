import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createTestClient, http, type Hex } from "viem";
import { MULTICALL3, type LiveDeployment, type RecoveryDeployment } from "qguard-sdk";

const root = resolve(import.meta.dirname, "../../..");
const foundry = join(homedir(), ".foundry/bin");
const env = { ...process.env, PATH: existsSync(foundry) ? `${foundry}:${process.env.PATH}` : process.env.PATH };

/**
 * A disposable anvil with the QMS chain ID, QGuard deployed, and the Multicall3
 * bytecode that preflight found on QMS Testnet. `recoveryDeployment` is the
 * Recovery V2 prototype, deployed beside it by its own script.
 */
export async function startChain(port: number, args: string[] = []) {
  const rpc = `http://127.0.0.1:${port}`;
  const anvil: ChildProcess = spawn(
    "anvil",
    // One slot per epoch makes the finalized head trail latest by two blocks.
    ["--chain-id", "19480", "--port", `${port}`, "--silent", "--slots-in-an-epoch", "1", ...args],
    { env, stdio: "ignore" },
  );
  // Otherwise a chain left on this port would answer in its place.
  let exited = false;
  anvil.once("exit", () => (exited = true));
  const client = createTestClient({ mode: "anvil", transport: http(rpc) });
  for (let i = 0; ; i++) {
    if (exited) throw new Error(`anvil stopped. Is something else using port ${port}?`);
    try {
      await client.mine({ blocks: 1 });
      break;
    } catch (error) {
      if (i > 50) {
        anvil.kill();
        throw error;
      }
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  const { code } = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures/multicall3.json"), "utf8")) as { code: Hex };
  await client.setCode({ address: MULTICALL3, bytecode: code });

  const folder = mkdtempSync(join(tmpdir(), "qguard-"));
  const manifest = join(folder, "manifest.json");
  const manifestV2 = join(folder, "manifest-v2.json");
  let deployment: LiveDeployment;
  let recoveryDeployment: RecoveryDeployment;
  try {
    for (const script of ["deploy.sh", "deploy-v2.sh"]) {
      execFileSync(join(root, "scripts", script), ["local"], {
        env: { ...env, QGUARD_LOCAL_RPC: rpc, QGUARD_LOCAL_MANIFEST: manifest, QGUARD_LOCAL_MANIFEST_V2: manifestV2 },
        stdio: ["ignore", "ignore", "inherit"],
      });
    }
    deployment = JSON.parse(readFileSync(manifest, "utf8")) as LiveDeployment;
    recoveryDeployment = JSON.parse(readFileSync(manifestV2, "utf8")) as RecoveryDeployment;
  } catch (error) {
    // Nobody else can stop this chain, and it would hold the port for the next run.
    anvil.kill();
    throw error;
  } finally {
    rmSync(folder, { recursive: true });
  }
  return { rpc, client, deployment, recoveryDeployment, stop: () => anvil.kill() };
}

/** Creation code of a test contract from the Foundry build. */
export function artifact(name: string, file = "Mocks") {
  const json = JSON.parse(readFileSync(join(root, `contracts/out/${file}.sol/${name}.json`), "utf8"));
  return { abi: json.abi, bytecode: json.bytecode.object as Hex };
}
