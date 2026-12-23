import {
  encodeAbiParameters, encodeFunctionData, erc20Abi, isAddressEqual, keccak256, parseEventLogs,
  type Address, type Hex,
} from "viem";
import { isQGuardAccount } from "./account";
import type { Reader } from "./chain";
import type { LiveDeployment } from "./deployment";
import { observeTx, type TxObservation } from "./finality";
import { readMany } from "./read";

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
  /** Nonce the wallet was asked to use; lets a lost hash be found again. */
  nonce?: number;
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

export class PlanError extends Error {}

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
  if (!(await isQGuardAccount(reader, d, destination))) {
    throw new PlanError("The destination is not a deployed QGuard account. Nothing can be sent to it.");
  }
  const block = await reader.getBlock({ blockTag: "latest" });
  const fees = await quoteFees(reader);
  const warnings: string[] = [];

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
  | { ok: false; reason: string; suggestedAmount?: bigint };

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

/**
 * Brings one step up to date from the chain. It only reads. A hash that
 * disappeared is looked up by nonce before anything is offered again.
 */
export async function reconcileStep(
  reader: Reader, plan: MigrationPlan, step: MigrationStep,
): Promise<{ step: MigrationStep; observation: TxObservation | null }> {
  const update = (status: StepStatus, detail: string, more: Partial<MigrationStep> = {}) => ({
    ...step, ...more, status, detail,
  });
  const active: StepStatus[] = ["signing", "submitted", "mined", "finalized", "verified", "unknown"];
  if (!active.includes(step.status)) return { step, observation: null };

  if (!step.txHash) {
    if (step.nonce === undefined) return { step: update("pending", ""), observation: null };
    try {
      const pending = await reader.getTransactionCount({ address: plan.source, blockTag: "pending" });
      if (pending <= step.nonce) {
        return {
          step: update("unknown", "No transaction hash was saved, and none is visible on the network. If your wallet shows nothing pending, you can send this step again."),
          observation: null,
        };
      }
      return await adopt(reader, plan, step, "The wallet request finished while this page was closed.");
    } catch {
      return { step: update("unknown", "The network could not be read. Nothing will be sent again until it can."), observation: null };
    }
  }

  const observation = await observeTx(reader, step.txHash);
  switch (observation.state) {
    case "PENDING": {
      if (step.nonce !== undefined) {
        try {
          const mined = await reader.getTransactionCount({ address: plan.source, blockTag: "latest" });
          if (mined > step.nonce) return await adopt(reader, plan, step, "The wallet replaced this transaction.");
        } catch {
          return { step: update("unknown", "The network could not be read. Nothing will be sent again until it can."), observation };
        }
      }
      return { step: update("submitted", observation.detail), observation };
    }
    case "AWAITING_FINALITY":
      return observation.receipt!.status === "success"
        ? { step: update("mined", observation.detail, { blockNumber: observation.receipt!.blockNumber.toString() }), observation }
        : { step: update("failed", "The transaction reverted. Gas was spent, nothing was moved."), observation };
    case "FINALIZED_REVERTED":
      return { step: update("failed", "The transaction reverted and is final. Gas was spent, nothing was moved."), observation };
    case "FINALIZED_SUCCESS":
      return {
        step: update(step.status === "verified" ? "verified" : "finalized", observation.detail, {
          blockNumber: observation.receipt!.blockNumber.toString(),
        }),
        observation,
      };
    default:
      return { step: update("unknown", observation.detail), observation };
  }
}

async function adopt(reader: Reader, plan: MigrationPlan, step: MigrationStep, why: string) {
  const found = await findByNonce(reader, plan.source, step.nonce!, BigInt(plan.snapshot.number));
  if (!found) {
    return { step: { ...step, status: "unknown" as const, detail: `${why} The transaction that took its place could not be found yet.` }, observation: null };
  }
  const wanted = stepRequest(plan, step);
  const same = found.to !== null && isAddressEqual(found.to, wanted.to) && found.value === wanted.value && found.input === wanted.data;
  if (same) {
    return reconcileStep(reader, plan, { ...step, txHash: found.hash, nonce: undefined, status: "submitted" });
  }
  return {
    step: {
      ...step, txHash: undefined, status: "replaced" as const,
      detail: `${why} A different transaction used its place, so this transfer did not happen.`,
    },
    observation: null,
  };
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
    return step.asset.kind === "erc20"
      ? say("unsupported", "Less arrived than the token reported.", balances)
      : say("unknown", "The destination also sent QMS in the same block, so the change cannot be attributed.", balances);
  } catch (error) {
    return say("unknown", `Not enough data: ${error instanceof Error ? error.message.split("\n")[0] : error}`);
  }
}
