/**
 * Checks a saved migration against the chain and prints a report. Trusts only
 * the transaction hashes in the file.
 *
 *   node examples/verify-plan.ts ../../evidence/migration-case-01.json
 */
import { readFileSync } from "node:fs";
import { createQGuardClient, type MigrationPlan } from "qguard-sdk";

const file = process.argv[2];
if (!file) throw new Error("Usage: node examples/verify-plan.ts <file with a plan>");
const { plan } = JSON.parse(readFileSync(file, "utf8")) as { plan: MigrationPlan };

const qguard = createQGuardClient();
const result = await qguard.migration.verifyMigration(plan);
const { markdown } = await qguard.migration.exportMigrationReport(result);
console.log(markdown);
process.exitCode = result.verified ? 0 : 1;
