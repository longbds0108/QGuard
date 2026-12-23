import {
  encodeAbiParameters, encodeFunctionData, erc20Abi, isAddressEqual, keccak256, parseAbiItem, parseEventLogs,
  type Address, type Hex,
} from "viem";
import { isQGuardAccount, readAccount } from "./account.ts";
import type { Reader } from "./chain.ts";
import type { LiveDeployment } from "./deployment.ts";
import { QGuardError } from "./errors.ts";
import { observeTx, type TxObservation } from "./finality.ts";
import { readMany } from "./read.ts";

export type StepStatus =
  | "pending" // nothing asked of the wallet yet
  | "signing" // wallet asked, no hash seen
  | "submitted"
  | "mined"
  | "finalized"
  | "verified"
  | "rejected"
  | "failed"
  | "replaced"
  | "unknown";

export interface PlanAsset {
  kind: "native" | "erc20";
  token: Address | null;
  symbol: string;
  decimals: number;
}
export interface MigrationStep {
  id: string;
  asset: PlanAsset;
  /** Raw integer as a string, so it survives JSON. */
  amount: string;
  status: StepStatus;
  detail: string;
  /** Nonce the wallet was asked to use, until the network shows the one it chose. */
  nonce?: number;
  /** Set once the network showed the transaction with this nonce. Wallets may pick their own. */
  nonceSeen?: boolean;
  /** When the wallet was asked, in milliseconds. */
  askedAt?: number;
  /** The network was searched and shows no sign of the transfer, so a person may decide to send it again. */
  resendable?: boolean;
  txHash?: Hex;
  blockNumber?: string;
}
export interface MigrationPlan {
  schemaVersion: "1.1";
  id: Hex;
  chainId: number;
  genesisHash: Hex;
  instanceId: Hex;
  source: Address;
  destination: Address;
  snapshot: { number: string; hash: Hex };
  createdAt: string;
  /** Unix seconds. Steps not yet sent need a new plan after this. */
  expiresAt: number;
  steps: MigrationStep[];
}

export const PLAN_LIFETIME = 60 * 60 * 24;
/** Added on top of the worst-case gas for every remaining step. */
export const RESERVE_BUFFER_PERCENT = 25n;
const GAS_MARGIN_PERCENT = 20n;

const withPercent = (value: bigint, percent: bigint) => (value * (100n + percent)) / 100n;

// ---------------------------------------------------------------------- fees

export interface FeeQuote {
  baseFee: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}

/** Twice the base fee plus priority, as the QMS docs suggest for busy periods. */
export async function quoteFees(reader: Reader): Promise<FeeQuote> {
  const [block, maxPriorityFeePerGas] = await Promise.all([
    reader.getBlock({ blockTag: "latest" }),
    reader.estimateMaxPriorityFeePerGas(),
  ]);
  if (block.baseFeePerGas === null) throw new Error("The network did not report a base fee");
  return {
    baseFee: block.baseFeePerGas, maxPriorityFeePerGas,
    maxFeePerGas: block.baseFeePerGas * 2n + maxPriorityFeePerGas,
  };
}

/** Worst-case cost of the given gas limits, plus the published buffer. */
export const gasReserve = (gasLimits: readonly bigint[], fees: FeeQuote) =>
  withPercent(gasLimits.reduce((sum, gas) => sum + gas, 0n) * fees.maxFeePerGas, RESERVE_BUFFER_PERCENT);

/** What can be sent while keeping the reserve. Never negative. */
export const spendable = (balance: bigint, reserve: bigint) => (balance > reserve ? balance - reserve : 0n);

// --------------------------------------------------------------------- tokens

export type TransferCheck =
  | { status: "exact" }
  | { status: "unsupported"; reason: string }
  | { status: "unknown"; reason: string };

/**
 * Simulates the transfer and compares what arrives with what was sent, which
 * catches fee-on-transfer and rebasing tokens before anything is signed.
 */
