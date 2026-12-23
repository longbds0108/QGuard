import { isHash } from "viem";
import { observeTx } from "@/lib/qguard/finality";
import { ApiError, handle, reader, requireNetwork } from "@/lib/qguard/server";

export const GET = (_: Request, { params }: { params: Promise<{ hash: string }> }) =>
  handle(2, async () => {
    const { hash } = await params;
    if (!isHash(hash)) throw new ApiError(400, "hash: Enter a transaction hash.");
    await requireNetwork();
    return { evidenceLevel: "RPC_OBSERVED", ...(await observeTx(reader, hash)) };
  });
