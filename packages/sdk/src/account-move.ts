/**
 * Moves the assets of a version 1 account to a new version 2 account.
 *
 * There is no upgrade: accounts cannot change their code, so the version 2
 * account has another address. The version 1 account sends everything in signed
 * batches. A batch runs completely or not at all, and its nonce makes a second
 * run impossible, whoever sends it and however often. Every state is read from
 * the chain, so a move can be picked up after a crash or on another machine.
 */
import {
  encodeAbiParameters, erc20Abi, isAddressEqual, keccak256, parseEventLogs, toEventSelector, toHex, type Address, type Hex, type Log,
} from "viem";
import { accountAbi } from "./abi.ts";
import { readAccount } from "./account.ts";
import type { Reader } from "./chain.ts";
import { requireNetwork, requireVersion, type LiveDeployment, type RecoveryDeployment } from "./deployment.ts";
import { observeTx } from "./finality.ts";
import { checkTransfer, PlanError, transferData, type PlanAsset } from "./migration.ts";
import { executeBatch, ownerOf, type Operation } from "./operations.ts";
import { readMany } from "./read.ts";
import { accountAbiV2 } from "./recovery-abi.ts";
import { readRecoveryAccount, type RecoveryAccountState } from "./recovery-account.ts";
import type { RecoveryAccountSetup } from "./recovery-operations.ts";
import type { BatchCall, SigningContext } from "./typed-data.ts";

export type BatchStatus =
  | "pending" // its nonce is unused: it can be signed and sent, also again
  | "awaiting-finality"
  | "verified"
  | "superseded" // its nonce went to something else, so it never ran and never will
  | "failed" // ran, but the amounts do not match
  | "unknown"; // the network could not be read

export interface MoveItem {
  asset: PlanAsset;
  /** Raw integer as a string, so it survives JSON. */
  amount: string;
}
export interface MoveBatch {
  nonce: string;
  items: MoveItem[];
  /** Upper estimate for the whole transaction. The exact figure needs the signature, see quoteTransaction. */
  gas: string;
  status: BatchStatus;
  detail: string;
  txHash?: Hex;
}
export interface AccountMove {
  schemaVersion: "1.0";
  id: Hex;
  chainId: number;
  genesisHash: Hex;
  source: Address;
  sourceInstanceId: Hex;
  destination: Address;
  destinationInstanceId: Hex;
  snapshot: { number: string; hash: Hex };
  batches: MoveBatch[];
}

// ---------------------------------------------------------------- destination

/**
 * Everything about the new account that has to be as the owner chose it. An
 * empty list means that assets may be sent there.
 */
export function destinationProblems(account: RecoveryAccountState, wanted: RecoveryAccountSetup, source?: { signer: Address | null }): string[] {
  const problems: string[] = [];
  const check = (ok: boolean, text: string) => void (ok || problems.push(text));
  const sorted = (list: readonly Address[]) => list.map((who) => who.toLowerCase()).sort().join();
  check(account.signer !== null && isAddressEqual(account.signer, wanted.signer), "The owner key is not the chosen one.");
  check(isAddressEqual(account.vetoKey, wanted.vetoKey), "The veto key is not the chosen one.");
  check(sorted(account.guardians) === sorted(wanted.guardians), "The guardians are not the chosen ones.");
  check(account.threshold === wanted.threshold, "The guardian threshold is not the chosen one.");
  check(account.recoveryDelay === wanted.recoveryDelay, "The recovery delay is not the chosen one.");
  check(account.lossRecoveryDelay === wanted.lossRecoveryDelay, "The delay for lost keys is not the chosen one.");
  check(account.freeze === "none", "The account is frozen.");
  if (source?.signer) {
    // Moving away from a key that may be known gains nothing if it comes along.
    const old = source.signer;
    check(![wanted.signer, wanted.vetoKey, ...wanted.guardians].some((who) => isAddressEqual(who, old)), "The old owner key has a part in the new account.");
  }
  return problems;
}

