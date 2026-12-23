import { checkNetwork, deployment } from "@/lib/qguard/deployment";
import { readHeads } from "@/lib/qguard/finality";
import { handle, reader } from "@/lib/qguard/server";

export const GET = () =>
  handle(1, async () => {
    const check = await checkNetwork(reader, deployment);
    const heads = check.status === "unreachable" ? null : await readHeads(reader);
    return {
      chainId: deployment.chainId, genesisHash: deployment.genesisHash, instanceId: deployment.instanceId,
      check, latest: heads?.latest ?? null, finalized: heads?.finalized ?? null, contracts: deployment.contracts,
      observedAt: new Date().toISOString(),
    };
  });
