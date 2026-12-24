import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createPublicClient, createWalletClient, custom, encodeAbiParameters, getContractAddress, hashStruct, hashTypedData, http, keccak256, parseEther, parseUnits, recoverAddress, toBytes,
  type Address, type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  accountAbi, accountAbiV2, accountVersions, batchOperation, cloneCode, createQGuardClient, describeValidator, destinationProblems, factoryAbiV2,
  identifyAccount, isMoveVerified, nextBatch, operations, planAccountMove, QGuardError, qmsTestnet, readAccount, readRecoveryAccount,
  readRecoveryProposal, recoveryOperations, requireAccount, resumeAccountMove, testnetDeployment, testTokenAbi, toQGuardError, typedData, unmoved,
  versionOf, type AccountMove, type LiveDeployment, type MoveBatch, type Operation, type PlanAsset, type RecoveryAccountSetup, type RecoveryDeployment,
} from "qguard-sdk";
import { artifact } from "../../../apps/web/test/chain";
import { chain, close, createAccount, d, finalize, funded, mined, newKey, noExplorer, open, reader, write, type Key } from "../../../apps/web/test/kit";

const root = join(import.meta.dirname, "../../..");
let v2: RecoveryDeployment;
beforeAll(async () => {
  await open(8585);
  // The prototype, deployed to the local chain only.
  const { abi, bytecode } = artifact("AccountFactoryV2", "AccountFactoryV2");
  const instanceId = keccak256(toBytes("local prototype"));
  const from = await funded();
  const receipt = await mined(await wallet(from).deployContract({ abi, bytecode, args: [instanceId, d.contracts.ecdsaValidator.address] }));
  const factory = receipt.contractAddress!;
  const implementation = getContractAddress({ from: factory, nonce: 1n });
  const at = async (address: Address) =>
    ({ address, codeHash: keccak256((await reader.getCode({ address }))!), txHash: receipt.transactionHash, block: Number(receipt.blockNumber) });
  v2 = {
    status: "deployed", accountVersion: "2", chainId: d.chainId, genesisHash: d.genesisHash, instanceId, testTokens: [],
    contracts: { factory: await at(factory), implementation: await at(implementation), ecdsaValidator: d.contracts.ecdsaValidator },
  };
});
afterAll(close);

const wallet = (account: Key) => createWalletClient({ account, chain: qmsTestnet, transport: http(chain.rpc) });
/** Signs with whichever of the keys is asked for, then sends from `sender`. */
async function run(operation: Operation, sender: Key, ...signers: Key[]) {
  const signatures = await Promise.all(operation.signatures.map(async (wanted) => {
    const signature = await signers.find(({ address }) => address === wanted.by)!.signTypedData(wanted.typedData as never);
    await operations.requireSigner(wanted, signature);
    return signature;
  }));
  const request = operation.toTransaction(signatures);
  await reader.estimateGas({ account: sender.address, ...request });
  const receipt = await mined(await wallet(sender).sendTransaction(request));
  expect(receipt.status).toBe("success");
  return receipt;
}
const codeOf = (promise: Promise<unknown>) => promise.then(() => "no error", (error) => (error instanceof QGuardError ? error.code : `untyped: ${error}`));
const refusal = (promise: Promise<unknown>) => promise.then(() => "no error", (error) => toQGuardError(error).contractError);

async function newRecoveryAccount(change: Partial<RecoveryAccountSetup> = {}, ownerKey?: Key, vetoKey?: Key) {
  const [freshOwner, freshVeto, ...guardians] = await Promise.all(Array.from({ length: 5 }, () => funded()));
  const [owner, veto] = [ownerKey ?? freshOwner, vetoKey ?? freshVeto];
  const setup: RecoveryAccountSetup = {
    signer: owner.address, vetoKey: veto.address, guardians: guardians.map(({ address }) => address), threshold: 2n, recoveryDelay: 600n,
    lossRecoveryDelay: 30n * 86_400n, ...change,
  };
  const salt = generatePrivateKey();
  const address = await recoveryOperations.predictAddress(reader, v2, setup, salt);
  await run(recoveryOperations.createAccount(v2, address, setup, salt, generatePrivateKey()), await funded(), owner, veto);
  return { address, owner, veto, guardians, setup };
}