export async function checkTransfer(
  reader: Reader, token: Address, source: Address, destination: Address, amount: bigint,
): Promise<TransferCheck> {
  const balanceOf = encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [destination] });
  try {
    const { results } = await reader.simulateCalls({
      account: source,
      calls: [
        { to: token, data: balanceOf },
        { to: token, data: transferData(destination, amount) },
        { to: token, data: balanceOf },
      ],
    });
    const [before, transfer, after] = results;
    if (transfer.status !== "success") return { status: "unsupported", reason: "The token refused the transfer in simulation." };
    // Tokens that return nothing are fine; an explicit false is not.
    if (transfer.data !== "0x" && BigInt(transfer.data) !== 1n) {
      return { status: "unsupported", reason: "The token reported that the transfer failed." };
    }
    const arrived = BigInt(after.data) - BigInt(before.data);
    if (arrived !== amount) {
      return { status: "unsupported", reason: "The amount that arrives differs from the amount sent, so it cannot be verified." };
    }
    return { status: "exact" };
  } catch (error) {
    return { status: "unknown", reason: error instanceof Error ? error.message.split("\n")[0] : String(error) };
  }
}

export const transferData = (to: Address, amount: bigint) =>
  encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] });

/** The exact transaction a step asks the wallet for: a direct transfer, no approval, no router. */
export function stepRequest(plan: Pick<MigrationPlan, "destination">, step: Pick<MigrationStep, "asset" | "amount">) {
  const amount = BigInt(step.amount);
  return step.asset.kind === "native"
    ? { to: plan.destination, value: amount, data: "0x" as Hex }
    : { to: step.asset.token!, value: 0n, data: transferData(plan.destination, amount) };
}

export async function estimateStep(reader: Reader, plan: Pick<MigrationPlan, "source" | "destination">, step: Pick<MigrationStep, "asset" | "amount">) {
  const gas = await reader.estimateGas({ account: plan.source, ...stepRequest(plan, step) });
  return withPercent(gas, GAS_MARGIN_PERCENT);
}

// ---------------------------------------------------------------------- plan

/** A plan that cannot be carried out, for example more than the balance. */
export class PlanError extends QGuardError {
  constructor(message: string) {
    super("PLAN_REJECTED", message);
  }
}

export function planId(plan: Omit<MigrationPlan, "id" | "schemaVersion" | "createdAt">): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "uint256" }, { type: "bytes32" }, { type: "bytes32" }, { type: "address" }, { type: "address" },
        { type: "uint256" }, { type: "bytes32" }, { type: "uint256" },
        { type: "tuple[]", components: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }] },
      ],
      [
        BigInt(plan.chainId), plan.genesisHash, plan.instanceId, plan.source, plan.destination,
        BigInt(plan.snapshot.number), plan.snapshot.hash, BigInt(plan.expiresAt),
        plan.steps.map(({ asset, amount }) => ({
          token: asset.token ?? "0x0000000000000000000000000000000000000000", amount: BigInt(amount),
        })),
      ],
    ),
  );
}

export interface PlanDraft {
  plan: MigrationPlan;
  gasLimits: bigint[];
  fees: FeeQuote;
  reserve: bigint;
  warnings: string[];
}

/**
 * Builds a plan at one block: ERC-20 first, native QMS last so gas is still
 * there. `amount: "max"` on native means everything above the reserve.
 */
