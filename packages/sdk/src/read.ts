import {
  decodeFunctionResult, encodeFunctionData, multicall3Abi, type Abi, type Address, type Hex,
} from "viem";
import { MULTICALL3, type Reader } from "./chain.ts";

export interface ReadCall {
  address: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
}
export type ReadResult<T> = { ok: true; value: T } | { ok: false; reason: string };

const BATCH = 100;
const reasonOf = (error: unknown) =>
  error instanceof Error ? error.message.split("\n")[0] : String(error);

/**
 * Reads many values at one block. Uses Multicall3 when it has code, otherwise
 * separate calls. A failed read stays a failure; it never becomes zero.
 */
export async function readMany(
  reader: Reader,
  calls: ReadCall[],
  blockNumber: bigint,
): Promise<{ results: ReadResult<unknown>[]; via: "multicall3" | "single" }> {
  if (calls.length === 0) return { results: [], via: "single" };
  const encoded = calls.map(({ address, ...call }) => ({
    target: address,
    allowFailure: true,
    callData: encodeFunctionData(call as Parameters<typeof encodeFunctionData>[0]),
  }));
  const decode = (index: number, data: Hex | undefined): ReadResult<unknown> => {
    if (!data || data === "0x") return { ok: false, reason: "Empty response" };
    try {
      const { abi, functionName, args } = calls[index];
      return { ok: true, value: decodeFunctionResult({ abi, functionName, args, data }) };
    } catch (error) {
      return { ok: false, reason: reasonOf(error) };
    }
  };

  const code = await reader.getCode({ address: MULTICALL3, blockNumber }).catch(() => undefined);
  if (code && code !== "0x") {
    try {
      const results: ReadResult<unknown>[] = [];
      for (let from = 0; from < encoded.length; from += BATCH) {
        const chunk = await reader.readContract({
          address: MULTICALL3,
          abi: multicall3Abi,
          functionName: "aggregate3",
          args: [encoded.slice(from, from + BATCH)],
          blockNumber,
        });
        chunk.forEach(({ success, returnData }, i) =>
          results.push(success ? decode(from + i, returnData) : { ok: false, reason: "Call reverted" }),
        );
      }
      return { results, via: "multicall3" };
    } catch {
      // Fall through to separate reads.
    }
  }
  const results: ReadResult<unknown>[] = [];
  for (let from = 0; from < encoded.length; from += 5) {
    results.push(
      ...(await Promise.all(
        encoded.slice(from, from + 5).map(async ({ target, callData }, i) => {
          try {
            const { data } = await reader.call({ to: target, data: callData, blockNumber });
            return decode(from + i, data);
          } catch (error) {
            return { ok: false, reason: reasonOf(error) } as const;
          }
        }),
      )),
    );
  }
  return { results, via: "single" };
}
