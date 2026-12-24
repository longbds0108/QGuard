import { bytesToHex, isAddressEqual, type Address, type Hex } from "viem";
import { readAccount, type AccountState } from "./account.ts";
import { createReader, qmsTestnet, type Reader } from "./chain.ts";
import { checkNetwork, isLive, requireNetwork, requireVersion, testnetDeployment, type Deployment, type LiveDeployment } from "./deployment.ts";
import { QGuardError, toQGuardError } from "./errors.ts";
import { createQmsscan, type Explorer } from "./explorer.ts";
import { observeTx, readHeads, waitForFinality, type WaitOptions } from "./finality.ts";
import { checkAddress } from "./format.ts";
import {
  buildPlan, checkTransfer, estimateStep, gasReserve, nextStep, prepareStep, quoteFees, resumePlan,
  type MigrationPlan, type MigrationProgress, type PlanAsset, type TransferCheck,
} from "./migration.ts";
import * as operations from "./operations.ts";
import type { AccountSetup, Operation } from "./operations.ts";
import { rpcPoolOf, type RpcEndpoint, type RpcHealth } from "./rpc.ts";
import { buildReport, reportToMarkdown } from "./report.ts";
import { scanAccount } from "./scanner.ts";

export interface QGuardClientOptions {
  /** One endpoint, or several with the main one first. The known QMS endpoints when left out. */
  rpcUrl?: string | readonly RpcEndpoint[];
  /** Any viem public client; it wins over `rpcUrl`. Without failover unless `createReader` made it. */
  reader?: Reader;
  /** The QMS Testnet deployment unless you run your own. */
  deployment?: Deployment;
  explorer?: Explorer;
}

const address = (value: string, name = "address"): Address => {
  const checked = checkAddress(value);
  if ("problem" in checked) throw new QGuardError("INVALID_INPUT", `${name} is not a valid address.`);
  return checked.address;
};

/** Every method of a group rejects with a QGuardError and nothing else. */
function typedErrors<T extends Record<string, (...args: never[]) => Promise<unknown>>>(group: T): T {
  return Object.fromEntries(
    Object.entries(group).map(([name, run]) => [
      name,
      async (...args: never[]) => {
        try {
          return await run(...args);
        } catch (error) {
          throw toQGuardError(error);
        }
      },
    ]),
  ) as T;
}

