/**
 * Tries Recovery V2 the way a user would, and a move from version 1 to it.
 *
 *   npx tsx scripts/rehearse-v2.mts fork                deploys to a copy of QMS Testnet on this computer
 *   npx tsx scripts/rehearse-v2.mts check               after a deployment: compares it with this code, read-only
 *   npx tsx scripts/rehearse-v2.mts smoke               after a deployment: the same steps against a copy, sends nothing
 *   npx tsx scripts/rehearse-v2.mts testnet <keystore>  after a deployment: for real, with test QMS
 *
 * `fork` and `smoke` use the real version 1 contracts and test tokens, as they are on
 * the testnet at that moment. `testnet` needs the owner's approval of this commit in
 * QGUARD_V2_APPROVED_COMMIT and a clean tree, like deploy-v2.sh.
 *
 * All keys but the keystore's are made for the run, stay in memory and are never written.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createTestClient, createWalletClient, encodeAbiParameters, encodeFunctionData, formatEther, http, parseEther, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  checkNetwork, createReader, createRecoveryClient, destinationProblems, factoryAbi, factoryAbiV2, identifyAccount, isLive, isRecoveryDeployment, operations,
  qmsTestnet, QGuardError, quoteFees, recoveryOperations, rpcExplorer, testTokenAbi, toQGuardError, typedData, type Deployment, type Operation,
  type PlanAsset, type RecoveryAccountSetup, type TransactionRequest,
} from "../packages/sdk/src/index";

const root = resolve(import.meta.dirname, "..");
const [mode, keystore] = process.argv.slice(2);
if (!["fork", "check", "smoke", "testnet"].includes(mode) || (mode === "testnet" && !keystore)) {
  throw new Error("Usage: rehearse-v2.mts fork | check | smoke | testnet <keystore>");
}
const PUBLIC_RPC = process.env.QMS_RPC_URL ?? "https://rpc.testnet.qms.finance";
const manifestPath = join(root, "deployments/19480-v2.json");
const readManifest = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Deployment;
const say = (text: string) => console.log(`${new Date().toISOString()}  ${text}`);
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
function expect(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Error(`FAILED: ${what}`);
  checks.push(what);
  say(`ok  ${what}`);
}
const checks: string[] = [];

const v1 = readManifest(join(root, "deployments/19480.json"));
if (!isLive(v1)) throw new Error("Version 1 is not deployed.");
const legacy = v1;
if (mode === "testnet") {
  if (process.env.QGUARD_V2_APPROVED_COMMIT !== git("rev-parse", "HEAD")) throw new Error("Not approved: QGUARD_V2_APPROVED_COMMIT has to name the current commit.");
  if (git("status", "--porcelain")) throw new Error("The tree has changes, so this is not the approved commit.");
}

// ---------------------------------------------------------------------- chain

const onCopy = mode === "fork" || mode === "smoke";
const port = 8591;
const copy = onCopy ? spawn("anvil", ["--fork-url", PUBLIC_RPC, "--port", `${port}`, "--silent", "--slots-in-an-epoch", "1"], {
  env: { ...process.env, PATH: `${join(homedir(), ".foundry/bin")}:${process.env.PATH}` }, stdio: "ignore",
}) : null;
let copyEnded = false;
copy?.once("exit", () => (copyEnded = true));
const rpc = onCopy ? `http://127.0.0.1:${port}` : PUBLIC_RPC;
const test = createTestClient({ mode: "anvil", transport: http(rpc) });
const reader = createReader(rpc);

try {
  for (let i = 0; onCopy; i++) {
    if (copyEnded) throw new Error(`anvil stopped. Is something else using port ${port}?`);
    if (await reader.getChainId().catch(() => null) !== null) break;
    if (i > 100) throw new Error("The copy of the testnet did not start.");
    await new Promise((done) => setTimeout(done, 200));
  }
  const forkedAt = onCopy ? await reader.getBlockNumber() : null;
  let manifest: Deployment;
  if (mode === "fork") {
    const folder = mkdtempSync(join(tmpdir(), "qguard-"));
    const path = join(folder, "v2.json");
    try {
      execFileSync(join(root, "scripts/deploy-v2.sh"), ["local"], {
        env: { ...process.env, PATH: `${join(homedir(), ".foundry/bin")}:${process.env.PATH}`, QGUARD_LOCAL_RPC: rpc, QGUARD_LOCAL_MANIFEST: join(root, "deployments/19480.json"), QGUARD_LOCAL_MANIFEST_V2: path },
        stdio: ["ignore", "ignore", "inherit"],
      });
      manifest = readManifest(path);
    } finally {
      rmSync(folder, { recursive: true });
    }
  } else {
    manifest = readManifest(manifestPath);
  }
  if (!isRecoveryDeployment(manifest)) throw new Error("There is no manifest of a deployed version 2.");
  const d = manifest;
  await compareWithCode();
  if (mode === "check") await reachable();
  else await tryEverything(forkedAt);

  // ------------------------------------------------------------- the contracts

  /** The creation code on chain is the one this tree compiles to, with the arguments of the manifest. */
  async function compareWithCode() {
    expect((await checkNetwork(reader, d)).status === "ok", "network, genesis and the code of all three contracts match the manifest");
    expect(d.contracts.ecdsaValidator.address === legacy.contracts.ecdsaValidator.address, "the validator is the one of version 1");
    const artifact = JSON.parse(readFileSync(join(root, "contracts/out/AccountFactoryV2.sol/AccountFactoryV2.json"), "utf8")) as { bytecode: { object: Hex } };
    const args = encodeAbiParameters([{ type: "bytes32" }, { type: "address" }], [d.instanceId, d.contracts.ecdsaValidator.address]);
    const creation = await reader.getTransaction({ hash: d.contracts.factory.txHash as Hex });
    expect(creation.to === null && creation.input === `${artifact.bytecode.object}${args.slice(2)}`, "the factory was created with exactly the code of this tree");
    const made = await reader.getTransactionReceipt({ hash: d.contracts.factory.txHash as Hex });
    expect(made.status === "success" && made.contractAddress?.toLowerCase() === d.contracts.factory.address.toLowerCase(), "that transaction made the factory in the manifest");
    expect(d.instanceId !== legacy.instanceId, "the instance ID differs from version 1");
    const self = await identifyAccount(reader, [legacy, d], d.contracts.implementation.address);
    expect(self.status !== "recognized", "the implementation itself is not a usable account");
  }

  async function reachable() {
    const [a, b, ...g] = Array.from({ length: 5 }, () => privateKeyToAccount(generatePrivateKey()).address);
    const setup = { signer: a, vetoKey: b, guardians: g, threshold: 2n, recoveryDelay: 600n, lossRecoveryDelay: 0n };
    const { request } = await reader.simulateContract({
      address: d.contracts.factory.address, abi: factoryAbiV2, functionName: "createAccount", args: [recoveryOperations.accountConfig(d, setup), generatePrivateKey()], account: a,
    });
    expect(Boolean(request), "creating an account succeeds in a simulation. Nothing was sent.");
  }

  // ------------------------------------------------------------------ the flows

  async function tryEverything(forkedAt: bigint | null) {
    type Key = ReturnType<typeof privateKeyToAccount>;
    const gas: Record<string, string> = {};
    const hashes: Record<string, Hex> = {};
    const [relayer, owner, veto, g1, g2, g3, oldOwner, newOwner] = Array.from({ length: 8 }, () => privateKeyToAccount(generatePrivateKey()));
    const payers = [relayer, veto, g1, g2];
    const client = createRecoveryClient({ deployment: d, legacy, reader, explorer: rpcExplorer(reader) });
    const walletOf = (account: Key) => createWalletClient({ account, chain: qmsTestnet, transport: http(rpc) });

    const send = async (label: string, key: Key, request: Partial<TransactionRequest> & { to: Address }) => {
      const fees = await quoteFees(reader);
      const estimate = await reader.estimateGas({ account: key.address, ...request });
      const hash = await walletOf(key).sendTransaction({
        ...request, gas: (estimate * 6n) / 5n, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
      });
      if (onCopy) {
        await reader.waitForTransactionReceipt({ hash, pollingInterval: 100 });
        await test.mine({ blocks: 3 });
      }
      const seen = await client.waitForFinality(hash);
      if (seen.state !== "FINALIZED_SUCCESS") throw new Error(`${label}: ${seen.state}. ${seen.detail}`);
      gas[label] = seen.receipt!.gasUsed.toString();
      hashes[label] = hash;
      say(`${label}: final, ${gas[label]} gas`);
      return seen.receipt!;
    };
    /** Checks the signatures and simulates first, like an integrator should. */
    const run = async (label: string, operation: Operation, sender: Key, ...signers: Key[]) => {
      const signatures = await Promise.all(operation.signatures.map((wanted) => signers.find(({ address }) => address === wanted.by)!.signTypedData(wanted.typedData as never)));
      const { to, data, value } = await client.simulate(operation, sender.address, signatures);
      return send(label, sender, { to, data, value });
    };
    const refused = async (what: string, name: string, call: () => Promise<unknown>) => {
      const error = await call().then(() => null, toQGuardError);
      expect(error instanceof QGuardError && error.contractError === name, `${what} (${error?.contractError ?? error?.code ?? "accepted"})`);
    };

    if (onCopy) for (const { address } of payers) await test.setBalance({ address, value: parseEther("1") });
    else {
      const password = process.env.QGUARD_PASSWORD_FILE;
      const key = execFileSync("cast", ["wallet", "decrypt-keystore", keystore, ...(password ? ["--unsafe-password", readFileSync(password, "utf8").trim()] : [])], { encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] });
      const funder = privateKeyToAccount(/0x[0-9a-f]{64}/i.exec(key)![0] as Hex);
      for (const { address } of payers) await send(`fund ${address}`, funder, { to: address, value: parseEther("0.03") });
    }

    // A version 1 account, made by the real factory, with three kinds of assets.
    const config = {
      validator: legacy.contracts.ecdsaValidator.address, validatorConfig: typedData.signerConfig(oldOwner.address),
      guardians: [g1.address, g2.address, g3.address], guardianThreshold: 2n, recoveryDelay: 600n,
    };
    const salt = generatePrivateKey();
    const factory = { address: legacy.contracts.factory.address, abi: factoryAbi, args: [config, salt] } as const;
    const source = await reader.readContract({ ...factory, functionName: "predictAddress" });
    const { request: create } = await reader.simulateContract({ ...factory, functionName: "createAccount", account: relayer });
    await send("version 1: create account", relayer, { to: create.address, data: operations.createAccount(legacy, source, { signer: oldOwner.address, guardians: config.guardians, threshold: 2n, recoveryDelay: 600n }, salt, generatePrivateKey()).toTransaction(["0x"]).data });
    const assets: { asset: PlanAsset; amount: "max" }[] = [{ asset: { kind: "native", token: null, symbol: "QMS", decimals: 18 }, amount: "max" }];
    for (const token of legacy.testTokens) {
      const amount = 5n * 10n ** BigInt(token.decimals);
      for (const [functionName, args] of [["mint", [amount]], ["transfer", [source, amount]]] as const) {
        await write(`${functionName} ${token.symbol}`, token.address, functionName, args);
      }
      assets.push({ asset: { kind: "erc20", token: token.address, symbol: token.symbol, decimals: token.decimals }, amount: "max" });
    }
    async function write(label: string, address: Address, functionName: string, args: readonly unknown[]) {
      await send(label, relayer, { to: address, data: encodeFunctionData({ abi: testTokenAbi, functionName, args } as never) });
    }
    await send("fund the version 1 account", relayer, { to: source, value: parseEther("0.001") });

    // The version 2 account, compared with what was chosen.
    const setup: RecoveryAccountSetup = {
      signer: owner.address, vetoKey: veto.address, guardians: [g1.address, g2.address, g3.address], threshold: 2n, recoveryDelay: 600n, lossRecoveryDelay: 0n,
    };
    const creation = await client.buildAccount(setup);
    await run("create account", creation, relayer, owner, veto);
    const account = creation.account;
    expect(destinationProblems(await client.getAccount(account), setup).length === 0, "the new account is what was chosen");

    // The move.
    const { move } = await client.planMove({ source, destination: account, wanted: setup, assets });
    let now = move;
    for (let next = (await client.resumeMove(now)).next; next; ) {
      await run(`move batch ${next.nonce}`, await client.buildMoveBatch(now), relayer, oldOwner);
      ({ move: now, next } = await client.resumeMove(now));
    }
    const { report } = await client.reportMove(now);
    expect(report.status === "VERIFIED" && report.missing.length === 0, "the move from version 1 is verified, nothing is missing");
    expect(report.balances!.every(({ source: left, destination }) => left === "0" && destination !== "0"), "the old account is empty, the new one holds everything");

    // One party alone gets nowhere.
    const state = await client.getAccount(account);
    const change = { guardians: [g1.address, g2.address, newOwner.address], threshold: 2n, vetoKey: veto.address };
    const policy = await client.buildPolicyChange(account, change);
    await refused("the owner key alone cannot change guardians", "NotGuardian", () => run("", policy, relayer, owner));
    await refused("a stranger cannot start a recovery", "NotGuardian", () => run("", recoveryOperations.proposeRecovery(d, account, newOwner.address, BigInt(Math.floor(Date.now() / 1000)) + 86_400n * 2n), relayer));

    // Freeze and recover.
    await run("freeze by owner", await client.buildFreeze(account, true), relayer, owner);
    await run("unfreeze by owner", await client.buildFreeze(account, false), relayer, owner);
    await run("policy: owner and veto key", policy, veto, owner);
    expect((await client.getAccount(account)).guardianSetVersion === state.guardianSetVersion + 1n, "owner and veto key together replaced a guardian");
    await run("policy: back again", await client.buildPolicyChange(account, { guardians: setup.guardians }), veto, owner);
    await run("recovery: propose", await client.buildRecoveryRequest(account, newOwner.address), g1);
    const id = (await client.getRecoveryRequests(account))[0].id;
    await run("recovery: approve and freeze", recoveryOperations.approveRecovery(account, id), g2);
    expect((await client.getAccount(account)).freeze === "guardians", "the account froze when guardians agreed");
    await refused("it cannot be finalized without the veto key", "NotScheduled", () => run("", recoveryOperations.executeRecovery(account, id), relayer));
    await run("recovery: confirm", recoveryOperations.confirmRecovery(account, id), veto);
    await refused("it cannot be finalized before the delay is over", "DelayNotElapsed", () => run("", recoveryOperations.executeRecovery(account, id), relayer));
    if (onCopy) await test.increaseTime({ seconds: 601 }).then(() => test.mine({ blocks: 1 }));
    else {
      say("waiting for the recovery delay of 10 minutes");
      while ((await client.getRecoveryRequests(account))[0].status !== "ready") await new Promise((done) => setTimeout(done, 15_000));
    }
    await run("recovery: execute", recoveryOperations.executeRecovery(account, id), relayer);
    const after = await client.getAccount(account);
    expect(after.signer === newOwner.address && after.freeze === "owner", "the new key is in force, and the account is still frozen");
    await run("unfreeze by the new owner", await client.buildFreeze(account, false), relayer, newOwner);

    const deployGas = (await reader.getTransactionReceipt({ hash: d.contracts.factory.txHash as Hex })).gasUsed;
    // Always from the real network: the copy has no other traffic.
    const live = createReader(PUBLIC_RPC);
    const fees = await quoteFees(live);
    const block = await live.getBlock({ blockTag: "latest" });
    const result = {
      kind: `recovery-v2-${mode}`, createdAt: new Date().toISOString(), commit: git("describe", "--always", "--dirty", "--abbrev=40"),
      where: onCopy ? `A copy of QMS Testnet on this computer, taken at block ${forkedAt}. Nothing was sent to QMS Testnet.` : "QMS Testnet",
      checks, contracts: d.contracts.factory.address, deployment: {
        gasUsed: deployGas.toString(), blockGasLimit: block.gasLimit.toString(), maxFeePerGasNow: fees.maxFeePerGas.toString(),
        costAtMostNow: `${formatEther(deployGas * fees.maxFeePerGas)} QMS`,
      },
      gas, ...(onCopy ? {} : { transactions: hashes }),
    };
    const folder = join(root, "evidence/v0.4");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `rehearsal-${mode}.json`), `${JSON.stringify(result, null, 2)}\n`);
    say(`${checks.length} checks passed. Deployment: ${deployGas} gas, at most ${result.deployment.costAtMostNow} now.`);
  }
} finally {
  copy?.kill();
}
