/** Reads a QGuard account on QMS Testnet. Needs no key: `npm run read -- 0x…` */
import { createQGuardClient, formatAmount, QGuardError } from "qguard-sdk";

const address = process.argv[2] ?? "0xcD22F8969edB57C771522F3Bca5AAFB5F6e6A669";
const qguard = createQGuardClient();
try {
  const { status } = await qguard.network.checkCompatibility();
  if (status !== "ok") throw new Error(`This is not the network the SDK was made for: ${status}`);
  const account = await qguard.account.getAccount(address);
  const { native } = await qguard.scanner.scanAccount(address);
  console.log({
    address, signer: account.signer, keyEpoch: `${account.keyEpoch}`, freeze: account.freeze,
    balance: native === null ? "could not be read" : `${formatAmount(native, 18)} QMS`,
  });
} catch (error) {
  // Decide on the code. The message is for people and may change.
  console.error(error instanceof QGuardError ? `${error.code}: ${error.message}` : error);
  process.exitCode = 1;
}
