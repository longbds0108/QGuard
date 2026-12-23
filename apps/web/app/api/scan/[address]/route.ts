import { deployment } from "@/lib/qguard/deployment";
import { qmsscan } from "@/lib/qguard/explorer";
import { scanAccount } from "@/lib/qguard/scanner";
import { handle, reader, requireAddress } from "@/lib/qguard/server";

export const GET = (_: Request, { params }: { params: Promise<{ address: string }> }) =>
  handle(10, async () =>
    scanAccount({ reader, explorer: qmsscan, deployment, address: requireAddress((await params).address) }),
  );