describe("account versions", () => {
  it("ship the ABI of the prototype under names of its own, and leave version 1 as it was", () => {
    for (const [name, abi] of [["QGuardAccountV2", accountAbiV2], ["AccountFactoryV2", factoryAbiV2]] as const) {
      expect(abi).toEqual(JSON.parse(readFileSync(join(root, `contracts/out/${name}.sol/${name}.json`), "utf8")).abi);
    }
    expect(accountVersions["1"].accountAbi).toBe(accountAbi);
    expect(accountVersions["2"].status).toBe("prototype");
    expect(versionOf(testnetDeployment)).toBe("1");
    // A manifest saved by SDK 0.2.0 has no version.
    expect(versionOf({ ...testnetDeployment, accountVersion: undefined })).toBe("1");
  });

  it("are told apart by the code on chain, not by what an address claims", async () => {
    const one = await createAccount(newKey(), [newKey(), newKey(), newKey()]);
    const { address: two } = await newRecoveryAccount();
    expect(await identifyAccount(reader, [d, v2], one)).toMatchObject({ status: "recognized", version: "1", deployment: d });
    expect(await identifyAccount(reader, [d, v2], two)).toMatchObject({ status: "recognized", version: "2", deployment: v2 });
    // Without its manifest an account is unknown. It is not read with another version's ABI.
    expect(await identifyAccount(reader, [d], two)).toEqual({ status: "unknown-implementation", implementation: v2.contracts.implementation.address });
    expect(await identifyAccount(reader, [d, v2], newKey().address)).toEqual({ status: "not-an-account" });
    expect(await identifyAccount(reader, [d, v2], d.testTokens[0].address)).toEqual({ status: "not-an-account" });

    const bare = newKey().address;
    await chain.client.setCode({ address: bare, bytecode: cloneCode(v2.contracts.implementation.address) });
    expect(await identifyAccount(reader, [d, v2], bare)).toEqual({ status: "not-initialized", version: "2" });

    const wrong = (change: object) => ({ ...v2, ...change }) as RecoveryDeployment;
    const contracts = { ...v2.contracts, implementation: { ...v2.contracts.implementation, codeHash: keccak256("0x") } };
    expect(await identifyAccount(reader, [wrong({ contracts })], two)).toMatchObject({ status: "mismatch" });
    expect(await identifyAccount(reader, [wrong({ instanceId: d.instanceId })], two)).toMatchObject({ status: "mismatch" });
    expect(await identifyAccount(reader, [wrong({ chainId: 1 })], two)).toMatchObject({ status: "mismatch" });
    // A version 2 manifest that calls itself version 1.
    expect(await identifyAccount(reader, [wrong({ accountVersion: "1" })], two)).toMatchObject({ status: "mismatch", version: "1" });
  });

  it("never mix: each side refuses the other's accounts and deployments", async () => {
    const one = await createAccount(newKey(), [newKey(), newKey(), newKey()]);
    const { address: two } = await newRecoveryAccount();
    expect(await readAccount(reader, d, two)).toBeNull();
    expect(await codeOf(readAccount(reader, v2 as unknown as LiveDeployment, two))).toBe("UNSUPPORTED_ACCOUNT_VERSION");
    expect(await codeOf(readRecoveryAccount(reader, v2, one))).toBe("NOT_A_QGUARD_ACCOUNT");
    expect(await codeOf(readRecoveryAccount(reader, d as unknown as RecoveryDeployment, one))).toBe("UNSUPPORTED_ACCOUNT_VERSION");
    expect(await codeOf(requireAccount(reader, [d, v2], one, "2"))).toBe("UNSUPPORTED_ACCOUNT_VERSION");
    expect((await requireAccount(reader, [d, v2], two, "2")).instanceId).toBe(v2.instanceId);

    const client = createQGuardClient({ rpcUrl: chain.rpc, deployment: v2, explorer: noExplorer });
    expect(await codeOf(client.account.getAccount(two))).toBe("UNSUPPORTED_ACCOUNT_VERSION");
    const old = createQGuardClient({ rpcUrl: chain.rpc, deployment: d, explorer: noExplorer });
    expect(await codeOf(old.account.getAccount(two))).toBe("NOT_A_QGUARD_ACCOUNT");

    const context = { account: two, chainId: d.chainId, instanceId: v2.instanceId, nonce: 0n, keyEpoch: 1n, deadline: 0n };
    expect(() => typedData.updateGuardians({ ...context, version: "2" }, { guardians: [], threshold: 2n })).toThrow(QGuardError);
    expect(() => typedData.cancelRecovery({ ...context, version: "2" }, "0x")).toThrow(QGuardError);
    expect(() => typedData.signOfLife(context)).toThrow(QGuardError);
    expect(typedData.setFrozen(context, true).domain.version).toBe("1");
    expect(typedData.setFrozen({ ...context, version: "2" }, true).domain.version).toBe("2");
  });

  it("do not take a research validator for a usable one", async () => {
    const ecdsa = d.contracts.ecdsaValidator.address;
    expect(await describeValidator(reader, d, ecdsa)).toMatchObject({ name: "ECDSA secp256k1", supported: true, accountQuantumResistant: false });
    const address = d.testTokens[0].address;
    expect(await describeValidator(reader, v2, address)).toMatchObject({ name: "unknown", supported: false });
    const record = { name: "ML-DSA-44 + ECDSA", address, codeHash: d.testTokens[0].codeHash, algorithmId: keccak256("0x01"), status: "research" as const };
    expect(await describeValidator(reader, v2, address, [record])).toMatchObject({ name: record.name, supported: false, accountQuantumResistant: false });
    expect(await describeValidator(reader, v2, address, [{ ...record, codeHash: keccak256("0x") }])).toMatchObject({ name: "unknown", supported: false });
    const tampered = { ...d, contracts: { ...d.contracts, ecdsaValidator: { ...d.contracts.ecdsaValidator, codeHash: keccak256("0x") } } };
    expect(await describeValidator(reader, tampered, ecdsa)).toMatchObject({ name: "unknown", supported: false });
  });
});

