// How long key generation, signing and checking take on this computer, and how
// large keys and signatures are. No network. Keys are thrown away.
//   node scripts/speed.mjs [folder with node_modules/@noble/post-quantum]
// With the folder given, a second, independent implementation checks OpenSSL's
// signatures and OpenSSL checks its signatures.
// Writes evidence/pq-research/local-speed.json.
import { execFileSync } from "node:child_process";
import { createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../..");
const message = randomBytes(32);
const time = (runs, work) => {
  const took = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    work();
    took.push(performance.now() - start);
  }
  took.sort((a, b) => a - b);
  const at = (part) => Number(took[Math.floor((runs - 1) * part)].toFixed(3));
  return { runs, medianMs: at(0.5), p95Ms: at(0.95) };
};
const raw = (key, size) => key.export({ type: "spki", format: "der" }).subarray(-size);
const flip = (bytes, at) => Buffer.from(bytes.map((byte, i) => (i === at ? byte ^ 1 : byte)));

const schemes = [
  { name: "ecdsa-secp256k1", make: () => generateKeyPairSync("ec", { namedCurve: "secp256k1" }), hash: "sha256", keyBytes: 64, runs: 500, signs: 500 },
  { name: "ml-dsa-44", make: () => generateKeyPairSync("ml-dsa-44"), hash: null, keyBytes: 1312, runs: 500, signs: 500 },
  { name: "slh-dsa-sha2-128s", make: () => generateKeyPairSync("slh-dsa-sha2-128s"), hash: null, keyBytes: 32, runs: 40, signs: 20 },
];
const results = schemes.map(({ name, make, hash, keyBytes, runs, signs }) => {
  const { privateKey, publicKey } = make();
  const signature = sign(hash, message, name.startsWith("ecdsa") ? { key: privateKey, dsaEncoding: "ieee-p1363" } : privateKey);
  const checkKey = name.startsWith("ecdsa") ? { key: publicKey, dsaEncoding: "ieee-p1363" } : publicKey;
  const check = (m, s, k = checkKey) => verify(hash, m, k, s);
  const other = make().publicKey;
  const refused = {
    firstByteChanged: !check(message, flip(signature, 0)),
    middleByteChanged: !check(message, flip(signature, signature.length >> 1)),
    lastByteChanged: !check(message, flip(signature, signature.length - 1)),
    otherMessage: !check(randomBytes(32), signature),
    otherKey: !check(message, signature, name.startsWith("ecdsa") ? { key: other, dsaEncoding: "ieee-p1363" } : other),
    oneByteShort: !check(message, signature.subarray(1)),
  };
  if (!check(message, signature) || Object.values(refused).includes(false)) throw new Error(`${name}: wrong answer`);
  const signingKey = name.startsWith("ecdsa") ? { key: privateKey, dsaEncoding: "ieee-p1363" } : privateKey;
  return {
    algorithm: name, publicKeyBytes: keyBytes, signatureBytes: signature.length,
    keyGeneration: time(runs, make), signing: time(signs, () => sign(hash, message, signingKey)), verification: time(500, () => check(message, signature)),
    refused,
  };
});

let crossCheck = "not run";
if (process.argv[2]) {
  const folder = join(resolve(process.argv[2]), "node_modules/@noble/post-quantum");
  const { ml_dsa44 } = await import(join(folder, "ml-dsa.js"));
  const { slh_dsa_sha2_128s } = await import(join(folder, "slh-dsa.js"));
  crossCheck = { implementation: `@noble/post-quantum ${JSON.parse(readFileSync(join(folder, "package.json"), "utf8")).version}` };
  for (const [name, noble, size, rounds] of [["ml-dsa-44", ml_dsa44, 1312, 20], ["slh-dsa-sha2-128s", slh_dsa_sha2_128s, 32, 3]]) {
    const { privateKey, publicKey } = generateKeyPairSync(name);
    const head = publicKey.export({ type: "spki", format: "der" }).subarray(0, -size);
    for (let i = 0; i < rounds; i++) {
      const data = randomBytes(32);
      const theirs = sign(null, data, privateKey);
      const pair = noble.keygen();
      const ours = noble.sign(data, pair.secretKey);
      const asKey = createPublicKey({ key: Buffer.concat([head, pair.publicKey]), type: "spki", format: "der" });
      if (!noble.verify(theirs, data, raw(publicKey, size)) || noble.verify(flip(theirs, 9), data, raw(publicKey, size))) throw new Error(`${name}: noble disagrees with OpenSSL`);
      if (!verify(null, data, asKey, ours) || verify(null, data, asKey, flip(ours, 9))) throw new Error(`${name}: OpenSSL disagrees with noble`);
    }
    crossCheck[name] = `${rounds} signatures each way accepted, and refused with one bit changed`;
  }
}
const evidence = {
  environment: {
    computer: cpus()[0].model, cores: cpus().length, node: process.version, openssl: process.versions.openssl,
    commit: execFileSync("git", ["describe", "--always", "--dirty"], { cwd: root, encoding: "utf8" }).trim(), at: new Date().toISOString(),
  },
  note: "Local computer only, one thread, a 32-byte message. Nothing here ran on a blockchain.",
  results, crossCheck,
};
mkdirSync(join(root, "evidence/pq-research"), { recursive: true });
writeFileSync(join(root, "evidence/pq-research/local-speed.json"), `${JSON.stringify(evidence, null, 2)}\n`);
for (const r of results) console.log(r.algorithm, r.publicKeyBytes, r.signatureBytes, JSON.stringify(r.keyGeneration), JSON.stringify(r.signing), JSON.stringify(r.verification));
console.log(crossCheck);