/** Reads only. It holds no key, and nothing in it can sign or send. */
export function createQGuardClient(options: QGuardClientOptions = {}) {
  const deployment = options.deployment ?? testnetDeployment;
  const reader: Reader = options.reader ?? createReader(options.rpcUrl, { genesisHash: deployment.genesisHash });
  const explorer = options.explorer ?? createQmsscan();

  const live = (): LiveDeployment => {
    // This client speaks V1. A V2 account needs the functions in recovery-account.ts.
    requireVersion(deployment, "1");
    if (!isLive(deployment)) throw new QGuardError("NOT_DEPLOYED", "QGuard is not deployed on this network.");
    return deployment;
  };
  const account = async (value: string): Promise<AccountState> => {
    const state = await readAccount(reader, live(), address(value));
    if (!state) throw new QGuardError("NOT_A_QGUARD_ACCOUNT", `${value} is not a QGuard account.`);
    return state;
  };
  const scan = (value: string, extraTokens: Address[] = []) =>
    scanAccount({ reader, explorer, deployment, address: address(value), extraTokens });

  const network = typedErrors({
    /** Chain, genesis and contract code against the manifest. Does not throw on a mismatch; see `status`. */
    checkCompatibility: async () => checkNetwork(reader, deployment),
    verifyChainId: async () => (await reader.getChainId()) === deployment.chainId,
    /** Asks every endpoint and compares them. Null for a client without failover. */
    getHealth: async (): Promise<RpcHealth | null> => (await rpcPoolOf(reader)?.check()) ?? null,
    verifyGenesis: async () => (await reader.getBlock({ blockNumber: 0n })).hash === deployment.genesisHash,
  });

  const scanner = typedErrors({
    scanAccount: scan,
    getAssets: async (who: string, extraTokens?: Address[]) => {
      const { native, tokens, nfts, coverage, block } = await scan(who, extraTokens);
      return { native, tokens, nfts, coverage, block };
    },
    getKnownApprovals: async (who: string) => {
      const { approvals, coverage, block } = await scan(who);
      return { approvals, coverage, block };
    },
    detectKeyExposure: async (who: string) => (await scan(who)).keyExposure,
    /** What the scan could and could not read. An empty result means nothing without it. */
    getScanCoverage: async (who: string) => (await scan(who)).coverage,
  });

  const smartAccount = typedErrors({
    getAccount: account,
    getNonce: async (who: string) => (await account(who)).nonce,
    getKeyEpoch: async (who: string) => (await account(who)).keyEpoch,
    getValidator: async (who: string) => {
      const { validator, signer } = await account(who);
      return { validator, signer, type: signer ? ("ECDSA" as const) : ("unknown" as const), quantumResistant: false as const };
    },
    predictAccountAddress: async (setup: AccountSetup, salt: Hex) => operations.predictAddress(reader, live(), setup, salt),
  });

  const migration = typedErrors({
    createMigrationPlan: async (input: { source: string; destination: string; assets: { asset: PlanAsset; amount: bigint | "max" }[] }) => {
      await requireNetwork(reader, deployment, "read");
      return buildPlan({
        reader, deployment: live(), source: address(input.source, "source"), destination: address(input.destination, "destination"), assets: input.assets,
      });
    },
    /** Runs every open transfer against the current state. Sends nothing. */
    simulateMigration: async (plan: MigrationPlan) =>
      Promise.all(plan.steps.filter(({ status }) => status === "pending").map(async (step) => {
        const amount = BigInt(step.amount);
        const check: TransferCheck = step.asset.kind === "erc20"
          ? await checkTransfer(reader, step.asset.token!, plan.source, plan.destination, amount)
          : await estimateStep(reader, plan, { asset: step.asset, amount: "1" }).then(
            async () => (await reader.getBalance({ address: plan.source })) >= amount
              ? { status: "exact" as const } : { status: "unsupported" as const, reason: "The source holds less QMS than planned." },
          );
        return { stepId: step.id, symbol: step.asset.symbol, ...check };
      })),
    /** The highest fee for the open transfers, and what the plan keeps back for it. */
    estimateMigrationFee: async (plan: MigrationPlan) => {
      const fees = await quoteFees(reader);
      const open = plan.steps.filter(({ status }) => status === "pending");
      const gasLimits = await Promise.all(open.map((step) => estimateStep(reader, plan, step.asset.kind === "native" ? { ...step, amount: "1" } : step)));
      return {
        fees, gasLimits, highestFee: gasLimits.reduce((sum, gas) => sum + gas, 0n) * fees.maxFeePerGas, reserve: gasReserve(gasLimits, fees),
      };
    },
    /** Finds out from the chain where a plan stands. Save the plan it returns. */
    resumeMigration: async (plan: MigrationPlan): Promise<MigrationProgress & { next: MigrationPlan["steps"][number] | null }> => {
      await requireNetwork(reader, deployment, "read");
      const progress = await resumePlan(reader, plan);
      return { ...progress, next: nextStep(progress.plan) };
    },
    /** True only if every transfer is final and its amount arrived. */
    verifyMigration: async (plan: MigrationPlan) => {
      await requireNetwork(reader, deployment, "read");
      const progress = await resumePlan(reader, plan);
      return { ...progress, verified: progress.verifications.every(({ verdict }) => verdict === "verified") };
    },
    exportMigrationReport: async (progress: MigrationProgress) => {
      const { plan, observations, verifications } = progress;
      const [state, source] = await Promise.all([account(plan.destination).catch(() => null), scan(plan.source).catch(() => null)]);
      const report = buildReport({
        plan, observations, verifications, account: state,
        rpcUrl: rpcPoolOf(reader)?.health().active ?? reader.transport.url ?? "a custom client",
        // Null means "not checked", which an empty list would hide.
        approvals: source?.coverage.some(({ item, status }) => item === "Token approvals" && status !== "unavailable") ? source.approvals : null,
        coverage: source?.coverage ?? [],
      });
      return { report, json: JSON.stringify(report, null, 2), markdown: reportToMarkdown(report) };
    },
  });

  const finality = typedErrors({
    getFinalizedBlock: async () => (await readHeads(reader)).finalized,
    getTransactionStatus: async (hash: Hex) => observeTx(reader, hash),
    waitForFinality: async (hash: Hex, wait?: WaitOptions) => waitForFinality(reader, hash, wait),
    /** Whether the receipt's block is part of the finalized chain. */
    verifyCanonicalReceipt: async (hash: Hex) => {
      const { receipt, canonicality, state, finalized, detail } = await observeTx(reader, hash);
      return { final: state === "FINALIZED_SUCCESS" || state === "FINALIZED_REVERTED", succeeded: receipt ? receipt.status === "success" : null, canonicality, receipt, finalized, detail };
    },
  });

  return { reader, deployment, chain: qmsTestnet, network, scanner, account: smartAccount, migration, finality };
}
export type QGuardClient = ReturnType<typeof createQGuardClient>;