export async function buildPlan({
  reader, deployment: d, source, destination, assets, now = Date.now(),
}: {
  reader: Reader;
  deployment: LiveDeployment;
  source: Address;
  destination: Address;
  assets: { asset: PlanAsset; amount: bigint | "max" }[];
  now?: number;
}): Promise<PlanDraft> {
  if (isAddressEqual(source, destination)) throw new PlanError("Source and destination are the same account.");
  if (assets.length === 0) throw new PlanError("Choose at least one asset.");
  const keys = assets.map(({ asset }) => asset.token?.toLowerCase() ?? "native");
  if (new Set(keys).size !== keys.length) throw new PlanError("The same asset was chosen twice.");
  const account = await readAccount(reader, d, destination);
  if (!account) throw new PlanError("The destination is not a deployed QGuard account. Nothing can be sent to it.");
  const block = await reader.getBlock({ blockTag: "latest" });
  const fees = await quoteFees(reader);
  const warnings: string[] = [];
  if (account.freeze !== "none") warnings.push("The destination is frozen. Assets can arrive, but cannot leave until it is unfrozen.");
  if (account.signer && isAddressEqual(account.signer, source)) {
    warnings.push("The destination is controlled by the same key as the source, so moving assets there does not leave that key behind.");
  }

  const tokens = assets.filter(({ asset }) => asset.kind === "erc20");
  const native = assets.find(({ asset }) => asset.kind === "native");
  const balances = await readMany(
    reader,
    tokens.map(({ asset }) => ({ address: asset.token!, abi: erc20Abi, functionName: "balanceOf", args: [source] })),
    block.number,
  );
  const steps: MigrationStep[] = [];
  const gasLimits: bigint[] = [];
  const add = async (asset: PlanAsset, amount: bigint) => {
    const step: MigrationStep = {
      id: asset.token ?? "native", asset, amount: amount.toString(), status: "pending", detail: "",
    };
    gasLimits.push(await estimateStep(reader, { source, destination }, step));
    steps.push(step);
  };

  for (const [i, { asset, amount }] of tokens.entries()) {
    const balance = balances.results[i];
    if (!balance.ok) throw new PlanError(`The ${asset.symbol} balance could not be read. Try again.`);
    const held = balance.value as bigint;
    const send = amount === "max" ? held : amount;
    if (send <= 0n) throw new PlanError(`There is no ${asset.symbol} to move.`);
    if (send > held) throw new PlanError(`The ${asset.symbol} amount is more than the balance.`);
    const check = await checkTransfer(reader, asset.token!, source, destination, send);
    if (check.status === "unsupported") throw new PlanError(`${asset.symbol} is not supported. ${check.reason}`);
    if (check.status === "unknown") {
      throw new PlanError(`${asset.symbol} could not be simulated, so it cannot be moved safely right now. ${check.reason}`);
    }
    await add(asset, send);
  }

  const balance = await reader.getBalance({ address: source, blockNumber: block.number });
  let nativeGas = 0n;
  if (native) {
    // Also keeps the 1 wei estimate below from failing on an empty account.
    if (balance <= 1n) throw new PlanError("There is no QMS left after keeping enough for gas.");
    // Estimated with 1 wei: the cost of receiving does not depend on the amount.
    nativeGas = await estimateStep(reader, { source, destination }, { asset: native.asset, amount: "1" });
  }
  const reserve = gasReserve(native ? [...gasLimits, nativeGas] : gasLimits, fees);
  if (native) {
    const free = spendable(balance, reserve);
    const send = native.amount === "max" ? free : native.amount;
    if (send <= 0n) throw new PlanError("There is no QMS left after keeping enough for gas.");
    if (send > free) throw new PlanError("The QMS amount leaves too little for gas. Lower it or choose the maximum.");
    steps.push({ id: "native", asset: native.asset, amount: send.toString(), status: "pending", detail: "" });
    gasLimits.push(nativeGas);
  } else if (balance < reserve) {
    throw new PlanError("The source needs more QMS to pay for these transfers.");
  }
  if (!native) warnings.push("QMS stays in the source account.");
  if (native?.amount === "max") {
    warnings.push("The source keeps almost no QMS. Replacing the key or recovering the account later needs a wallet that can pay gas, so leave some QMS in one.");
  }
  warnings.push("Simulation used the current state. A transfer can still fail if something changes first.");

  const body = {
    chainId: d.chainId, genesisHash: d.genesisHash, instanceId: d.instanceId, source, destination,
    snapshot: { number: block.number.toString(), hash: block.hash },
    expiresAt: Math.floor(now / 1000) + PLAN_LIFETIME, steps,
  };
  return {
    plan: { schemaVersion: "1.1", id: planId(body), createdAt: new Date(now).toISOString(), ...body },
    gasLimits, fees, reserve, warnings,
  };
}

// ------------------------------------------------------------------ execution

const settled: StepStatus[] = ["mined", "finalized", "verified"];
const inFlight: StepStatus[] = ["signing", "submitted", "unknown"];

/**
 * The only step that may be sent now, or null. While anything might be in
 * flight nothing else is offered, so a step can never be sent twice.
 */
export function nextStep(plan: MigrationPlan): MigrationStep | null {
  if (plan.steps.some(({ status }) => inFlight.includes(status))) return null;
  return plan.steps.find(({ status }) => !settled.includes(status)) ?? null;
}

