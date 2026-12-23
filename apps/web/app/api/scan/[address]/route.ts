import { deployment } from "@/lib/qguard/deployment";
import { qmsscan } from "@/lib/qguard/explorer";
import { scanAccount } from "@/lib/qguard/scanner";
import { handle, reader, requireAddress, requireNetwork } from "@/lib/qguard/server";

export const GET = (_: Request, { params }: { params: Promise<{ address: string }> }) =>
  handle(10, async () => {
    const address = requireAddress((await params).address);
    await requireNetwork();
    return scanAccount({ reader, explorer: qmsscan, deployment, address });
  });