/** Ready for a wallet's sendTransaction. Nothing has been sent. */
export interface PreparedTransaction {
  chainId: number;
  account: Address;
  to: Address;
  data: Hex;
  value: bigint;
  gas: bigint;
  nonce: number;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}

const PROPOSAL_MARGIN = 7n * 86_400n;

/**
 * Prepares changes. Each method checks the current state and returns an
 * unsigned operation. You collect its signatures, call `prepareTransaction`,
 * and send the result with your own wallet. No method signs or sends.
 */
export function createQGuardActions(client: QGuardClient) {
  const { reader } = client;
  const live = async () => {
    requireVersion(client.deployment, "1");
    await requireNetwork(reader, client.deployment);
    return client.deployment as LiveDeployment;
  };
  const owned = async (who: string) => {
    const [d, state] = [await live(), await client.account.getAccount(who)];
    return { d, state, owner: operations.ownerOf(state), context: await operations.signingContext(reader, d, state.address) };
  };
  /** A contract cannot sign for the ECDSA validator, and a wrong key would lock the account. */
  const usableKey = async (value: string, state?: AccountState) => {
    const key = address(value, "newSigner");
    const code = await reader.getCode({ address: key });
    if (code && code !== "0x" && !code.toLowerCase().startsWith("0xef0100")) {
      throw new QGuardError("INVALID_INPUT", "The new key address holds a contract. Use an address that can sign.");
    }
    if (state?.signer && isAddressEqual(state.signer, key)) throw new QGuardError("INVALID_INPUT", "This is already the account's key.");
    if (state?.guardians.some((guardian) => isAddressEqual(guardian, key))) throw new QGuardError("INVALID_INPUT", "A guardian address should not become the key.");
    return key;
  };
  const freeze = async (who: string, frozen: boolean, by: "owner" | "guardian") => {
    if (by === "guardian") {
      await live();
      return operations.voteFreeze((await client.account.getAccount(who)).address, frozen);
    }
    const { context, owner } = await owned(who);
    return operations.setFrozen(context, owner, frozen);
  };
  const guarded = async (who: string) => {
    const d = await live();
    return { d, state: await client.account.getAccount(who) };
  };

  return typedErrors({
    createAccount: async (setup: AccountSetup, salt: Hex = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))) => {
      const d = await live();
      await usableKey(setup.signer);
      if (setup.guardians.some((guardian) => isAddressEqual(guardian, setup.signer))) {
        throw new QGuardError("INVALID_INPUT", "The account's own key should not also be a guardian.");
      }
      const account = await operations.predictAddress(reader, d, setup, salt);
      const operation = operations.createAccount(d, account, setup, salt, bytesToHex(crypto.getRandomValues(new Uint8Array(32))));
      return { ...operation, salt };
    },
    executeSignedCall: async (who: string, call: { target: Address; value?: bigint; data?: Hex }) => {
      const { context, owner } = await owned(who);
      return operations.executeSigned(context, owner, { target: address(call.target, "target"), value: call.value ?? 0n, data: call.data ?? "0x" });
    },
    /** Needs two signatures: the current key approves, the new key proves it is held. */
    rotateValidator: async (who: string, newSigner: string) => {
      const { d, state, context, owner } = await owned(who);
      return operations.rotateValidator(context, d, owner, await usableKey(newSigner, state));
    },
    updateGuardians: async (who: string, set: { guardians: readonly Address[]; threshold: bigint }) => {
      const { context, owner } = await owned(who);
      return operations.updateGuardians(context, owner, set);
    },
    /** By the owner key at once, or as one guardian's vote. */
    freezeAccount: async (who: string, by: "owner" | "guardian" = "owner") => freeze(who, true, by),
    unfreezeAccount: async (who: string, by: "owner" | "guardian" = "owner") => freeze(who, false, by),
    /** The new key does not sign here. Confirm it with its owner: a wrong one locks the account. */
    proposeRecovery: async (who: string, newSigner: string, expiry?: bigint) => {
      const { d, state } = await guarded(who);
      const { timestamp } = await reader.getBlock({ blockTag: "latest" });
      return operations.proposeRecovery(d, state.address, await usableKey(newSigner, state), expiry ?? timestamp + state.recoveryDelay + PROPOSAL_MARGIN);
    },
    approveRecovery: async (who: string, proposalId: Hex) => operations.approveRecovery((await guarded(who)).state.address, proposalId),
    /** The owner key stops a recovery at once. A guardian adds one vote to stop it. */
    cancelRecovery: async (who: string, proposalId: Hex, by: "owner" | "guardian" = "owner") => {
      if (by === "guardian") return operations.voteCancelRecovery((await guarded(who)).state.address, proposalId);
      const { context, owner } = await owned(who);
      return operations.cancelRecovery(context, owner, proposalId);
    },
    /** Anyone may send this once the delay has passed. */
    finalizeRecovery: async (who: string, proposalId: Hex) => operations.executeRecovery((await guarded(who)).state.address, proposalId),

    /** Checks the signatures, simulates, and adds gas, fees and nonce. */
    prepareTransaction: async (operation: Operation, from: string, signatures: readonly Hex[] = []): Promise<PreparedTransaction> => {
      const request = operation.toTransaction(signatures);
      await live();
      await Promise.all(operation.signatures.map((wanted, i) => operations.requireSigner(wanted, signatures[i])));
      const account = address(from, "from");
      const { gas, fees, nonce } = await operations.quoteTransaction(reader, account, request);
      return { chainId: client.deployment.chainId, account, ...request, gas, nonce, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas };
    },
    /**
     * The next transfer of a plan. Save the step with `askedStep` before asking
     * the wallet and `sentStep` after, so that a crash cannot cause a second one.
     */
    prepareTransfer: async (plan: MigrationPlan): Promise<{ step: MigrationPlan["steps"][number]; transaction: PreparedTransaction }> => {
      const d = await live();
      const step = nextStep(plan);
      if (!step) throw new QGuardError("PLAN_REJECTED", "No transfer can be sent now. Resume the plan to see why.");
      const ready = await prepareStep(reader, d, plan, step);
      if (!ready.ok) throw new QGuardError("PLAN_REJECTED", ready.reason);
      return {
        step,
        transaction: {
          chainId: d.chainId, account: plan.source, ...ready.request, gas: ready.gas, nonce: ready.nonce,
          maxFeePerGas: ready.fees.maxFeePerGas, maxPriorityFeePerGas: ready.fees.maxPriorityFeePerGas,
        },
      };
    },
  });
}
export type QGuardActions = ReturnType<typeof createQGuardActions>;