export type PlanStatus = "READY" | "IN_PROGRESS" | "PARTIAL" | "FAILED" | "VERIFIED";

export function planStatus(plan: MigrationPlan): PlanStatus {
  const count = (...wanted: StepStatus[]) => plan.steps.filter(({ status }) => wanted.includes(status)).length;
  const total = plan.steps.length;
  if (count("verified") === total) return "VERIFIED";
  if (count("pending") === total) return "READY";
  const stopped = count("failed", "rejected", "replaced");
  if (stopped === total) return "FAILED";
  if (stopped > 0) return count(...settled) > 0 ? "PARTIAL" : count("pending") + stopped === total ? "FAILED" : "IN_PROGRESS";
  return "IN_PROGRESS";
}

export type Preparation =
  | { ok: true; request: ReturnType<typeof stepRequest>; gas: bigint; fees: FeeQuote; nonce: number }
  | { ok: false; reason: string; suggestedAmount?: bigint; landed?: Hex };

/** Reads everything again right before a step is sent. */
export async function prepareStep(
  reader: Reader, d: LiveDeployment, plan: MigrationPlan, step: MigrationStep, now = Date.now(),
): Promise<Preparation> {
  if (plan.genesisHash !== d.genesisHash || plan.instanceId !== d.instanceId) {
    return { ok: false, reason: "This plan belongs to an earlier deployment. Create a new one." };
  }
  if (now / 1000 > plan.expiresAt) return { ok: false, reason: "This plan expired. Create a new one." };
  if (nextStep(plan)?.id !== step.id) return { ok: false, reason: "Another step has to finish first." };
  if (!(await isQGuardAccount(reader, d, plan.destination))) {
    return { ok: false, reason: "The destination is not the expected QGuard account." };
  }
  if (step.status === "pending" && step.nonce !== undefined) {
    // Opened again by a person. The first attempt may have landed since.
    const landed = await findTransfer(reader, plan, step);
    if (landed) return { ok: false, landed: landed.hash, reason: "The first attempt at this transfer went through after all." };
  }
  const amount = BigInt(step.amount);
  const [fees, nonce, balance] = await Promise.all([
    quoteFees(reader),
    reader.getTransactionCount({ address: plan.source, blockTag: "pending" }),
    reader.getBalance({ address: plan.source }),
  ]);
  if (step.asset.kind === "erc20") {
    const held = await reader.readContract({
      address: step.asset.token!, abi: erc20Abi, functionName: "balanceOf", args: [plan.source],
    });
    if (held < amount) {
      return {
        ok: false, suggestedAmount: held > 0n ? held : undefined,
        reason: `The ${step.asset.symbol} balance is now lower than the planned amount.`,
      };
    }
    const check = await checkTransfer(reader, step.asset.token!, plan.source, plan.destination, amount);
    if (check.status !== "exact") return { ok: false, reason: check.reason };
  }
  const probe = step.asset.kind === "native" ? { ...step, amount: "1" } : step;
  const gas = await estimateStep(reader, plan, probe);
  const reserve = gasReserve([gas], fees);
  const needed = step.asset.kind === "native" ? amount + reserve : reserve;
  if (balance < needed) {
    const free = step.asset.kind === "native" ? spendable(balance, reserve) : 0n;
    return {
      ok: false, suggestedAmount: free > 0n ? free : undefined,
      reason: "Fees or the balance changed, so the planned amount no longer leaves enough QMS for gas.",
    };
  }
  return { ok: true, request: stepRequest(plan, step), gas, fees, nonce };
}

/** Finds the transaction that used a nonce, by searching account history. */
export async function findByNonce(reader: Reader, from: Address, nonce: number, sinceBlock: bigint) {
  const latest = await reader.getBlockNumber({ cacheTime: 0 });
  const used = (blockNumber: bigint) =>
    reader.getTransactionCount({ address: from, blockNumber }).then((count) => count > nonce);
  if (!(await used(latest))) return null;
  let low = sinceBlock;
  let high = latest;
  while (low < high) {
    const middle = (low + high) / 2n;
    if (await used(middle)) high = middle;
    else low = middle + 1n;
  }
  const block = await reader.getBlock({ blockNumber: low, includeTransactions: true });
  return block.transactions.find((tx) => isAddressEqual(tx.from, from) && tx.nonce === nonce) ?? null;
}

