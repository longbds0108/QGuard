import { parseEther, type Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildPlan, observeTx, prepareStep, verifyStep, type MigrationPlan, type PlanAsset } from "qguard-sdk";
import { chain, close, createAccount, d, deploy, finalize, funded, mined, native, newKey, open, reader, sendNext, walletOf, write, type Key } from "./kit";

/** A transfer counts as verified only if each of these is true. Every test makes exactly one of them false. */
beforeAll(async () => {
  await open(8564);
});
afterAll(close);

const accountOf = () => createAccount(newKey(), [newKey(), newKey(), newKey()]);
const verdictOf = async (plan: MigrationPlan, txHash: Hex) => {
  await finalize();
  const observation = await observeTx(reader, txHash);
  const { verdict, reason } = await verifyStep(reader, plan, { ...plan.steps[0], status: "submitted", txHash }, observation);
  return { state: observation.state, verdict, reason };
};
async function nativePlan(amount: string) {
  const [source, destination] = [await funded(), await accountOf()];
  const { plan } = await buildPlan({ reader, deployment: d, source: source.address, destination, assets: [{ asset: native, amount: parseEther(amount) }] });
  return { source, destination, plan };
}
async function tokenPlan() {
  const [source, destination, token] = [await funded(), await accountOf(), await deploy("OddToken")];
  await write(source, token.address, token.abi, "mint", [source.address, 1_000n]);
  const asset: PlanAsset = { kind: "erc20", token: token.address, symbol: "ODD", decimals: 18 };
  const { plan } = await buildPlan({ reader, deployment: d, source: source.address, destination, assets: [{ asset, amount: 100n }] });
  return { source, plan, token };
}
/** Sends what was planned, without the simulation that would refuse it. */
const sendAsPlanned = async (plan: MigrationPlan, source: Key, change: () => Promise<unknown>) => {
  const ready = await prepareStep(reader, d, plan, plan.steps[0]);
  if (!ready.ok) throw new Error(ready.reason);
  await change();
  const hash = await walletOf(source).sendTransaction({ ...ready.request, gas: 200_000n });
  expect((await mined(hash)).status).toBe("success");
  return hash;
};

describe("a transfer is verified only if", () => {
  it("everything matches", async () => {
    const { source, plan } = await tokenPlan();
    const sent = await sendNext(plan, source);
    expect(await verdictOf(plan, sent.steps[0].txHash!)).toMatchObject({ verdict: "verified" });
  });

  it("the transaction is the planned one, not one that moved more", async () => {
    const { source, destination, plan } = await nativePlan("1");
    const hash = await walletOf(source).sendTransaction({ to: destination, value: parseEther("2") });
    await mined(hash);
    expect(await verdictOf(plan, hash)).toMatchObject({ verdict: "failed", reason: expect.stringContaining("not the planned transfer") });
  });

  it("the token announced it", async () => {
    const { source, plan, token } = await tokenPlan();
    const hash = await sendAsPlanned(plan, source, () => write(source, token.address, token.abi, "set", [0n, true]));
    expect(await verdictOf(plan, hash)).toMatchObject({ verdict: "unsupported", reason: expect.stringContaining("Transfer event") });
  });

  it("the whole amount arrived, whatever the token announced", async () => {
    const { source, plan, token } = await tokenPlan();
    const hash = await sendAsPlanned(plan, source, () => write(source, token.address, token.abi, "set", [1n, false]));
    expect(await verdictOf(plan, hash)).toMatchObject({ verdict: "unsupported", reason: expect.stringContaining("Less arrived") });
  });

  it("it succeeded, even if somebody else sent the same amount in that block", async () => {
    const { source, destination, plan } = await nativePlan("1");
    const other = await funded();
    await chain.client.setAutomine(false);
    let hash: Hex;
    try {
      // Too little gas for a contract, so this one reverts.
      hash = await walletOf(source).sendTransaction({ to: destination, value: parseEther("1"), gas: 21_100n });
      await walletOf(other).sendTransaction({ to: destination, value: parseEther("1"), gas: 100_000n });
      await chain.client.mine({ blocks: 1 });
    } finally {
      await chain.client.setAutomine(true);
    }
    expect(await reader.getBalance({ address: destination })).toBe(parseEther("1"));
    const { state, verdict } = await verdictOf(plan, hash);
    expect(state).toBe("FINALIZED_REVERTED");
    expect(verdict).not.toBe("verified");
  });
});
