/**
 * Checks a saved migration report against the chain again, trusting only the
 * transaction hashes in it.
 *
 *   npx tsx scripts/verify-migration.mts [evidence/migration-case-01.json] [rpc-url]
 *
 * Exit code: 0 PASS, 1 FAIL, 2 UNKNOWN.
 */
import { readFileSync } from "node:fs";
import { createReader } from "../apps/web/lib/qguard/chain";
import { observeTx } from "../apps/web/lib/qguard/finality";
import { verifyStep, type MigrationPlan } from "../apps/web/lib/qguard/migration";

const [file = "evidence/migration-case-01.json", rpc = process.env.QMS_RPC_URL] = process.argv.slice(2);
const { plan } = JSON.parse(readFileSync(file, "utf8")) as { plan: MigrationPlan };
const reader = createReader(rpc || undefined);
const results: ("PASS" | "FAIL" | "UNKNOWN")[] = [];
const say = (result: (typeof results)[number], text: string) => {
  results.push(result);
  console.log(`${result.padEnd(8)}${text}`);
};

try {
  const [chainId, genesis] = await Promise.all([reader.getChainId(), reader.getBlock({ blockNumber: 0n })]);
  if (chainId !== plan.chainId) say("FAIL", `chain ID is ${chainId}, the report says ${plan.chainId}`);
  else if (genesis.hash !== plan.genesisHash) say("UNKNOWN", "the network was restarted since; this report belongs to an earlier genesis");
  else {
    say("PASS", `chain ${chainId}, genesis ${genesis.hash}`);
    for (const step of plan.steps) {
      const name = `${step.asset.symbol} ${step.txHash ?? "without a transaction"}`;
      if (!step.txHash) {
        say("FAIL", `${name}: never sent`);
        continue;
      }
      const seen = await observeTx(reader, step.txHash);
      const { verdict, reason } = await verifyStep(reader, plan, step, seen);
      say(verdict === "verified" ? "PASS" : verdict === "failed" || verdict === "unsupported" ? "FAIL" : "UNKNOWN", `${name}: ${seen.detail} ${reason}`);
    }
  }
} catch (error) {
  say("UNKNOWN", `the chain could not be read: ${error instanceof Error ? error.message.split("\n")[0] : error}`);
}
const verdict = results.includes("FAIL") ? "FAIL" : results.includes("UNKNOWN") ? "UNKNOWN" : "PASS";
console.log(`\n${verdict}`);
process.exitCode = { PASS: 0, FAIL: 1, UNKNOWN: 2 }[verdict];