/** How far past the suggested nonce to look. A busier wallet is reported as unknown. */
const NONCE_SEARCH = 20;

/** The planned transfer under any nonce from the suggested one on, because wallets may choose their own. */
export async function findTransfer(reader: Reader, plan: MigrationPlan, step: MigrationStep) {
  const from = step.nonce!;
  const count = await reader.getTransactionCount({ address: plan.source, blockTag: "latest" });
  const wanted = stepRequest(plan, step);
  for (let nonce = from; nonce < Math.min(count, from + NONCE_SEARCH); nonce++) {
    const tx = await findByNonce(reader, plan.source, nonce, BigInt(plan.snapshot.number));
    if (tx?.to && isAddressEqual(tx.to, wanted.to) && tx.value === wanted.value && tx.input === wanted.data) return tx;
  }
  return null;
}

/** What to save when the wallet is asked, when it answers, and when a person opens a step again. */
export const askedStep = (step: MigrationStep, nonce: number, now = Date.now()): MigrationStep => ({
  id: step.id, asset: step.asset, amount: step.amount, status: "signing", detail: "", nonce, askedAt: now,
});
export const sentStep = (step: MigrationStep, nonce: number, txHash: Hex, now = Date.now()): MigrationStep => ({
  ...askedStep(step, nonce, now), status: "submitted", txHash,
});
/** Keeps the nonce, so prepareStep looks for the first attempt before a second one is sent. */
export const reopenedStep = (step: MigrationStep): MigrationStep => ({
  id: step.id, asset: step.asset, amount: step.amount, status: "pending", detail: "", nonce: step.nonce,
});

/** A new transaction can take a moment to reach the node that is asked about it. */
const SETTLE_MS = 2 * 60_000;
const UNREADABLE = "The network could not be read. Nothing will be sent again until it can.";
const ASK_WALLET = "Check your wallet's own history. If it shows nothing pending, you can send this transfer again.";

type Reconciled = { step: MigrationStep; observation: TxObservation | null };

/**
 * Brings one step up to date from the chain. It only reads. A transfer that
 * cannot be seen is searched for before anything is offered again.
 */
export async function reconcileStep(
  reader: Reader, plan: MigrationPlan, step: MigrationStep, now = Date.now(),
): Promise<Reconciled> {
  const active: StepStatus[] = ["signing", "submitted", "mined", "finalized", "verified", "unknown"];
  if (!active.includes(step.status)) return { step, observation: null };
  if (!step.txHash) {
    if (step.nonce === undefined) return { step: { ...step, status: "pending", detail: "" }, observation: null };
    return search(reader, plan, step, null, now);
  }
  const observation = await observeTx(reader, step.txHash);
  if (observation.state === "NOT_FOUND") return search(reader, plan, step, observation, now);
  return { step: await fromObservation(reader, step, observation), observation };
}

async function fromObservation(reader: Reader, step: MigrationStep, observation: TxObservation): Promise<MigrationStep> {
  const { state, receipt, detail } = observation;
  if (state === "UNKNOWN" && settled.includes(step.status)) {
    // A read that fails now does not undo what an earlier read proved.
    return { ...step, detail: "The network could not be read just now. This is from an earlier check." };
  }
  const update = (status: StepStatus, text: string): MigrationStep => ({ ...step, status, detail: text, resendable: undefined });
  if (state === "PENDING") return { ...update("submitted", detail), nonce: observation.nonce!, nonceSeen: true };
  if (!receipt || state === "RECONCILE") return update("unknown", detail);

  let seen: Partial<MigrationStep> = { blockNumber: receipt.blockNumber.toString() };
  if (!step.nonceSeen) {
    const tx = await reader.getTransaction({ hash: receipt.transactionHash }).catch(() => null);
    if (tx) seen = { ...seen, nonce: tx.nonce, nonceSeen: true };
  }
  if (receipt.status === "reverted") {
    return state === "FINALIZED_REVERTED"
      ? { ...update("failed", "The transaction reverted and is final. Gas was spent, nothing was moved."), ...seen }
      // Until then its block could be replaced, and the same transaction could succeed in another one.
      : { ...update("submitted", "The transaction reverted. It can be sent again once that is final."), ...seen };
  }
  if (state === "AWAITING_FINALITY") return { ...update("mined", detail), ...seen };
  return { ...update(step.status === "verified" ? "verified" : "finalized", detail), ...seen };
}