describe("version 2 accounts", () => {
  it("change guardians and veto key with two parties, and recover with guardians and veto key", async () => {
    const { address, owner, veto, guardians, setup } = await newRecoveryAccount();
    let state = await readRecoveryAccount(reader, v2, address);
    expect(state).toMatchObject({ version: "2", signer: owner.address, vetoKey: veto.address, threshold: 2n, freeze: "none", lossRecoveryDelay: setup.lossRecoveryDelay });

    const freshVeto = await funded();
    let context = await recoveryOperations.signingContext(reader, v2, state);
    const change = recoveryOperations.changePolicy(context, state, owner.address, { guardians: setup.guardians, threshold: 2n, vetoKey: freshVeto.address });
    const signature = await owner.signTypedData(change.signatures[0].typedData as never);
    const request = change.toTransaction([signature]);
    expect(await refusal(reader.estimateGas({ account: owner.address, ...request }))).toBe("NotGuardian");
    for (const guardian of guardians.slice(0, 2)) await run(change, guardian, owner);
    state = await readRecoveryAccount(reader, v2, address);
    expect(state.vetoKey).toBe(freshVeto.address);

    const next = newKey();
    const { timestamp } = await reader.getBlock();
    const receipt = await run(recoveryOperations.proposeRecovery(v2, address, next.address, timestamp + 86_400n), guardians[0]);
    const proposed = receipt.logs.find(({ topics }) => topics[0] === keccak256(toBytes("RecoveryProposed(bytes32,bytes32,uint256)")))!;
    const id = proposed.topics[1] as Hex;
    await run(recoveryOperations.approveRecovery(address, id), guardians[1]);
    state = await readRecoveryAccount(reader, v2, address);
    expect(state.freeze).toBe("guardians");
    let proposal = (await readRecoveryProposal(reader, state, id))!;
    expect(proposal.confirmedAt).toBeNull();
    expect(proposal.executableAt).toBe(proposal.approvedAt! + setup.lossRecoveryDelay);

    context = await recoveryOperations.signingContext(reader, v2, state);
    await run(recoveryOperations.signOfLife(context, owner.address), await funded(), owner);
    expect(await refusal(reader.estimateGas({ account: veto.address, ...recoveryOperations.confirmRecovery(address, id).toTransaction() }))).toBe("NotVetoKey");
    await run(recoveryOperations.confirmRecovery(address, id), freshVeto);
    state = await readRecoveryAccount(reader, v2, address);
    proposal = (await readRecoveryProposal(reader, state, id))!;
    expect(proposal.executableAt).toBe(proposal.confirmedAt! + 600n);
    expect(await refusal(reader.estimateGas({ account: owner.address, ...recoveryOperations.executeRecovery(address, id).toTransaction() }))).toBe("DelayNotElapsed");
    await chain.client.increaseTime({ seconds: 601 });
    await chain.client.mine({ blocks: 1 });
    await run(recoveryOperations.executeRecovery(address, id), guardians[0]);
    state = await readRecoveryAccount(reader, v2, address);
    expect(state).toMatchObject({ signer: next.address, freeze: "owner", keyEpoch: 2n });
    context = await recoveryOperations.signingContext(reader, v2, state);
    await run(recoveryOperations.setFrozen(context, next.address, false), guardians[0], next);
    expect((await readRecoveryAccount(reader, v2, address)).freeze).toBe("none");
    expect(await readRecoveryProposal(reader, state, keccak256("0x"))).toBeNull();
    expect((await readRecoveryProposal(reader, state, id))).toMatchObject({ closed: true, stale: true });
    // The veto key shows life and refuses without any signature of the owner.
    await run(recoveryOperations.signOfLifeByVetoKey(address), freshVeto);
  });
});

