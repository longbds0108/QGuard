import { TransactionReceiptNotFoundError, type Hex, type TransactionReceipt } from "viem";
import type { Reader } from "./chain";

/**
 * Where a transaction stands. Success and finality are separate facts: a
 * reverted transaction can be final too.
 */
export type TxState =
  | "PENDING"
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

export async function observeTx(reader: Reader, hash: Hex): Promise<TxObservation> {
  const base = {
    hash, receipt: null, canonicality: "unknown", latest: null, finalized: null,
    observedAt: new Date().toISOString(),
  } as const;
  try {
    let receipt: TransactionReceipt;
    try {
      receipt = await reader.getTransactionReceipt({ hash });
    } catch (error) {
      if (error instanceof TransactionReceiptNotFoundError) {
        return { ...base, state: "PENDING", detail: "Not in a block yet." };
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
