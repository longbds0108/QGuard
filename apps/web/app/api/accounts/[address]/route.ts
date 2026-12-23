import { readAccount } from "@/lib/qguard/account";
import { deployment, isLive } from "@/lib/qguard/deployment";
import { ApiError, handle, reader, requireAddress, requireNetwork } from "@/lib/qguard/server";

export const GET = (_: Request, { params }: { params: Promise<{ address: string }> }) =>
  handle(2, async () => {
    const address = requireAddress((await params).address);
    if (!isLive(deployment)) throw new ApiError(503, "QGuard is not deployed on this network yet.");
    await requireNetwork();
    const account = await readAccount(reader, deployment, address);
    if (!account) throw new ApiError(404, "This is not a QGuard account.");
    return { ...account, authentication: account.signer ? "ECDSA" : "unknown", quantumResistant: false };
  });