/**
 * Test vectors for docs/audit/recovery-v2/test-vectors.json. Each one is a
 * message, its hashes and a signature. The contract is asked whether it takes
 * the signature, and refuses it for a changed field. Hashes come from viem.
 *
 *   UPDATE_VECTORS=1 npm test -w qguard-sdk     writes the file again
 */
describe("signed messages of version 2", () => {
  const file = join(root, "docs/audit/recovery-v2/test-vectors.json");
  const keyOf = (name: string) => privateKeyToAccount(keccak256(toBytes(`qguard test vector: ${name}`)));
  type Message = { domain: object; types: Record<string, readonly { name: string; type: string }[]>; primaryType: string; message: Record<string, unknown> };
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value, (_, item) => (typeof item === "bigint" ? `${item}` : item)));

  it("are taken by the contract, and only as signed", async () => {
    const [owner, next, veto, ...guardians] = ["owner", "next", "veto", "guardian 1", "guardian 2", "guardian 3"].map(keyOf);
    const { address } = await newRecoveryAccount({ signer: owner.address, vetoKey: veto.address, guardians: guardians.map((key) => key.address) }, owner, veto);
    await chain.client.setBalance({ address, value: parseEther("1") });
    const state = await readRecoveryAccount(reader, v2, address);
    const c = await recoveryOperations.signingContext(reader, v2, state);
    const auth = { nonce: c.nonce, keyEpoch: c.keyEpoch, deadline: c.deadline };
    const call = { target: next.address, value: 1n, data: "0x" as Hex };
    const key = { newValidator: d.contracts.ecdsaValidator.address, newConfig: typedData.signerConfig(next.address) };
    const change = { guardians: [guardians[0].address, guardians[1].address, next.address], threshold: 2n, vetoKey: veto.address };
    const code = { validator: v2.contracts.factory.address, codeHash: v2.contracts.factory.codeHash };
    const hash = keccak256(toBytes("a message for another application"));
    const fields = (text: string) => text.split(",").map((field) => ({ type: field.split(" ")[0], name: field.split(" ")[1] }));
    const domain = typedData.setFrozen(c, true).domain;
    const possession = await next.signTypedData(typedData.keyPossession(c, key));

    const ask = async (functionName: string, args: unknown[], account: Address = guardians[2].address) =>
      reader.simulateContract({ address, abi: accountAbiV2, functionName, args, account } as never).then(({ result }: { result: unknown }) => result ?? true, () => false);
    const vectors: { by: typeof owner; typed: Message; send: (signature: Hex, off: bigint) => Promise<unknown> }[] = [
      { by: owner, typed: typedData.signedCall(c, call), send: (s, off) => ask("executeSigned", [{ ...call, value: call.value + off, ...auth }, s]) },
      { by: owner, typed: typedData.signedBatch(c, [call, { ...call, value: 2n }]), send: (s, off) => ask("executeBatchSigned", [[call, { ...call, value: 2n + off }], auth, s]) },
      { by: owner, typed: typedData.rotateValidator(c, key), send: (s, off) => ask("rotateValidator", [key.newValidator, key.newConfig, { ...auth, deadline: auth.deadline + off }, s, possession]) },
      {
        by: next, typed: typedData.keyPossession(c, key), // checked together with the message before
        send: async (s, off) => ask("rotateValidator", [
          key.newValidator, off ? typedData.signerConfig(owner.address) : key.newConfig, auth,
          await owner.signTypedData(typedData.rotateValidator(c, off ? { ...key, newConfig: typedData.signerConfig(owner.address) } : key)), s,
        ]),
      },
      {
        by: owner,
        typed: {
          domain, primaryType: "ApproveValidator", message: { ...code, ...auth, instanceId: c.instanceId },
          types: { ApproveValidator: fields("address validator,bytes32 codeHash,uint256 nonce,uint256 keyEpoch,uint256 deadline,bytes32 instanceId") },
        },
        send: (s, off) => ask("approveValidator", [code.validator, code.codeHash, { ...auth, deadline: auth.deadline + off }, s]),
      },
      { by: owner, typed: typedData.changePolicy(c, change, state.guardianSetVersion), send: (s, off) => ask("approvePolicyChange", [change.guardians, change.threshold, change.vetoKey, c.deadline + off, s], veto.address) },
      { by: owner, typed: typedData.setFrozen(c, true), send: (s, off) => ask("setFrozen", [off === 0n, auth, s]) },
      { by: owner, typed: typedData.signOfLife(c), send: (s, off) => ask("signOfLife", [{ ...auth, deadline: auth.deadline + off }, s]) },
      {
        by: owner,
        typed: {
          domain, primaryType: "AccountMessage", message: { hash, keyEpoch: c.keyEpoch, instanceId: c.instanceId },
          types: { AccountMessage: fields("bytes32 hash,uint256 keyEpoch,bytes32 instanceId") },
        },
        send: async (s, off) => (await ask("isValidSignature", [off ? keccak256(hash) : hash, s])) === "0x1626ba7e",
      },
    ];
    const written = [];
    for (const { by, typed, send } of vectors) {
      const signature = await by.signTypedData(typed as never);
      expect(await send(signature, 0n), `${typed.primaryType} as signed`).toBeTruthy();
      expect(await send(signature, 1n), `${typed.primaryType} with a changed field`).toBe(false);
      written.push({
        ...plain(typed), structHash: hashStruct({ data: typed.message, primaryType: typed.primaryType, types: typed.types } as never),
        digest: hashTypedData(typed as never), signer: by.address, signature,
      });
    }
    // Every signed message of the contract has a vector.
    const source = readFileSync(join(root, "contracts/prototypes/recovery-v2/QGuardAccountV2.sol"), "utf8");
    expect(new Set(vectors.map(({ typed }) => typed.primaryType)).size).toBe(source.match(/_TYPEHASH(\s*=|\s*$)/gm)!.length - 1); // CALL_TYPEHASH is part of a batch
    if (process.env.UPDATE_VECTORS) {
      const note = "Made on a local chain with the Recovery V2 prototype, which accepted every signature. Keys are keccak256 of the text 'qguard test vector: <name>' and must never hold anything.";
      writeFileSync(file, `${JSON.stringify({ note, vectors: written }, null, 2)}\n`);
    }
  });

  it("match the published vectors", async () => {
    const { vectors } = JSON.parse(readFileSync(file, "utf8"));
    expect(vectors).toHaveLength(9);
    for (const { digest, signature, signer, structHash, ...typed } of vectors) {
      expect(hashTypedData(typed)).toBe(digest);
      expect(hashStruct({ data: typed.message, primaryType: typed.primaryType, types: typed.types })).toBe(structHash);
      expect(await recoverAddress({ hash: digest, signature })).toBe(signer);
    }
  });
});

