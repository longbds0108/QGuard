/**
 * Runs migration, key rotation and recovery with the same code the app uses,
 * and writes what happened as evidence.
 *
 *   npx tsx scripts/demo.mts local
 *   QGUARD_PASSWORD_FILE=<file> npx tsx scripts/demo.mts testnet <keystore> [folder]
 *
 * Evidence goes to evidence/, or to evidence/<folder> so an earlier run is kept.
 *
 * Testnet runs spend about 0.1 test QMS from the keystore account. All other keys
 * are made for the run, stay in memory and are never written anywhere.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  createWalletClient, formatEther, http, parseEther, parseUnits,
  type Address, type BaseError, type ContractFunctionRevertedError, type Hex, type TransactionReceipt,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { accountAbi, factoryAbi, testTokenAbi } from "../apps/web/lib/qguard/abi";
import { readAccount } from "../apps/web/lib/qguard/account";
import { createReader, qmsTestnet } from "../apps/web/lib/qguard/chain";
import { checkNetwork, isLive, type Deployment, type LiveDeployment } from "../apps/web/lib/qguard/deployment";
import { qmsscan, rpcExplorer } from "../apps/web/lib/qguard/explorer";
import { observeTx } from "../apps/web/lib/qguard/finality";
import { buildPlan, nextStep, prepareStep, quoteFees, reconcileStep, verifyStep, type MigrationPlan } from "../apps/web/lib/qguard/migration";
import { buildReport } from "../apps/web/lib/qguard/report";
import { scanAccount } from "../apps/web/lib/qguard/scanner";
import * as typed from "../apps/web/lib/qguard/typed-data";
import { startChain } from "../apps/web/test/chain";

const root = resolve(import.meta.dirname, "..");
const [target, keystore, folder = ""] = process.argv.slice(2);
const local = target === "local";
if (!local && !(target === "testnet" && keystore)) throw new Error("Usage: demo.mts local | testnet <keystore>");

const chain = local ? await startChain(8581, ["--block-time", "1"]) : null;
const rpc = chain?.rpc ?? process.env.QMS_RPC_URL ?? "https://rpc.testnet.qms.finance";
const reader = createReader(rpc);
const manifest = chain?.deployment ?? (JSON.parse(readFileSync(join(root, "deployments/19480.json"), "utf8")) as Deployment);
if (!isLive(manifest)) throw new Error("QGuard is not deployed on this network. Run scripts/deploy.sh first.");
const d: LiveDeployment = manifest;
const explorer = local ? rpcExplorer(reader) : qmsscan;
if (!/^[\w-]*$/.test(folder)) throw new Error("The folder may only contain letters, digits, - and _");
const out = join(root, local ? "evidence/local" : "evidence", folder);
mkdirSync(out, { recursive: true });

type Key = ReturnType<typeof privateKeyToAccount>;
const newKey = () => privateKeyToAccount(generatePrivateKey());
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const say = (text: string) => console.log(`${new Date().toISOString()}  ${text}`);

// ------------------------------------------------------------------- sending

const finality: string[] = ["label,hash,block,sent_at,mined_seen_after_s,finalized_seen_after_s"];
const sent: { label: string; hash: Hex; block: string; gasUsed: string; feeWei: string; status: string }[] = [];

/** Waits for finality, not only for a receipt. */
async function settle(label: string, hash: Hex): Promise<TransactionReceipt> {
  const start = Date.now();
  let minedAt: number | null = null;
  for (;;) {
    const seen = await observeTx(reader, hash);
    if (seen.receipt && minedAt === null) minedAt = Date.now();
    if (seen.state === "FINALIZED_SUCCESS" || seen.state === "FINALIZED_REVERTED") {
      const { blockNumber, gasUsed, effectiveGasPrice, status } = seen.receipt!;
      finality.push([label, hash, blockNumber, new Date(start).toISOString(), ((minedAt! - start) / 1000).toFixed(1), ((Date.now() - start) / 1000).toFixed(1)].join(","));
      sent.push({ label, hash, block: `${blockNumber}`, gasUsed: `${gasUsed}`, feeWei: `${gasUsed * effectiveGasPrice}`, status });
      say(`${label}: ${status}, final in block ${blockNumber}, ${hash}`);
      if (status !== "success") throw new Error(`${label} reverted`);
      return seen.receipt!;
    }
    if (Date.now() - start > 10 * 60_000) throw new Error(`${label} is not final after 10 minutes (${seen.state}). ${seen.detail}`);
    await sleep(local ? 300 : 2_000);
  }
}
const walletOf = (account: Key) => createWalletClient({ account, chain: qmsTestnet, transport: http(rpc) });
async function send(label: string, key: Key, request: { to: Address; data?: Hex; value?: bigint }) {
  const fees = await quoteFees(reader);
  return settle(label, await walletOf(key).sendTransaction({ ...request, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas }));
}
async function write(label: string, key: Key, call: { address: Address; abi: readonly unknown[]; functionName: string; args: readonly unknown[] }) {
  const fees = await quoteFees(reader);
  return settle(label, await walletOf(key).writeContract({ ...call, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas } as never));
}
/** Asks the contract without sending. Returns the name of its error, or null if it would accept. */
async function refusal(from: Address, call: { address: Address; functionName: string; args: readonly unknown[] }): Promise<string | null> {
  try {
    await reader.simulateContract({ ...call, abi: accountAbi, account: from } as never);
    return null;
  } catch (error) {
    // Compared by name: the shared modules load their own copy of viem's classes.
    const reverted = (error as BaseError).walk?.((e) => (e as Error).name === "ContractFunctionRevertedError") as ContractFunctionRevertedError | null;
    if (reverted?.data) return reverted.data.errorName;
    throw error;
  }
}
function must(condition: unknown, text: string): asserts condition {
  if (!condition) throw new Error(`Check failed: ${text}`);
  say(`ok: ${text}`);
}