async function search(
  reader: Reader, plan: MigrationPlan, step: MigrationStep, observation: TxObservation | null, now: number,
): Promise<Reconciled> {
  const say = (status: StepStatus, detail: string, more: Partial<MigrationStep> = {}): Reconciled => ({
    step: { ...step, resendable: undefined, ...more, status, detail }, observation,
  });
  if (step.nonce === undefined) return say("unknown", observation!.detail, { resendable: true });
  try {
    const found = await findTransfer(reader, plan, step);
    if (found) {
      const adopted: MigrationStep = { ...step, txHash: found.hash, nonce: found.nonce, nonceSeen: true, resendable: undefined };
      const seen = await observeTx(reader, found.hash);
      return seen.receipt
        ? { step: await fromObservation(reader, { ...adopted, status: "submitted" }, seen), observation: seen }
        : { step: { ...adopted, status: "unknown", detail: seen.detail }, observation: seen };
    }
    const [mined, pending] = await Promise.all([
      reader.getTransactionCount({ address: plan.source, blockTag: "latest" }),
      reader.getTransactionCount({ address: plan.source, blockTag: "pending" }),
    ]);
    if (step.nonceSeen && mined > step.nonce) {
      return say("replaced", "A different transaction took its place, so this transfer did not happen.", { txHash: undefined });
    }
    const recent = step.askedAt !== undefined && now - step.askedAt < SETTLE_MS;
    if (step.txHash && recent && mined <= step.nonce) return say("submitted", observation!.detail);
    if (pending > mined) return say("unknown", "This transfer was not found, but a transaction from this wallet is still waiting. Nothing will be sent until it settles.");
    return say("unknown", `The network shows no sign of this transfer. ${recent ? "It may still appear." : ASK_WALLET}`, { resendable: !recent });
  } catch {
    return say("unknown", UNREADABLE);
  }
}

/** Joins what the chain says about a step with the check of its amounts. */
export function settleStep(step: MigrationStep, { verdict, reason }: AssetVerification): MigrationStep {
  if (verdict === "verified") return { ...step, status: "verified", detail: reason };
  if (!["finalized", "verified"].includes(step.status)) return step;
  if (verdict === "failed") return { ...step, status: "failed", detail: reason };
  if (verdict === "unsupported" || step.status === "finalized") return { ...step, status: "finalized", detail: reason };
  return step;
}

// --------------------------------------------------------------- verification

export type Verdict = "verified" | "failed" | "unsupported" | "unknown" | "pending";

export interface AssetVerification {
  stepId: string;
  verdict: Verdict;
  reason: string;
  /** Balances around the transaction's block; null when the RPC could not say. */
  balances: {
    sourceBefore: string; sourceAfter: string; destinationBefore: string; destinationAfter: string;
  } | null;
}

const transferEvent = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

