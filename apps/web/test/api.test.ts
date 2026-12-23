import type { Address } from "viem";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { close, createAccount, d, funded, newKey, open, startFaultyRpc } from "./kit";

let client = 0;
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": `10.0.0.${client}` }) }));

let rpc: Awaited<ReturnType<typeof startFaultyRpc>>;
let source: Address;
let account: Address;
/** Fresh modules, as after a server start, reading through the faulty RPC. */
async function routes(manifest: object = d) {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_MANIFEST", JSON.stringify(manifest));
  vi.stubEnv("NEXT_PUBLIC_RPC_URL", rpc.url);
  const [plan, accounts, transactions, network, scan] = await Promise.all([
    import("../app/api/migrations/plan/route"), import("../app/api/accounts/[address]/route"),
    import("../app/api/transactions/[hash]/route"), import("../app/api/network/route"), import("../app/api/scan/[address]/route"),
  ]);
  const request = {} as Request;
  return {
    plan: (body: unknown) => plan.POST(new Request("http://x", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) })),
    account: (address: string) => accounts.GET(request, { params: Promise.resolve({ address }) }),
    transaction: (hash: string) => transactions.GET(request, { params: Promise.resolve({ hash }) }),
    scan: (address: string) => scan.GET(request, { params: Promise.resolve({ address }) }),
    network: () => network.GET(),
  };
}
const read = async (response: Response) => ({ status: response.status, body: await response.json() });

beforeAll(async () => {
  await open(8563);
  rpc = await startFaultyRpc();
  source = (await funded()).address;
  account = await createAccount(newKey(), [newKey(), newKey(), newKey()]);
});
afterAll(() => {
  rpc?.stop();
  close();
  vi.unstubAllEnvs();
});
beforeEach(() => {
  client++;
  rpc.state.fault = () => null;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("HTTP API", () => {
  it("returns an unsigned plan and rejects bad input", async () => {
    const api = await routes();
    const good = { chainId: 19480, source, destination: account, assets: [{ token: null, amount: "1000" }] };
    expect(await read(await api.plan(good))).toMatchObject({ status: 200, body: { plan: { destination: account, steps: [{ amount: "1000", status: "pending" }] } } });
    const bad: [unknown, number][] = [
      ["nonsense", 400], ["null", 400], [{ ...good, chainId: 1 }, 400], [{ ...good, source: "0x1" }, 400], [{ ...good, assets: [] }, 400],
      [{ ...good, assets: [{ token: null, amount: "-1" }] }, 400], [{ ...good, assets: [{ token: null, amount: 5 }] }, 400], [{ ...good, assets: [null] }, 400],
    ];
    for (const [body, status] of bad) {
      client++; // A plan costs ten requests of the limit.
      expect((await api.plan(body)).status, JSON.stringify(body)).toBe(status);
    }
    client++;
    expect((await api.plan("x".repeat(9_000))).status).toBe(413);
    expect((await api.plan({ ...good, destination: newKey().address })).status).toBe(422);
    expect((await api.account(newKey().address)).status).toBe(404);
    expect((await api.transaction("0x12")).status).toBe(400);
  });

  it("limits requests per client", async () => {
    const api = await routes();
    const answers = [];
    for (let i = 0; i < 31; i++) answers.push(await api.transaction("0x12"));
    expect(answers.at(-2)!.status).toBe(400);
    expect(answers.at(-1)!.status).toBe(429);
    expect(Number(answers.at(-1)!.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("after a testnet reset it stops answering from the old manifest", async () => {
    const api = await routes({ ...d, genesisHash: `0x${"77".repeat(32)}` });
    const answers = await Promise.all([
      api.plan({ chainId: 19480, source, destination: account, assets: [{ token: null, amount: "1000" }] }),
      api.account(account), api.scan(source), api.transaction(`0x${"ab".repeat(32)}`),
    ]);
    for (const answer of answers) expect(await read(answer)).toMatchObject({ status: 503, body: { error: expect.stringContaining("restarted") } });
    expect((await read(await api.network())).body.check.status).toBe("genesis-mismatch");
  });

  it("does not blame the token when the RPC fails", async () => {
    const api = await routes();
    await api.network();
    const token = d.testTokens[0].address;
    const body = { chainId: 19480, source, destination: account, assets: [{ token, amount: "max" }] };
    rpc.state.fault = (method, params) => (method === "eth_call" && JSON.stringify(params).toLowerCase().includes(token.slice(2).toLowerCase()) ? "502" : null);
    expect((await api.plan(body)).status).toBe(502);
    rpc.state.fault = () => null;
    expect((await api.plan({ ...body, assets: [{ token: d.contracts.ecdsaValidator.address, amount: "max" }] })).status).toBe(422);
  });

  it("does not present an unknown hash as a pending transaction", async () => {
    const api = await routes();
    expect(await read(await api.transaction(`0x${"ab".repeat(32)}`))).toMatchObject({ status: 200, body: { state: "NOT_FOUND", evidenceLevel: "RPC_OBSERVED" } });
  });
});
