import { TransactionReceiptNotFoundError, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import type { Reader } from "../lib/qguard/chain";
import { checkNetwork, type Deployment } from "../lib/qguard/deployment";
import { explain } from "../lib/qguard/errors";
import { observeTx } from "../lib/qguard/finality";
import {
  gasReserve, nextStep, planId, planStatus, spendable, verifyStep, type MigrationPlan, type StepStatus,
} from "../lib/qguard/migration";
import { classifyCode, findingsFor, type Scan } from "../lib/qguard/scanner";

const A = "0x00000000000000000000000000000000000000aa" as Address;
const B = "0x00000000000000000000000000000000000000bb" as Address;
const h = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

const notDeployed: Deployment = {
  status: "not-deployed", chainId: 19480, genesisHash: h(1), instanceId: null, contracts: null, testTokens: [],
};

const plan = (...statuses: StepStatus[]): MigrationPlan => ({
  schemaVersion: "1.1", id: h(9), chainId: 19480, genesisHash: h(1), instanceId: h(2), source: A, destination: B,
  snapshot: { number: "10", hash: h(10) }, createdAt: "", expiresAt: 0,
  steps: statuses.map((status, i) => ({
    id: `${i}`, asset: { kind: "native", token: null, symbol: "QMS", decimals: 18 }, amount: "5", status, detail: "",
  })),
});

interface Fake { receipt?: { blockNumber: bigint; blockHash: Hex; status: "success" | "reverted" } | null; latest?: bigint; finalized?: bigint; canonical?: Hex; down?: boolean }
const fake = ({ receipt = null, latest = 100n, finalized = 98n, canonical, down }: Fake) =>
  ({
    getTransactionReceipt: async () => {
      if (down) throw new Error("request timed out");
      if (!receipt) throw new TransactionReceiptNotFoundError({ hash: h(5) });
      return { ...receipt, transactionHash: h(5), logs: [] };
    },
    getBlock: async ({ blockTag, blockNumber }: { blockTag?: string; blockNumber?: bigint }) => {
      const number = blockNumber ?? (blockTag === "latest" ? latest : finalized);
      return { number, hash: blockNumber !== undefined && canonical ? canonical : h(Number(number)), timestamp: number * 10n };
    },
  }) as unknown as Reader;
const mined = (blockNumber: bigint, status: "success" | "reverted" = "success") => ({ blockNumber, blockHash: h(Number(blockNumber)), status });

describe("finality", () => {
  it("FIN-01: mined is not final", async () => {
    const seen = await observeTx(fake({ receipt: mined(99n) }), h(5));
    expect(seen.state).toBe("AWAITING_FINALITY");
    expect(seen.detail).toContain("1 block behind");
  });
  it("FIN-02: final when canonical and at or below the finalized head", async () => {
    expect((await observeTx(fake({ receipt: mined(98n) }), h(5))).state).toBe("FINALIZED_SUCCESS");
  });
  it("FIN-03: a timeout is unknown, never success", async () => {
    const seen = await observeTx(fake({ down: true }), h(5));
    expect(seen.state).toBe("UNKNOWN");
    expect(seen.detail).toContain("timed out");
  });
  it("QMS-08: a stalled finalized head keeps waiting however far latest moves", async () => {
    for (const latest of [120n, 5_000n, 1_000_000n]) {
      expect((await observeTx(fake({ receipt: mined(99n), latest }), h(5))).state).toBe("AWAITING_FINALITY");
    }
  });
  it("FIN-04 / QMS-10: a different canonical hash means reconcile", async () => {
    const seen = await observeTx(fake({ receipt: mined(98n), canonical: h(777) }), h(5));
    expect(seen).toMatchObject({ state: "RECONCILE", canonicality: "not-canonical" });
    expect((await verifyStep({} as Reader, plan("finalized"), plan("finalized").steps[0], seen)).verdict).toBe("unknown");
  });
  it("QMS-09: reverted can be final and is still a failure", async () => {
    expect((await observeTx(fake({ receipt: mined(98n, "reverted") }), h(5))).state).toBe("FINALIZED_REVERTED");
  });
  it("reports a missing receipt as pending", async () => {
    expect((await observeTx(fake({}), h(5))).state).toBe("PENDING");
  });
});

describe("network identity", () => {
  const reader = (chainId: number, hash: Hex) =>
    ({ getChainId: async () => chainId, getBlock: async () => ({ hash }) }) as unknown as Reader;
  it("QMS-01: right chain ID with another genesis blocks writing", async () => {
    expect(await checkNetwork(reader(19480, h(66)), notDeployed)).toEqual({ status: "genesis-mismatch", genesisHash: h(66) });
  });
  it("wrong chain, missing deployment and dead RPC are told apart", async () => {
    expect((await checkNetwork(reader(1, h(1)), notDeployed)).status).toBe("wrong-chain");
    expect((await checkNetwork(reader(19480, h(1)), notDeployed)).status).toBe("not-deployed");
    const dead = { getChainId: async () => { throw new Error("no"); }, getBlock: async () => ({}) } as unknown as Reader;
    expect((await checkNetwork(dead, notDeployed)).status).toBe("unreachable");
  });
});

describe("fees", () => {
  const fees = (baseFee: bigint) => ({ baseFee, maxPriorityFeePerGas: 3n, maxFeePerGas: baseFee * 2n + 3n });
  it("QMS-05: the reserve follows the base fee", () => {
    expect(gasReserve([100n], fees(7n))).toBe(2125n); // 100 * 17 * 1.25
    expect(gasReserve([100n], fees(70n))).toBeGreaterThan(gasReserve([100n], fees(7n)));
    expect(gasReserve([100n, 50n], fees(7n))).toBe(3187n);
  });
  it("QMS-06: the maximum never goes below zero", () => {
    expect(spendable(10n, 4n)).toBe(6n);
    expect(spendable(4n, 4n)).toBe(0n);
    expect(spendable(3n, 4n)).toBe(0n);
  });
});

describe("plan state", () => {
  it("offers nothing while a step may be in flight", () => {
    for (const status of ["signing", "submitted", "unknown"] as const) {
      expect(nextStep(plan("verified", status, "pending"))).toBeNull();
    }
  });
  it("MIG-04: resumes at the step that failed and skips the finished one", () => {
    const partial = plan("verified", "failed", "pending");
    expect(planStatus(partial)).toBe("PARTIAL");
    expect(nextStep(partial)?.id).toBe("1");
  });
  it("derives every status", () => {
    expect(planStatus(plan("pending", "pending"))).toBe("READY");
    expect(planStatus(plan("mined", "pending"))).toBe("IN_PROGRESS");
    expect(planStatus(plan("finalized"))).toBe("IN_PROGRESS");
    expect(planStatus(plan("verified", "verified"))).toBe("VERIFIED");
    expect(planStatus(plan("failed", "rejected"))).toBe("FAILED");
    expect(nextStep(plan("verified"))).toBeNull();
  });
  it("changes its ID with any term of the plan", () => {
    const base = plan("pending");
    const id = planId(base);
    expect(planId({ ...base, destination: A })).not.toBe(id);
    expect(planId({ ...base, genesisHash: h(3) })).not.toBe(id);
    expect(planId({ ...base, instanceId: h(3) })).not.toBe(id);
    expect(planId({ ...base, expiresAt: 1 })).not.toBe(id);
    expect(planId({ ...base, steps: [{ ...base.steps[0], amount: "6" }] })).not.toBe(id);
    expect(planId({ ...base, steps: [{ ...base.steps[0], status: "verified" }] })).toBe(id);
  });
});

describe("scanner rules", () => {
  it("recognizes account types from bytecode", () => {
    expect(classifyCode(undefined, notDeployed).type).toBe("eoa");
    expect(classifyCode("0x", notDeployed).type).toBe("eoa");
    expect(classifyCode(`0xef0100${B.slice(2)}`, notDeployed)).toEqual({ type: "delegated", delegate: B });
    expect(classifyCode("0x6001", notDeployed).type).toBe("contract");
  });
  it("UI-02: an unread balance is reported as unknown", () => {
    const scan = {
      accountType: "eoa", block: { number: 1n }, keyExposure: { status: "notObservedWithinCoverage" }, approvals: [], nfts: null,
      tokens: [{ balance: null }],
    } as unknown as Scan;
    const titles = findingsFor(scan).map(({ title }) => title);
    expect(titles).toContain("1 token balance could not be read");
    expect(titles.join(" ")).not.toMatch(/\bsafe\b/i);
  });
});

describe("errors", () => {
  it("names what happened", () => {
    expect(explain({ code: 4001, message: "User rejected" }).kind).toBe("rejected");
    expect(explain(new Error("insufficient funds for gas * price + value")).kind).toBe("funds");
    expect(explain({ code: -32003, message: "transaction type not supported" }).kind).toBe("unsupported"); // QMS-04
    expect(explain(new Error("HTTP request failed. Status: 429")).kind).toBe("rate-limit"); // QMS-03
    expect(explain(new Error("fetch failed")).kind).toBe("network");
  });
});
