/**
 * Reads an address on QMS Testnet. Needs no key and changes nothing.
 *
 *   node examples/read-account.ts 0xcD22F8969edB57C771522F3Bca5AAFB5F6e6A669
 */
import { createQGuardClient, formatAmount, QGuardError } from "qguard-sdk";

const address = process.argv[2] ?? "0xcD22F8969edB57C771522F3Bca5AAFB5F6e6A669";
const qguard = createQGuardClient();

const network = await qguard.network.checkCompatibility();
console.log("Network:", network.status);

const scan = await qguard.scanner.scanAccount(address);
console.log("Type:", scan.accountType);
console.log("QMS:", scan.native === null ? "unknown" : formatAmount(scan.native, 18));
for (const token of scan.tokens) console.log(`${token.symbol}:`, token.balance === null ? "unknown" : formatAmount(token.balance, token.decimals ?? 0));
console.log("Public key on-chain:", scan.keyExposure.status);
console.log("What the scan covered:");
for (const { item, status } of scan.coverage) console.log(`  ${item}: ${status}`);

try {
  const account = await qguard.account.getAccount(address);
  console.log("Key:", account.signer, "epoch", account.keyEpoch, "frozen:", account.freeze);
} catch (error) {
  // Decide on the code. The message is for people and may change.
  if (error instanceof QGuardError && error.code === "NOT_A_QGUARD_ACCOUNT") console.log("Not a QGuard account.");
  else throw error;
}