describe("moving a version 1 account to version 2", () => {
  const native: PlanAsset = { kind: "native", token: null, symbol: "QMS", decimals: 18 };
  async function setting() {
    const owner = await funded();
    const source = await createAccount(owner, [newKey(), newKey(), newKey()]);
    await chain.client.setBalance({ address: source, value: parseEther("5") });
    const assets: { asset: PlanAsset; amount: "max" }[] = [];
    for (const token of d.testTokens) {
      await write(owner, token.address, testTokenAbi, "mint", [parseUnits("100", token.decimals)]);
      await write(owner, token.address, testTokenAbi, "transfer", [source, parseUnits("100", token.decimals)]);
      assets.push({ asset: { kind: "erc20", token: token.address, symbol: token.symbol, decimals: token.decimals }, amount: "max" });
    }
    assets.push({ asset: native, amount: "max" });
    const { address: destination, setup } = await newRecoveryAccount();
    const plan = (change: object = {}) => planAccountMove({ reader, from: d, to: v2, source, destination, wanted: setup, assets, ...change });
    return { owner, source, destination, setup, assets, plan };
  }
  const send = async (move: AccountMove, batch: MoveBatch, owner: Key) =>
    run(batchOperation(move, batch, await operations.signingContext(reader, d, move.source), owner.address), await funded(), owner);
  const balanceOf = (token: Address, who: Address) => reader.readContract({ address: token, abi: testTokenAbi, functionName: "balanceOf", args: [who] });

  it("sends everything in one batch and counts it only when it is final", async () => {
    const { owner, source, destination, plan } = await setting();
    const { move, warnings } = await plan();
    expect(source).not.toBe(destination);
    expect(warnings[0]).toContain("another address");
    expect(move.batches).toHaveLength(1);
    const receipt = await send(move, nextBatch(move)!, owner);
    expect(BigInt(move.batches[0].gas)).toBeGreaterThan(receipt.gasUsed);
    const states: MoveBatch["status"][] = [move.batches[0].status];
    let seen = await resumeAccountMove(reader, move);
    expect(seen.batches[0].status).toBe("awaiting-finality");
    states.push(seen.batches[0].status);
    expect(nextBatch(seen)).toBeNull();
    await finalize();
    // Somebody else, with nothing but the saved plan.
    seen = await resumeAccountMove(reader, JSON.parse(JSON.stringify(move)));
    expect(seen.batches[0]).toMatchObject({ status: "verified", txHash: receipt.transactionHash });
    expect(isMoveVerified(seen)).toBe(true);
    expect(await reader.getBalance({ address: source })).toBe(0n);
    expect(await reader.getBalance({ address: destination })).toBe(parseEther("5"));
    for (const { address, decimals } of d.testTokens) {
      expect(await balanceOf(address, source)).toBe(0n);
      expect(await balanceOf(address, destination)).toBe(parseUnits("100", decimals));
    }
    states.push(seen.batches[0].status);
    if (process.env.UPDATE_EVIDENCE) {
      const evidence = {
        note: "One move on a local chain, not on QMS Testnet. Version 2 is not deployed there. Written by packages/sdk/test/versions.test.ts.",
        at: new Date().toISOString(), states, gasEstimatedBeforeSigning: move.batches[0].gas, gasUsed: `${receipt.gasUsed}`, warnings, move: seen,
      };
      writeFileSync(join(root, "evidence/sdk/v1-to-v2-local.json"), `${JSON.stringify(evidence, null, 2)}\n`);
    }
  });

  it("continues after a crash between two batches, and never runs one twice", async () => {
    const { owner, plan, destination } = await setting();
    const { move } = await plan({ gasPerBatch: 1n });
    expect(move.batches.map(({ nonce }) => nonce)).toEqual(["0", "1", "2"]);
    const first = batchOperation(move, move.batches[0], await operations.signingContext(reader, d, move.source), owner.address);
    const signature = await owner.signTypedData(first.signatures[0].typedData as never);
    await run(first, await funded(), owner);
    // The process ends here. The saved plan still says that nothing was sent.
    const stranger = await funded();
    expect(await refusal(reader.estimateGas({ account: stranger.address, ...first.toTransaction([signature]) }))).toBe("InvalidNonce");
    await finalize();
    let seen = await resumeAccountMove(reader, move);
    expect(seen.batches.map(({ status }) => status)).toEqual(["verified", "pending", "pending"]);
    for (let i = 1; i < 3; i++) {
      expect(nextBatch(seen)?.nonce).toBe(`${i}`);
      await send(seen, nextBatch(seen)!, owner);
      await finalize();
      seen = await resumeAccountMove(reader, seen);
    }
    expect(isMoveVerified(seen)).toBe(true);
    expect(await reader.getBalance({ address: destination })).toBe(parseEther("5"));
  });

  it("finds a batch long after the plan, through an endpoint that limits event queries like the one of QMS", async () => {
    const { owner, plan } = await setting();
    const { move } = await plan({ gasPerBatch: 1n });
    await chain.client.mine({ blocks: 700 });
    await send(move, move.batches[0], owner);
    await chain.client.mine({ blocks: 900 });
    let calls = 0;
    const strict = createPublicClient({
      chain: qmsTestnet,
      transport: custom({
        request: async ({ method, params }) => {
          calls++;
          if (method === "eth_getLogs" && !params[0].blockHash && BigInt(params[0].toBlock) - BigInt(params[0].fromBlock) >= 100n) {
            throw new Error("ranges over 100 blocks are not supported on free plan");
          }
          return reader.request({ method, params } as never);
        },
      }, { retryCount: 0 }),
    });
    const seen = await resumeAccountMove(strict as never, move);
    expect(seen.batches.map(({ status }) => status)).toEqual(["verified", "pending", "pending"]);
    expect(calls).toBeLessThan(40);
  });

  it("notices a nonce that went to something else, and plans the rest again", async () => {
    const { owner, plan, source } = await setting();
    const { move } = await plan({ gasPerBatch: 1n });
    await send(move, move.batches[0], owner);
    const context = await operations.signingContext(reader, d, source);
    await run(operations.setFrozen(context, owner.address, true), owner, owner);
    await finalize();
    const seen = await resumeAccountMove(reader, move);
    expect(seen.batches.map(({ status }) => status)).toEqual(["verified", "superseded", "pending"]);
    expect(nextBatch(seen)).toBeNull();
    expect(unmoved(seen)).toEqual(move.batches[1].items);
    expect(await codeOf(plan({ assets: [{ asset: native, amount: "max" }] }))).toBe("PLAN_REJECTED"); // Frozen.
    await run(operations.setFrozen(await operations.signingContext(reader, d, source), owner.address, false), owner, owner);
    const rest = await plan({ assets: [{ asset: move.batches[1].items[0].asset, amount: "max" }, { asset: native, amount: "max" }] });
    await send(rest.move, rest.move.batches[0], owner);
    await finalize();
    expect(isMoveVerified(await resumeAccountMove(reader, rest.move))).toBe(true);
    expect(await reader.getBalance({ address: source })).toBe(0n);
  });

  it("refuses a destination that is not exactly what the owner chose", async () => {
    const { owner, source, plan, setup, destination } = await setting();
    const refused = async (change: object) => plan(change).then(() => "", (error: Error) => error.message);
    expect(await refused({ destination: source })).toContain("unknown-implementation");
    expect(await refused({ destination: newKey().address })).toContain("not-an-account");
    expect(await refused({ wanted: { ...setup, vetoKey: newKey().address } })).toContain("veto key is not the chosen one");
    expect(await refused({ wanted: { ...setup, lossRecoveryDelay: 0n } })).toContain("lost keys");
    expect(await refused({ from: v2 })).toContain("version 1");
    expect(await refused({ to: d })).toContain("version 2");
    expect(await refused({ assets: [{ asset: native, amount: parseEther("6") }] })).toContain("more than the balance");
    const state = await readRecoveryAccount(reader, v2, destination);
    expect(destinationProblems(state, setup, { signer: setup.guardians[1] })).toEqual(["The old owner key has a part in the new account."]);
    expect(destinationProblems({ ...state, freeze: "guardians" }, setup)).toEqual(["The account is frozen."]);
    const { move } = await plan();
    const context = await operations.signingContext(reader, d, source);
    expect(() => batchOperation(move, move.batches[0], { ...context, nonce: 1n }, owner.address)).toThrow("moved on");
    expect(() => batchOperation(move, move.batches[0], { ...context, account: destination }, owner.address)).toThrow("another account");
  });

  it("does not count a batch in which less arrived than planned", async () => {
    const { owner, source, plan } = await setting();
    const deploy = async (name: string, args: unknown[]) => {
      const { abi, bytecode } = artifact(name);
      return { abi, address: (await mined(await wallet(owner).deployContract({ abi, bytecode, args }))).contractAddress! };
    };
    const { abi, address: token } = await deploy("MockERC20", [18]);
    await write(owner, token, abi, "mint", [source, 1_000n]);
    const asset: PlanAsset = { kind: "erc20", token, symbol: "MOCK", decimals: 18 };
    const { move } = await plan({ assets: [{ asset, amount: "max" }] });
    // The token starts to keep a fee after the plan was made, as one behind a proxy could.
    const { address: withFee } = await deploy("FeeToken", []);
    await chain.client.setCode({ address: token, bytecode: (await reader.getCode({ address: withFee }))! });
    await send(move, move.batches[0], owner);
    await finalize();
    const seen = await resumeAccountMove(reader, move);
    expect(seen.batches[0]).toMatchObject({ status: "failed" });
    expect(seen.batches[0].detail).toContain("planned amount of MOCK");
    expect(isMoveVerified(seen)).toBe(false);
    expect(nextBatch(seen)).toBeNull();
  });

  it("refuses a token that keeps a fee, and says unknown instead of guessing when the network fails", async () => {
    const { owner, source, plan } = await setting();
    const { abi, bytecode } = artifact("FeeToken");
    const receipt = await mined(await wallet(owner).deployContract({ abi, bytecode, args: abi.find((x: { type: string }) => x.type === "constructor")?.inputs.length ? [18] : [] }));
    const token = receipt.contractAddress!;
    await write(owner, token, abi, "mint", [source, 100n]);
    const asset: PlanAsset = { kind: "erc20", token, symbol: "FEE", decimals: 18 };
    expect(await plan({ assets: [{ asset, amount: "max" }] }).then(() => "", (error: Error) => error.message)).toContain("cannot be moved safely");
    const { move } = await plan();
    const dead = createQGuardClient({ rpcUrl: "http://127.0.0.1:9", deployment: d, explorer: noExplorer }).reader;
    expect((await resumeAccountMove(dead, move)).batches[0].status).toBe("unknown");
  }, 30_000);
});

// Keeps the helper honest: the message a wallet shows is the one the contract hashes.
it("encodes the validator config like the contract", () => {
  const { address } = newKey();
  expect(typedData.signerConfig(address)).toBe(encodeAbiParameters([{ type: "address" }], [address]));
});
