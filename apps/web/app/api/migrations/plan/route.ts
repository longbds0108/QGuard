import { erc20Abi } from "viem";
import { deployment, isLive } from "@/lib/qguard/deployment";
import { isEndpointFailure } from "@/lib/qguard/errors";
import { buildPlan, PlanError, type PlanAsset } from "@/lib/qguard/migration";
import { ApiError, handle, reader, requireAddress, requireNetwork } from "@/lib/qguard/server";

const MAX_BYTES = 8_192;
const MAX_ASSETS = 25;

/** Returns an unsigned plan. Nothing is stored, and nothing is ever sent from here. */
export const POST = (request: Request) =>
  handle(10, async () => {
    const text = await request.text();
    if (text.length > MAX_BYTES) throw new ApiError(413, "The request is too large.");
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text);
      if (typeof body !== "object" || body === null) throw new Error();
    } catch {
      throw new ApiError(400, "Send a JSON object.");
    }
    if (body.chainId !== deployment.chainId) throw new ApiError(400, `chainId: Only ${deployment.chainId} is supported.`);
    const source = requireAddress(body.source, "source");
    const destination = requireAddress(body.destination, "destination");
    const wanted = body.assets;
    if (!Array.isArray(wanted) || wanted.length === 0 || wanted.length > MAX_ASSETS) {
      throw new ApiError(400, `assets: Send 1 to ${MAX_ASSETS} assets.`);
    }
    if (!isLive(deployment)) throw new ApiError(503, "QGuard is not deployed on this network yet.");
    await requireNetwork();

    const assets = await Promise.all(
      (wanted as { token?: unknown; amount?: unknown }[]).map(async (item) => {
        const { token = null, amount } = item ?? {};
        if (amount !== "max" && !(typeof amount === "string" && /^[1-9]\d{0,77}$/.test(amount))) {
          throw new ApiError(400, 'amount: Send a whole number of base units as a string, or "max".');
        }
        const value = amount === "max" ? ("max" as const) : BigInt(amount);
        if (token === null) {
          return { asset: { kind: "native", token: null, symbol: "QMS", decimals: 18 } satisfies PlanAsset, amount: value };
        }
        const address = requireAddress(token, "token");
        const read = { address, abi: erc20Abi } as const;
        const [symbol, decimals] = await Promise.all([
          reader.readContract({ ...read, functionName: "symbol" }),
          reader.readContract({ ...read, functionName: "decimals" }),
        ]).catch((error) => {
          if (isEndpointFailure(error)) throw error;
          throw new ApiError(422, `${address} does not answer like an ERC-20 token.`);
        });
        return { asset: { kind: "erc20", token: address, symbol: symbol.slice(0, 20), decimals } satisfies PlanAsset, amount: value };
      }),
    );
    try {
      return await buildPlan({ reader, deployment, source, destination, assets });
    } catch (error) {
      if (error instanceof PlanError) throw new ApiError(422, error.message);
      throw error;
    }
  });