// ----------------------------------------------------------------------- plan

/** Far below the 16.8 million gas that one transaction may use on QMS. */
export const BATCH_GAS_LIMIT = 4_000_000n;
/** Signature check, storage and events around the calls, from the gas snapshots, rounded up. */
const BATCH_BASE_GAS = 90_000n;
const CALL_BASE_GAS = 12_000n;

export const callOf = (destination: Address, { asset, amount }: MoveItem): BatchCall =>
  asset.kind === "native"
    ? { target: destination, value: BigInt(amount), data: "0x" }
    : { target: asset.token!, value: 0n, data: transferData(destination, BigInt(amount)) };

const moveId = (move: Omit<AccountMove, "id" | "schemaVersion">): Hex =>
  keccak256(encodeAbiParameters(
    [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "string" }],
    [
      move.genesisHash, move.sourceInstanceId, move.destinationInstanceId, move.source, move.destination, BigInt(move.snapshot.number),
      JSON.stringify(move.batches.map(({ nonce, items }) => [nonce, items.map(({ asset, amount }) => [asset.token, amount])])),
    ],
  ));

/**
 * Checks both accounts, runs every transfer against the current state, and
 * packs them into batches: tokens first, QMS last. Sends nothing. Call it again
 * for what is left if a batch was superseded or the owner key changed.
 */
export async function planAccountMove({ reader, from, to, source, destination, wanted, assets, gasPerBatch = BATCH_GAS_LIMIT }: {
  reader: Reader;
  from: LiveDeployment;
  to: RecoveryDeployment;
  source: Address;
  destination: Address;
  /** What the owner chose when creating the new account. It is compared with the chain. */
  wanted: RecoveryAccountSetup;
  assets: { asset: PlanAsset; amount: bigint | "max" }[];
  gasPerBatch?: bigint;
}): Promise<{ move: AccountMove; warnings: string[] }> {
  requireVersion(from, "1");
  requireVersion(to, "2");
  if (from.genesisHash !== to.genesisHash) throw new PlanError("The two deployments are on different networks.");
  await requireNetwork(reader, from, "read");
  await requireNetwork(reader, to, "read");
  if (assets.length === 0) throw new PlanError("Choose at least one asset.");
  const names = assets.map(({ asset }) => asset.token?.toLowerCase() ?? "native");
  if (new Set(names).size !== names.length) throw new PlanError("The same asset was chosen twice.");

  const old = await readAccount(reader, from, source);
  if (!old) throw new PlanError("The source is not a version 1 account of this deployment.");
  if (old.freeze !== "none") throw new PlanError("The source is frozen, so nothing can leave it. Unfreeze it first.");
  ownerOf(old);
  const account = await readRecoveryAccount(reader, to, destination);
  const problems = destinationProblems(account, wanted, old);
  if (problems.length > 0) throw new PlanError(`The destination cannot be used. ${problems.join(" ")}`);

  const block = await reader.getBlock({ blockTag: "latest" });
  const tokens = assets.filter(({ asset }) => asset.kind === "erc20");
  const { results } = await readMany(
    reader, tokens.map(({ asset }) => ({ address: asset.token!, abi: erc20Abi, functionName: "balanceOf", args: [source] })), block.number,
  );
  const items: MoveItem[] = [];
  const amountOf = (symbol: string, held: bigint, amount: bigint | "max") => {
    const send = amount === "max" ? held : amount;
    if (send <= 0n) throw new PlanError(`There is no ${symbol} to move.`);
    if (send > held) throw new PlanError(`The ${symbol} amount is more than the balance.`);
    return send;
  };
  for (const [i, { asset, amount }] of tokens.entries()) {
    const balance = results[i];
    if (!balance.ok) throw new PlanError(`The ${asset.symbol} balance could not be read. Try again.`);
    const send = amountOf(asset.symbol, balance.value as bigint, amount);
    const check = await checkTransfer(reader, asset.token!, source, destination, send);
    if (check.status !== "exact") throw new PlanError(`${asset.symbol} cannot be moved safely. ${check.reason}`);
    items.push({ asset, amount: send.toString() });
  }
  const native = assets.find(({ asset }) => asset.kind === "native");
  if (native) {
    // Everything may go: the wallet that sends the batch pays for gas, not the account.
    const held = await reader.getBalance({ address: source, blockNumber: block.number });
    items.push({ asset: native.asset, amount: amountOf(native.asset.symbol, held, native.amount).toString() });
  }

  // All transfers in one go, as the account itself, so that they are also tested together.
  const { results: runs } = await reader.simulateCalls({
    account: source,
    calls: items.map((item) => {
      const { target, ...call } = callOf(destination, item);
      return { to: target, ...call };
    }),
  });
  const batches: MoveBatch[] = [];
  let gas = 0n;
  for (const [i, item] of items.entries()) {
    const run = runs[i];
    if (run.status !== "success") throw new PlanError(`The transfer of ${item.asset.symbol} fails when all of them run together.`);
    const cost = run.gasUsed + CALL_BASE_GAS;
    if (batches.length === 0 || gas + cost > gasPerBatch) {
      batches.push({ nonce: (old.nonce + BigInt(batches.length)).toString(), items: [], gas: "", status: "pending", detail: "" });
      gas = BATCH_BASE_GAS;
    }
    gas += cost;
    batches.at(-1)!.items.push(item);
    batches.at(-1)!.gas = gas.toString();
  }

  const body = {
    chainId: from.chainId, genesisHash: from.genesisHash, source, sourceInstanceId: from.instanceId, destination,
    destinationInstanceId: to.instanceId, snapshot: { number: block.number.toString(), hash: block.hash }, batches,
  };
  return {
    move: { schemaVersion: "1.0", id: moveId(body), ...body },
    warnings: [
      "The new account has another address. Everybody who pays the old one has to learn it, and whatever arrives at the old address later stays there until it is moved too.",
      "Approvals, roles, names, staked positions and signatures that belong to the old address do not move. End or transfer them one by one.",
      "Keep the old account's key and guardians until nothing arrives there any more.",
    ],
  };
}

