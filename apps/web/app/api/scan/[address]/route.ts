import { scanAccount } from "qguard-sdk";
import { deployment, qmsscan } from "@/lib/qguard/config";
import { handle, reader, requireAddress, requireNetwork } from "@/lib/qguard/server";

export const GET = (_: Request, { params }: { params: Promise<{ address: string }> }) =>
  handle(10, async () => {
    const address = requireAddress((await params).address);
    await requireNetwork();
    return scanAccount({ reader, explorer: qmsscan, deployment, address });
  });
