/**
 * Lets QMS Testnet nodes verify real post-quantum signatures, without a
 * transaction. The contracts exist only inside each eth_call (state override),
 * so nothing is deployed, no key of value is used and no gas is paid.
 *
 *   forge build && npx tsx scripts/on-qms.mts [runs]
 *
 * Writes evidence/pq-research/on-qms.json.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  concat, createPublicClient, createTestClient, createWalletClient, encodeAbiParameters, encodeFunctionData, decodeFunctionResult, http, keccak256,
  parseEther, type Abi, type Address, type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const here = resolve(import.meta.dirname, "..");
const root = resolve(here, "../..");
const runs = Number(process.argv[2] ?? 5);
const rpc = "https://rpc.testnet.qms.finance";
const local = "http://127.0.0.1:8591";
const foundry = join(homedir(), ".foundry/bin");
const anvil = spawn("anvil", ["--port", "8591", "--silent", "--gas-limit", "60000000"], { env: { ...process.env, PATH: `${foundry}:${process.env.PATH}` }, stdio: "ignore" });
const openssl = (...args: string[]) => execFileSync("node", [join(here, "scripts/sign.mjs"), ...args], { encoding: "utf8", maxBuffer: 1 << 20 }) as Hex;
const artifact = (name: string) => {
  const { abi, bytecode } = JSON.parse(readFileSync(join(here, `out/${name}.sol/${name}.json`), "utf8"));
  return { abi: abi as Abi, bytecode: bytecode.object as Hex };
};
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];

try {
  const deployer = privateKeyToAccount(generatePrivateKey());
  const chain = createPublicClient({ transport: http(local, { timeout: 60_000 }) });
  for (let i = 0; ; i++) {
    if (await chain.getChainId().catch(() => null)) break;
    if (i > 50) throw new Error("anvil did not start");
    await new Promise((done) => setTimeout(done, 100));
  }
  await createTestClient({ mode: "anvil", transport: http(local) }).setBalance({ address: deployer.address, value: parseEther("10") });
  const wallet = createWalletClient({ account: deployer, chain: null, transport: http(local, { timeout: 60_000 }) });
  const landed = async (hash: Hex) => (await chain.waitForTransactionReceipt({ hash })).contractAddress!;
  const deploy = (name: string, args: unknown[] = []) => wallet.deployContract({ ...artifact(name), args }).then(landed);

  const qms = createPublicClient({ transport: http(rpc, { timeout: 30_000, retryCount: 1 }) });
  const [chainId, head, genesis] = await Promise.all([qms.getChainId(), qms.getBlock(), qms.getBlock({ blockNumber: 0n })]);
  const probe = await deploy("GasProbe");
  const results = [];
  for (const { name, id, keyLength, signatureLength } of [
    { name: "ml-dsa-44", id: 0x0101n, keyLength: 1312n, signatureLength: 2420n },
    { name: "slh-dsa-sha2-128s", id: 0x0201n, keyLength: 32n, signatureLength: 7856n },
  ]) {
    const verifier = name === "ml-dsa-44" ? await deploy("MLDSAVerifier", [`0x${"00".repeat(20)}`]) : await deploy("SLHDSAVerifier");
    const hybrid = await deploy("HybridValidator", [verifier, id, keyLength, signatureLength]);
    const signer = privateKeyToAccount(generatePrivateKey());
    const key = openssl("key", name, "qms");
    const size = (Number(keyLength) + 1).toString(16).padStart(4, "0");
    const pointer = await landed(await wallet.sendTransaction({ data: concat([`0x61${size}80600a3d393df300`, key]) }));
    const config = encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "bytes32" }], [signer.address, pointer, keccak256(key)]);
    const digest = keccak256(`0x${Date.now().toString(16).padStart(16, "0")}`);
    const { abi } = artifact("HybridValidator");
    const message = (await chain.readContract({ address: hybrid, abi, functionName: "pqMessage", args: [digest, signer.address] })) as Hex;
    const classic = await signer.sign({ hash: digest });
    const pq = openssl("sign", name, "qms", message);
    const flipped = `${pq.slice(0, 2002)}${(parseInt(pq[2002], 16) ^ 1).toString(16)}${pq.slice(2003)}` as Hex;
    const codes = await Promise.all([probe, verifier, hybrid, pointer].map(async (address) => ({ address: address as Address, code: (await chain.getCode({ address }))! })));

    const cases = [];
    for (const [label, signature, expected] of [
      ["both signatures valid", concat([classic, pq]), true],
      ["ECDSA only", classic, false],
      ["post-quantum half with one bit changed", concat([classic, flipped]), false],
      ["ECDSA half of another key", concat([await privateKeyToAccount(generatePrivateKey()).sign({ hash: digest }), pq]), false],
    ] as const) {
      const data = encodeFunctionData({ abi, functionName: "isValidSignature", args: [config, digest, signature] });
      const took: number[] = [];
      let used = 0n;
      let failed = 0;
      for (let i = 0; i < runs; i++) {
        const start = performance.now();
        const answer = await qms.call({
          to: probe, data: encodeFunctionData({ abi: artifact("GasProbe").abi, functionName: "measure", args: [hybrid, data] }), stateOverride: codes,
        }).catch(() => null);
        if (!answer?.data) {
          failed++;
          continue;
        }
        took.push(performance.now() - start);
        const [ok, returned, gas] = decodeFunctionResult({ abi: artifact("GasProbe").abi, functionName: "measure", data: answer.data }) as [boolean, Hex, bigint];
        const accepted = ok && BigInt(returned) === 1n;
        if (!ok || accepted !== expected) throw new Error(`${name}, ${label}: expected ${expected}, got ${ok} ${returned}`);
        used = gas;
      }
      cases.push({ case: label, accepted: expected, gas: Number(used), runs, failed, milliseconds: took.length ? { median: Math.round(median(took)), max: Math.round(Math.max(...took)) } : null });
      console.log(name, label, expected ? "accepted" : "refused", used, "gas", took.length && Math.round(median(took)), "ms", failed, "failed");
    }
    results.push({ algorithm: name, publicKeyBytes: (key.length - 2) / 2, signatureBytes: (pq.length - 2) / 2, runtimeBytes: { verifier: (codes[1].code.length - 2) / 2, hybridValidator: (codes[2].code.length - 2) / 2 }, cases });
  }
  const evidence = {
    environment: {
      network: "QMS Testnet", rpc, chainId, genesisHash: genesis.hash, block: `${head.number}`, blockHash: head.hash, blockGasLimit: `${head.gasLimit}`,
      commit: execFileSync("git", ["describe", "--always", "--dirty"], { cwd: root, encoding: "utf8" }).trim(),
      signer: `OpenSSL ${process.versions.openssl} through Node ${process.version}`, at: new Date().toISOString(),
    },
    note: "eth_call with temporary code on QMS nodes. Nothing was deployed and no transaction was sent. Gas is for the validator call alone, without calldata.",
    results,
  };
  mkdirSync(join(root, "evidence/pq-research"), { recursive: true });
  writeFileSync(join(root, "evidence/pq-research/on-qms.json"), `${JSON.stringify(evidence, null, 2)}\n`);
} finally {
  anvil.kill();
}
