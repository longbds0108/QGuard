// Real keys and signatures from OpenSSL, for tests and measurements only.
//   node scripts/sign.mjs key  <algorithm> <name>            prints the raw public key
//   node scripts/sign.mjs sign <algorithm> <name> <message>  prints the signature
// Keys are throwaway and stay in cache/, which Git ignores.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const [command, algorithm, name, message = "0x"] = process.argv.slice(2);
const RAW = { "ml-dsa-44": 1312, "slh-dsa-sha2-128s": 32 };
if (!RAW[algorithm] || !/^[\w-]+$/.test(name)) throw new Error("unknown algorithm or bad name");
const folder = new URL("../cache/test-keys/", import.meta.url);
const file = new URL(`${algorithm}-${name}.pem`, folder);
if (!existsSync(file)) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, generateKeyPairSync(algorithm).privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
}
const key = createPrivateKey(readFileSync(file));
if (command === "key") {
  // The raw key is the end of the DER structure.
  process.stdout.write(`0x${createPublicKey(key).export({ type: "spki", format: "der" }).subarray(-RAW[algorithm]).toString("hex")}`);
} else {
  const data = Buffer.from(message.slice(2), "hex");
  const signature = sign(null, data, key);
  if (!verify(null, data, createPublicKey(key), signature)) throw new Error("OpenSSL does not accept its own signature");
  process.stdout.write(`0x${signature.toString("hex")}`);
}