// --------------------------------------------------------------------- setup

const cast = existsIn(".foundry/bin/cast");
function existsIn(path: string) {
  try {
    execFileSync(join(homedir(), path), ["--version"], { stdio: "ignore" });
    return join(homedir(), path);
  } catch {
    return "cast";
  }
}
/** The keystore key never enters this process; cast signs with it. */
const signer = local ? [] : ["--account", keystore, ...(process.env.QGUARD_PASSWORD_FILE ? ["--password-file", process.env.QGUARD_PASSWORD_FILE] : [])];
const funder = local ? null : (execFileSync(cast, ["wallet", "address", ...signer], { encoding: "utf8" }).trim() as Address);
async function fund(label: string, to: Address, amount: string) {
  if (chain) return chain.client.setBalance({ address: to, value: parseEther(amount) });
  const hash = execFileSync(cast, ["send", to, "--value", `${amount}ether`, "--rpc-url", rpc, ...signer, "--async"], { encoding: "utf8" }).trim() as Hex;
  await settle(label, hash);
}

try {
  const check = await checkNetwork(reader, d);
  must(check.status === "ok", "chain, genesis and contract code match the manifest");
  const environment = {
    network: local ? "local anvil with chain ID 19480. Not QMS Testnet." : "QMS Testnet", rpc: local ? "local" : rpc,
    chainId: d.chainId, genesisHash: d.genesisHash, instanceId: d.instanceId,
    commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    client: await reader.request({ method: "web3_clientVersion" } as never), startedAt: new Date().toISOString(),
  };
  const save = (name: string, value: object) =>
    writeFileSync(join(out, name), `${JSON.stringify({ environment, ...value }, (_, v) => (typeof v === "bigint" ? `${v}` : v), 2)}\n`);

  const [source, key1, key2, key3, g1, g2, g3, spender] = Array.from({ length: 8 }, newKey);
  await fund("fund source", source.address, "0.08");
  await fund("fund guardian 1", g1.address, "0.005");
  await fund("fund guardian 2", g2.address, "0.005");

  // ------------------------------------------------------------- migration
  const [qta, qtb] = d.testTokens;
  await write("mint QTA", source, { address: qta.address, abi: testTokenAbi, functionName: "mint", args: [parseUnits("100", qta.decimals)] });
  await write("mint QTB", source, { address: qtb.address, abi: testTokenAbi, functionName: "mint", args: [parseUnits("100", qtb.decimals)] });
  // Left open on purpose: the report must name it.
  await write("approve QTA spender", source, { address: qta.address, abi: testTokenAbi, functionName: "approve", args: [spender.address, 5n] });

  const recoveryDelay = 600n;
  const config = {
    validator: d.contracts.ecdsaValidator.address, validatorConfig: typed.signerConfig(key1.address),
    guardians: [g1.address, g2.address, g3.address], guardianThreshold: 2n, recoveryDelay,
  };
  const salt = generatePrivateKey();
  const account = await reader.readContract({ address: d.contracts.factory.address, abi: factoryAbi, functionName: "predictAddress", args: [config, salt] });
  await write("create account", source, { address: d.contracts.factory.address, abi: factoryAbi, functionName: "createAccount", args: [config, salt] });
  const created = await readAccount(reader, d, account);
  must(created?.signer === key1.address && created.keyEpoch === 1n, "account exists at the predicted address with the chosen key");

  let { plan }: { plan: MigrationPlan } = await buildPlan({
    reader, deployment: d, source: source.address, destination: account,
    assets: [
      { asset: { kind: "erc20", token: qta.address, symbol: qta.symbol, decimals: qta.decimals }, amount: "max" },
      { asset: { kind: "erc20", token: qtb.address, symbol: qtb.symbol, decimals: qtb.decimals }, amount: parseUnits("25.5", qtb.decimals) },
      { asset: { kind: "native", token: null, symbol: "QMS", decimals: 18 }, amount: parseEther("0.03") },
    ],
  });
  for (let step = nextStep(plan); step; step = nextStep(plan)) {
    const current = step;
    const ready = await prepareStep(reader, d, plan, current);
    if (!ready.ok) throw new Error(ready.reason);
    const { maxFeePerGas, maxPriorityFeePerGas } = ready.fees;
    const txHash = await walletOf(source).sendTransaction({ ...ready.request, gas: ready.gas, nonce: ready.nonce, maxFeePerGas, maxPriorityFeePerGas });
    await settle(`migrate ${current.asset.symbol}`, txHash);
    const submitted = { ...current, txHash, nonce: ready.nonce, status: "submitted" as const };
    const { step: seen, observation } = await reconcileStep(reader, plan, submitted);
    const verification = await verifyStep(reader, plan, seen, observation);
    must(verification.verdict === "verified", `${current.asset.symbol} arrived and is verified`);
    plan = { ...plan, steps: plan.steps.map((s) => (s.id === current.id ? { ...seen, status: "verified" as const, detail: verification.reason } : s)) };
  }
  const observations: Record<string, Awaited<ReturnType<typeof observeTx>>> = {};
  const verifications = [];
  for (const step of plan.steps) {
    observations[step.id] = await observeTx(reader, step.txHash!);
    verifications.push(await verifyStep(reader, plan, step, observations[step.id]));
  }
  // QMSScan needs a moment to index the approval.
  if (!local) await sleep(15_000);
  const scan = await scanAccount({ reader, explorer, deployment: d, address: source.address });
  const report = buildReport({ plan, observations, verifications, account: await readAccount(reader, d, account), approvals: scan.approvals, coverage: scan.coverage, rpcUrl: rpc });
  must(report.status === "VERIFIED", "migration report is VERIFIED");
  must(report.remainingKnownApprovals?.some((a) => a.spender === spender.address), "report names the approval left on the source");
  save("migration-case-01.json", { report, plan });

  // -------------------------------------------------------------- rotation
  const context = async (): Promise<typed.SigningContext> => {
    const state = (await readAccount(reader, d, account))!;
    const { timestamp } = await reader.getBlock();
    return { account, chainId: d.chainId, instanceId: d.instanceId, nonce: state.nonce, keyEpoch: state.keyEpoch, deadline: timestamp + 86_400n };
  };
  const authOf = ({ nonce, keyEpoch, deadline }: typed.SigningContext) => ({ nonce, keyEpoch, deadline });
  const call = { target: source.address, value: parseEther("0.001"), data: "0x" as Hex };
  /** Every owner operation, signed by one key, and what the contract answers. */
  const tryKey = async (key: Key, c: typed.SigningContext) => {
    const other = { newValidator: d.contracts.ecdsaValidator.address, newConfig: typed.signerConfig(spender.address) };
    const ask = (functionName: string, args: readonly unknown[]) => refusal(source.address, { address: account, functionName, args });
    const { domain, types, message } = typed.signedCall(c, call);
    const { nonce, keyEpoch, deadline, instanceId } = message;
    const batch = {
      domain, primaryType: "SignedBatch",
      types: {
        SignedBatch: [{ name: "calls", type: "Call[]" }, ...types.SignedCall.slice(3)],
        Call: types.SignedCall.slice(0, 3),
      },
      message: { calls: [call], nonce, keyEpoch, deadline, instanceId },
    } as const;
    return {
      executeSigned: await ask("executeSigned", [{ ...call, ...authOf(c) }, await key.signTypedData(typed.signedCall(c, call))]),
      executeBatchSigned: await ask("executeBatchSigned", [[call], authOf(c), await key.signTypedData(batch)]),
      rotateValidator: await ask("rotateValidator", [other.newValidator, other.newConfig, authOf(c), await key.signTypedData(typed.rotateValidator(c, other)), await spender.signTypedData(typed.keyPossession(c, other))]),
      updateGuardians: await ask("updateGuardians", [config.guardians, 2n, authOf(c), await key.signTypedData(typed.updateGuardians(c, { guardians: config.guardians, threshold: 2n }))]),
      setFrozen: await ask("setFrozen", [true, authOf(c), await key.signTypedData(typed.setFrozen(c, true))]),
    };
  };

  const c1 = await context();
  const signedBefore = await key1.signTypedData(typed.signedCall(c1, call));
  must((await refusal(source.address, { address: account, functionName: "executeSigned", args: [{ ...call, ...authOf(c1) }, signedBefore] })) === null, "a call signed by key 1 is valid before rotation");
  const balance = () => reader.getBalance({ address: account });
  const before = { state: await readAccount(reader, d, account), nativeBalance: await balance() };
  const next = { newValidator: d.contracts.ecdsaValidator.address, newConfig: typed.signerConfig(key2.address) };
  const rotated = await write("rotate key", source, {
    address: account, abi: accountAbi, functionName: "rotateValidator",
    args: [next.newValidator, next.newConfig, authOf(c1), await key1.signTypedData(typed.rotateValidator(c1, next)), await key2.signTypedData(typed.keyPossession(c1, next))],
  });
  const after = { state: await readAccount(reader, d, account), nativeBalance: await balance() };
  must(after.state!.signer === key2.address && after.state!.keyEpoch === 2n, "same address, key 2, epoch 2");
  must(after.nativeBalance === before.nativeBalance, "balance unchanged by rotation");
  const oldSignature = await refusal(source.address, { address: account, functionName: "executeSigned", args: [{ ...call, ...authOf(c1) }, signedBefore] });
  must(oldSignature !== null, `the signature made before rotation is refused (${oldSignature})`);
  const oldKey = await tryKey(key1, await context());
  must(Object.values(oldKey).every((answer) => answer !== null), `key 1 is refused everywhere: ${JSON.stringify(oldKey)}`);
  const c2 = await context();
  const currentKey = await tryKey(key2, c2);
  must(Object.values(currentKey).every((answer) => answer === null), "key 2 is accepted for every operation");
  const spent = await write("execute with new key", source, {
    address: account, abi: accountAbi, functionName: "executeSigned", args: [{ ...call, ...authOf(c2) }, await key2.signTypedData(typed.signedCall(c2, call))],
  });
  save("rotation-case-01.json", {
    note: "ECDSA to ECDSA. This shows a key can be replaced, not that the account is quantum-resistant. Refusals come from eth_call and were not broadcast.",
    account, before, after, rotationTx: rotated.transactionHash, newKeyTx: spent.transactionHash,
    signatureFromBeforeRotation: oldSignature, freshSignaturesByOldKey: oldKey,
  });

  // -------------------------------------------------------------- recovery
  const c3 = await context();
  const frozen = await write("freeze", source, { address: account, abi: accountAbi, functionName: "setFrozen", args: [true, authOf(c3), await key2.signTypedData(typed.setFrozen(c3, true))] });
  const c4 = await context();
  const whileFrozen = await refusal(source.address, { address: account, functionName: "executeSigned", args: [{ ...call, ...authOf(c4) }, await key2.signTypedData(typed.signedCall(c4, call))] });
  must(whileFrozen === "AccountFrozen", "a transfer is refused while frozen");
  const outsider = await refusal(source.address, { address: account, functionName: "proposeRecovery", args: [next.newValidator, typed.signerConfig(key3.address), c4.deadline] });
  must(outsider === "NotGuardian", "someone who is not a guardian cannot propose");
  const proposed = await write("propose recovery", g1, { address: account, abi: accountAbi, functionName: "proposeRecovery", args: [next.newValidator, typed.signerConfig(key3.address), c4.deadline] });
  const [event] = await reader.getContractEvents({ address: account, abi: accountAbi, eventName: "RecoveryProposed", blockHash: proposed.blockHash });
  const proposalId = event.args.proposalId!;
  const carryOut = { address: account, functionName: "executeRecovery", args: [proposalId] };
  const early = await refusal(source.address, carryOut);
  must(early === "NotScheduled", "one approval is not enough");
  const twice = await refusal(g1.address, { address: account, functionName: "approveRecovery", args: [proposalId] });
  must(twice === "AlreadyVoted", "a guardian cannot approve twice");
  const approved = await write("approve recovery", g2, { address: account, abi: accountAbi, functionName: "approveRecovery", args: [proposalId] });
  const { executeAfter } = await reader.readContract({ address: account, abi: accountAbi, functionName: "recoveryProposal", args: [proposalId] });
  const inDelay = await refusal(source.address, carryOut);
  must(inDelay === "DelayNotElapsed", "recovery is refused during the delay");
  say(`waiting for the ${recoveryDelay} second delay${local ? " (skipped by moving the local clock)" : ""}`);
  if (chain) await chain.client.increaseTime({ seconds: Number(recoveryDelay) + 1 });
  // Chain time decides, not this computer's clock and not a block count.
  while ((await reader.getBlock({ blockTag: "latest" })).timestamp < executeAfter) await sleep(local ? 300 : 10_000);
  const recovered = await write("execute recovery", source, { address: account, abi: accountAbi, functionName: "executeRecovery", args: [proposalId] });
  const final = (await readAccount(reader, d, account))!;
  must(final.signer === key3.address && final.keyEpoch === 3n && final.address === account, "same address, key 3, epoch 3");
  const again = await refusal(source.address, carryOut);
  must(again !== null, `the proposal cannot run twice (${again})`);
  const replaced = await tryKey(key2, await context());
  must(Object.values(replaced).every((answer) => answer !== null), `key 2 is refused everywhere: ${JSON.stringify(replaced)}`);
  const c5 = await context();
  const unfrozen = await write("unfreeze with recovered key", source, { address: account, abi: accountAbi, functionName: "setFrozen", args: [false, authOf(c5), await key3.signTypedData(typed.setFrozen(c5, false))] });
  save("recovery-case-01.json", {
    note: `${local ? "The delay was skipped by moving the clock of the local chain. " : ""}Refusals come from eth_call and were not broadcast.`,
    account, proposalId, recoveryDelaySeconds: recoveryDelay, executeAfter,
    transactions: { freeze: frozen.transactionHash, propose: proposed.transactionHash, approve: approved.transactionHash, execute: recovered.transactionHash, unfreeze: unfrozen.transactionHash },
    executedAtChainTime: (await reader.getBlock({ blockNumber: recovered.blockNumber })).timestamp,
    refusals: { transferWhileFrozen: whileFrozen, proposalByOutsider: outsider, executeBelowThreshold: early, secondApprovalBySameGuardian: twice, executeDuringDelay: inDelay, executeTwice: again, replacedKey: replaced },
    final,
  });

  // --------------------------------------------------------------- cleanup
  if (funder) {
    const c6 = await context();
    const rest = { target: funder, value: await balance(), data: "0x" as Hex };
    await write("return account balance", source, { address: account, abi: accountAbi, functionName: "executeSigned", args: [{ ...rest, ...authOf(c6) }, await key3.signTypedData(typed.signedCall(c6, rest))] });
    const left = await reader.getBalance({ address: source.address });
    const keep = parseEther("0.0005");
    if (left > keep) await send("return source balance", source, { to: funder, value: left - keep });
  }
  writeFileSync(join(out, "finality-observations.csv"), `${finality.join("\n")}\n`);
  save("transactions.json", { transactions: sent });
  const total = sent.reduce((sum, { feeWei }) => sum + BigInt(feeWei), 0n);
  say(`done: ${sent.length} transactions, ${formatEther(total)} QMS in fees, evidence in ${out.slice(root.length + 1)}`);
} finally {
  chain?.stop();
}
