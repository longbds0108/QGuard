/**
 * Asks QMS nodes whether something answers at the addresses that Ethereum drafts
 * propose for post-quantum signature checks. Read-only.
 *
 *   npx tsx scripts/probe-precompiles.mts
 *
 * A small probe contract, present only inside each call, calls the address and
 * measures the gas. The EVM treats every precompile as already used (EIP-2929), so
 * calling one costs 100 gas plus its price, and calling an empty address 2,600.
 * The address that receives the block's fees is warm too (EIP-3651). On QMS that is
 * 0x101, 0x102 or 0x103 in turn, so each address is asked at a block whose fees went elsewhere.
 * SHA-256 at 0x02 and P-256 at 0x100 are controls, and so is an empty address.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createPublicClient, decodeFunctionResult, encodeFunctionData, http, numberToHex, pad, type Abi, type Hex } from "viem";

const root = resolve(import.meta.dirname, "../../..");
const rpc = "https://rpc.testnet.qms.finance";
const qms = createPublicClient({ transport: http(rpc, { timeout: 20_000, retryCount: 2 }) });
const probe = "0x00000000000000000000000000000000009a5b0e";
const { abi, deployedBytecode } = JSON.parse(readFileSync(join(import.meta.dirname, "../out/GasProbe.sol/GasProbe.json"), "utf8")) as { abi: Abi; deployedBytecode: { object: Hex } };
const targets = [
  [0x02, "control: SHA-256"], [0x100, "control: P-256"], [0xdead01, "control: empty address"],
  ...Array.from({ length: 0x30 - 0x12 }, (_, i) => [0x12 + i, ""] as const), [0x101, ""], [0x102, ""], [0x103, ""],
] as const;
const drafts: Record<number, string> = { 0x12: "EIP-8355 ML-DSA-44", 0x13: "EIP-8355 ML-DSA-65", 0x14: "EIP-8355 ML-DSA-87", 0x25: "EIP-8051 ML-DSA-65", 0x26: "EIP-8051 ML-DSA-87" };
const head = await qms.getBlockNumber();
const blocks = await Promise.all(Array.from({ length: 20 }, (_, i) => qms.getBlock({ blockNumber: head - BigInt(i) })));
const results = [];
for (const [n, note] of targets) {
  const address = pad(numberToHex(n), { size: 20 });
  const block = blocks.find(({ miner }) => miner !== address)!;
  const call = encodeFunctionData({ abi, functionName: "measure", args: [address, `0x${"00".repeat(160)}`] });
  const [code, { data }] = await Promise.all([
    qms.getCode({ address }), qms.call({ to: probe, data: call, blockNumber: block.number, stateOverride: [{ address: probe, code: deployedBytecode.object }] }),
  ]);
  const [ok, returned, gas] = decodeFunctionResult({ abi, functionName: "measure", data: data! }) as [boolean, Hex, bigint];
  results.push({ address, block: `${block.number}`, draft: drafts[n] ?? null, note: note || null, code: code ?? "0x", ok, returned, gas: Number(gas) });
}
const empty = results.find(({ note }) => note === "control: empty address")!.gas;
const present = results.filter(({ code, ok, returned, gas }) => code !== "0x" || !ok || returned !== "0x" || gas !== empty);
if (present.filter(({ note }) => note).length !== 2) throw new Error("The controls did not behave as expected");
const answering = present.filter(({ note }) => !note);
const evidence = {
  environment: { network: "QMS Testnet", rpc, chainId: await qms.getChainId(), block: `${head}`, at: new Date().toISOString(), commit: execFileSync("git", ["describe", "--always", "--dirty"], { cwd: root, encoding: "utf8" }).trim() },
  input: "160 zero bytes", gasOfAnEmptyAddress: empty, somethingAnswersAt: answering.map(({ address }) => address), results,
};
console.log(JSON.stringify(results.map(({ address, returned, gas }) => [address.slice(-4), returned.slice(0, 12), gas])), "\nanswering:", answering.length);
writeFileSync(join(root, "evidence/pq-research/precompiles.json"), `${JSON.stringify(evidence, null, 2)}\n`);