// ------------------------------------------------------------------ execution

/** The only batch that may be sent now, or null. The account accepts them in this order alone. */
export const nextBatch = (move: AccountMove): MoveBatch | null => {
  const open = move.batches.find(({ status }) => status !== "verified" && status !== "awaiting-finality");
  return open?.status === "pending" ? open : null;
};

/**
 * One signature by the owner key of the old account. Any wallet may send it and
 * pays the gas. Get the context right before, with `operations.signingContext`.
 */
export function batchOperation(move: AccountMove, batch: MoveBatch, context: SigningContext, owner: Address): Operation {
  if (!isAddressEqual(context.account, move.source) || context.instanceId !== move.sourceInstanceId) {
    throw new PlanError("This signature would be for another account.");
  }
  if (context.nonce !== BigInt(batch.nonce)) throw new PlanError("The account has moved on since this plan was made. Resume it first.");
  return executeBatch(context, owner, batch.items.map((item) => callOf(move.destination, item)));
}

// --------------------------------------------------------------------- resume

const executed = toEventSelector("Executed(uint256,uint256,address,uint256,bytes32)");
/** Blocks per request; the public endpoints refuse larger ranges. */
const LOG_RANGE = 1_000n;

/** The transaction that used a nonce of the account, found by its own events. */
async function runOf(reader: Reader, account: Address, nonce: bigint, from: bigint, to: bigint): Promise<Log[]> {
  for (let end = to; end >= from; end -= LOG_RANGE) {
    const start = end - LOG_RANGE + 1n > from ? end - LOG_RANGE + 1n : from;
    const logs = await reader.request({
      method: "eth_getLogs",
      params: [{ address: account, topics: [executed, toHex(nonce, { size: 32 })], fromBlock: toHex(start), toBlock: toHex(end) }],
    });
    if (logs.length > 0) return parseEventLogs({ abi: accountAbi, eventName: "Executed", logs: logs as never }) as unknown as Log[];
  }
  return [];
}