/** Decides one asset from the finalized transaction itself, not from balances alone. */
export async function verifyStep(
  reader: Reader, plan: MigrationPlan, step: MigrationStep, observation: TxObservation | null,
): Promise<AssetVerification> {
  const say = (verdict: Verdict, reason: string, balances: AssetVerification["balances"] = null) => ({
    stepId: step.id, verdict, reason, balances,
  });
  if (step.status === "failed") return say("failed", step.detail);
  if (["pending", "signing", "rejected", "replaced"].includes(step.status)) return say("pending", "Not transferred.");
  if (!observation || !observation.receipt || !observation.finalized) return say("unknown", "Not enough data.");
  if (observation.state !== "FINALIZED_SUCCESS") {
    return observation.state === "AWAITING_FINALITY" ? say("pending", observation.detail) : say("unknown", observation.detail);
  }
  const { receipt } = observation;
  const amount = BigInt(step.amount);
  try {
    const tx = await reader.getTransaction({ hash: receipt.transactionHash });
    const wanted = stepRequest(plan, step);
    if (
      !isAddressEqual(tx.from, plan.source) || !tx.to || !isAddressEqual(tx.to, wanted.to) ||
      tx.value !== wanted.value || tx.input !== wanted.data
    ) {
      return say("failed", "The transaction on chain is not the planned transfer.");
    }
    if (step.asset.kind === "erc20") {
      const moved = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs }).filter(
        (log) => isAddressEqual(log.address, step.asset.token!) &&
          isAddressEqual(log.args.from, plan.source) && isAddressEqual(log.args.to, plan.destination),
      );
      if (moved.length !== 1 || moved[0].args.value !== amount) {
        return say("unsupported", "The token's Transfer event does not match the planned amount.");
      }
    }
    const balanceAt = (address: Address, blockNumber: bigint) =>
      step.asset.kind === "native"
        ? reader.getBalance({ address, blockNumber })
        : reader.readContract({ address: step.asset.token!, abi: erc20Abi, functionName: "balanceOf", args: [address], blockNumber });
    const block = receipt.blockNumber;
    const [sourceBefore, sourceAfter, destinationBefore, destinationAfter] = await Promise.all([
      balanceAt(plan.source, block - 1n), balanceAt(plan.source, block),
      balanceAt(plan.destination, block - 1n), balanceAt(plan.destination, block),
    ]);
    const balances = {
      sourceBefore: `${sourceBefore}`, sourceAfter: `${sourceAfter}`,
      destinationBefore: `${destinationBefore}`, destinationAfter: `${destinationAfter}`,
    };
    const change = destinationAfter - destinationBefore;
    if (change === amount) return say("verified", "Transfer, amount and balance change match.", balances);
    if (change > amount) {
      return say("verified", "Transfer and amount match. The destination also received something else in the same block, which is not counted.", balances);
    }
    if (step.asset.kind === "erc20") {
      const transfers = await reader.getLogs({ address: step.asset.token!, event: transferEvent, blockHash: receipt.blockHash, strict: true });
      const net = transfers.reduce((sum, { args }) =>
        sum + (isAddressEqual(args.to, plan.destination) ? args.value : 0n) - (isAddressEqual(args.from, plan.destination) ? args.value : 0n), 0n);
      return net === change
        ? say("verified", "Transfer and amount match. The destination also sent some of this token in the same block, which its Transfer events explain.", balances)
        : say("unsupported", "Less arrived than the token reported.", balances);
    }
    return say("unknown", "The destination also sent QMS in the same block, so the change cannot be attributed.", balances);
  } catch (error) {
    return say("unknown", `Not enough data: ${error instanceof Error ? error.message.split("\n")[0] : error}`);
  }
}

export interface MigrationProgress {
  plan: MigrationPlan;
  /** By step ID. Null while a step has no transaction. */
  observations: Record<string, TxObservation | null>;
  verifications: AssetVerification[];
}

/** A step a person opened again, whose first attempt landed after all. */
async function adoptLanded(reader: Reader, plan: MigrationPlan, step: MigrationStep): Promise<MigrationStep> {
  if (step.status !== "pending" || step.nonce === undefined) return step;
  // If this cannot be read, the step stays open: prepareStep looks again before it offers a transfer.
  const landed = await findTransfer(reader, plan, step).catch(() => null);
  return landed ? { ...step, status: "submitted", txHash: landed.hash, nonce: landed.nonce, nonceSeen: true } : step;
}

/**
 * Brings a whole plan up to date from the chain. It only reads, so it can run
 * after a crash, on another machine, or as often as needed.
 */
export async function resumePlan(reader: Reader, plan: MigrationPlan, now = Date.now()): Promise<MigrationProgress> {
  const observations: MigrationProgress["observations"] = {};
  const verifications: AssetVerification[] = [];
  const steps: MigrationStep[] = [];
  for (const step of plan.steps) {
    const { step: current, observation } = await reconcileStep(reader, plan, await adoptLanded(reader, plan, step), now);
    const verification = await verifyStep(reader, plan, current, observation);
    observations[step.id] = observation;
    verifications.push(verification);
    steps.push(settleStep(current, verification));
  }
  return { plan: { ...plan, steps }, observations, verifications };
}
