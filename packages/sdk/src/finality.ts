import { TransactionNotFoundError, TransactionReceiptNotFoundError, type Hex, type TransactionReceipt } from "viem";
import type { Reader } from "./chain.ts";
import { QGuardError } from "./errors.ts";

/**
 * Where a transaction stands. Success and finality are separate facts: a
 * reverted transaction can be final too.
 */
export type TxState =
  | "PENDING" // the node holds it, no block has it yet
  | "NOT_FOUND" // the node does not know it
  | "AWAITING_FINALITY"
  | "FINALIZED_SUCCESS"
  | "FINALIZED_REVERTED"
  | "RECONCILE"
  | "UNKNOWN";

export interface Head {
  number: bigint;
  hash: Hex;
  timestamp: bigint;
}
export interface TxObservation {
  hash: Hex;
  state: TxState;
  detail: string;
  receipt: TransactionReceipt | null;
  /** The nonce the transaction really has, once the node has shown it. */
  nonce: number | null;
  canonicality: "canonical" | "not-canonical" | "unknown";
  latest: Head | null;
  finalized: Head | null;
  observedAt: string;
}

export async function readHeads(reader: Reader) {
  // Same endpoint for both. On QMS `safe` equals `finalized`; neither means latest.
  const [latest, finalized] = await Promise.all([
    reader.getBlock({ blockTag: "latest" }),
    reader.getBlock({ blockTag: "finalized" }),
  ]);
  const head = (block: { number: bigint; hash: Hex; timestamp: bigint }): Head => ({
    number: block.number, hash: block.hash, timestamp: block.timestamp,
  });
  return { latest: head(latest), finalized: head(finalized) };
}

async function lookForPending(reader: Reader, hash: Hex, base: Omit<TxObservation, "state" | "detail">): Promise<TxObservation> {
  try {
    const { nonce } = await reader.getTransaction({ hash });
    return { ...base, nonce, state: "PENDING", detail: "Waiting to be put in a block." };
  } catch (error) {
    if (!(error instanceof TransactionNotFoundError)) throw error;
    return {
      ...base, state: "NOT_FOUND",
      detail: "The network does not know this transaction. It can take a few seconds to appear after sending. Otherwise it was dropped or replaced.",
    };
  }
}

export async function observeTx(reader: Reader, hash: Hex): Promise<TxObservation> {
  const base = {
    hash, receipt: null, nonce: null, canonicality: "unknown", latest: null, finalized: null,
    observedAt: new Date().toISOString(),
  } as const;
  try {
    let receipt: TransactionReceipt;
    try {
      receipt = await reader.getTransactionReceipt({ hash });
    } catch (error) {
      if (error instanceof TransactionReceiptNotFoundError) {
        return await lookForPending(reader, hash, base);
      }
      throw error;
    }
    const { latest, finalized } = await readHeads(reader);
    const canonical = await reader.getBlock({ blockNumber: receipt.blockNumber });
    const seen = { ...base, receipt, latest, finalized };
    if (canonical.hash !== receipt.blockHash) {
      return {
        ...seen, state: "RECONCILE", canonicality: "not-canonical",
        detail: "The block that held this transaction is no longer part of the chain. Reading again.",
      };
    }
    if (receipt.blockNumber > finalized.number) {
      const behind = receipt.blockNumber - finalized.number;
      return {
        ...seen, state: "AWAITING_FINALITY", canonicality: "canonical",
        detail: `In block ${receipt.blockNumber}. The finalized head is ${behind} block${behind === 1n ? "" : "s"} behind it.`,
      };
    }
    return {
      ...seen, canonicality: "canonical",
      state: receipt.status === "success" ? "FINALIZED_SUCCESS" : "FINALIZED_REVERTED",
      detail:
        receipt.status === "success"
          ? `Final in block ${receipt.blockNumber}.`
          : `Reverted, and final in block ${receipt.blockNumber}.`,
    };
  } catch (error) {
    return {
      ...base, state: "UNKNOWN",
      detail: `The network could not be read: ${error instanceof Error ? error.message.split("\n")[0] : error}`,
    };
  }
}

export interface WaitOptions {
  /** Milliseconds. Finality took up to 80 seconds in tests, and can pause for longer. */
  timeout?: number;
  pollingInterval?: number;
  signal?: AbortSignal;
}

/**
 * Waits until a transaction is final, whether it succeeded or reverted: check
 * `state`. A TIMEOUT error means only that this is not known yet, so never send
 * again because of one.
 */
export async function waitForFinality(
  reader: Reader, hash: Hex, { timeout = 300_000, pollingInterval = 4_000, signal }: WaitOptions = {},
): Promise<TxObservation> {
  const end = Date.now() + timeout;
  for (;;) {
    signal?.throwIfAborted();
    const seen = await observeTx(reader, hash);
    if (seen.state === "FINALIZED_SUCCESS" || seen.state === "FINALIZED_REVERTED") return seen;
    if (Date.now() + pollingInterval > end) {
      throw new QGuardError("TIMEOUT", `Not final after ${Math.round(timeout / 1000)} seconds. Last seen: ${seen.detail}`);
    }
    await new Promise((done) => setTimeout(done, pollingInterval));
  }
}