/** Brings every batch up to date from the chain. It only reads. */
export async function resumeAccountMove(reader: Reader, move: AccountMove): Promise<AccountMove> {
  const read = { address: move.source, abi: accountAbi } as const;
  let nonce: bigint;
  let latest: bigint;
  try {
    latest = await reader.getBlockNumber({ cacheTime: 0 });
    nonce = await reader.readContract({ ...read, functionName: "nonce", blockNumber: latest });
  } catch {
    const detail = "The network could not be read. Nothing may be sent until it can.";
    return { ...move, batches: move.batches.map((batch) => (batch.status === "verified" ? batch : { ...batch, status: "unknown", detail })) };
  }
  const batches: MoveBatch[] = [];
  for (const batch of move.batches) {
    if (batch.status === "verified") batches.push(batch);
    else if (BigInt(batch.nonce) >= nonce) batches.push({ ...batch, status: "pending", detail: "", txHash: undefined });
    else batches.push(await settle(reader, move, batch, latest).catch((error): MoveBatch => ({
      ...batch, status: "unknown", detail: `Not enough data: ${error instanceof Error ? error.message.split("\n")[0] : error}`,
    })));
  }
  return { ...move, batches };
}

async function settle(reader: Reader, move: AccountMove, batch: MoveBatch, latest: bigint): Promise<MoveBatch> {
  const say = (status: BatchStatus, detail: string, txHash?: Hex): MoveBatch => ({ ...batch, status, detail, txHash });
  const logs = await runOf(reader, move.source, BigInt(batch.nonce), BigInt(move.snapshot.number), latest) as unknown as
    { args: { target: Address; value: bigint; dataHash: Hex }; transactionHash: Hex }[];
  const calls = batch.items.map((item) => callOf(move.destination, item));
  const same = logs.length === calls.length && logs.every(({ args }, i) =>
    isAddressEqual(args.target, calls[i].target) && args.value === calls[i].value && args.dataHash === keccak256(calls[i].data));
  // Freezing or replacing the key also uses a nonce, and leaves no Executed event.
  if (!same) return say("superseded", "Something else used this batch's nonce, so it did not run. Plan the rest again.");

  const hash = logs[0].transactionHash;
  const seen = await observeTx(reader, hash);
  if (seen.state !== "FINALIZED_SUCCESS") {
    return seen.state === "AWAITING_FINALITY" ? say("awaiting-finality", seen.detail, hash) : say("unknown", seen.detail, hash);
  }
  const events = seen.receipt!.logs;
  const received = parseEventLogs({ abi: accountAbiV2, eventName: "Received", logs: events })
    .filter(({ address, args }) => isAddressEqual(address, move.destination) && isAddressEqual(args.from, move.source));
  const moved = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: events })
    .filter(({ args }) => isAddressEqual(args.from, move.source) && isAddressEqual(args.to, move.destination));
  for (const { asset, amount } of batch.items) {
    const amounts = asset.kind === "native"
      ? received.map(({ args }) => args.value)
      : moved.filter(({ address }) => isAddressEqual(address, asset.token!)).map(({ args }) => args.value);
    if (amounts.length !== 1 || amounts[0] !== BigInt(amount)) {
      return say("failed", `The final transaction does not show the planned amount of ${asset.symbol}.`, hash);
    }
  }
  return say("verified", "Final, and every amount arrived.", hash);
}

/** What still has to be planned again. Amounts that are open but can still run are not in it. */
export const unmoved = (move: AccountMove): MoveItem[] =>
  move.batches.filter(({ status }) => status === "superseded").flatMap(({ items }) => items);

export const isMoveVerified = (move: AccountMove) => move.batches.every(({ status }) => status === "verified");
