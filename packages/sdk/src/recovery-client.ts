import { bytesToHex, isAddressEqual, type Address, type Hex } from "viem";
import { readAccount } from "./account.ts";
import { batchOperation, nextBatch, planAccountMove, resumeAccountMove, type AccountMove } from "./account-move.ts";
import { createReader, type Reader } from "./chain.ts";
import type { PreparedTransaction } from "./client.ts";
import {
  checkNetwork, isRecoveryDeployment, requireNetwork, requireVersion, testnetDeployment, type Deployment, type LiveDeployment, type RecoveryDeployment,
} from "./deployment.ts";
import { QGuardError } from "./errors.ts";
import { createQmsscan, type Explorer } from "./explorer.ts";
import { waitForFinality, type WaitOptions } from "./finality.ts";
import { address, typedErrors } from "./input.ts";
import type { PlanAsset } from "./migration.ts";
import { moveReportToMarkdown, reportAccountMove } from "./move-report.ts";
import * as operations from "./operations.ts";
import type { Operation } from "./operations.ts";
import { readRecoveryAccount, type RecoveryAccountState } from "./recovery-account.ts";
import { readFreezeVotes, readPolicyChanges, readRecoveryHistory, readRecoveryRequests } from "./recovery-history.ts";
import * as recovery from "./recovery-operations.ts";
import type { RecoveryAccountSetup } from "./recovery-operations.ts";
import type { PolicyChange } from "./typed-data.ts";
import { identifyAccount, requireAccount, type KnownDeployment } from "./versions.ts";
import type { RpcEndpoint } from "./rpc.ts";

export interface RecoveryClientOptions {
  /** The version 2 contracts. There are none on QMS Testnet, so there is no default. */
  deployment: RecoveryDeployment;
  /** The version 1 contracts, to tell accounts apart and to move out of them. */
  legacy?: Deployment;
  rpcUrl?: string | readonly RpcEndpoint[];
  reader?: Reader;
  explorer?: Explorer;
}

export interface RecoveryPolicy {
  guardians: readonly Address[];
  threshold: bigint;
  vetoKey: Address;
  /** Seconds between the agreement of guardians and veto key and the new key. */
  recoveryDelay: bigint;
  /** Recovery by guardians without the veto key, after `after` seconds in which neither key was used. */
  guardiansAlone: { enabled: false } | { enabled: true; after: bigint; lastSignOfLife: bigint | null };
  /** What it takes to replace each party. The same for every version 2 account. */
  replaces: { ownerKey: string; guardians: string; vetoKey: string };
}
export const recoveryPolicyOf = (account: RecoveryAccountState): RecoveryPolicy => ({
  guardians: account.guardians, threshold: account.threshold, vetoKey: account.vetoKey, recoveryDelay: account.recoveryDelay,
  guardiansAlone: account.lossRecoveryDelay === 0n
    ? { enabled: false } : { enabled: true, after: account.lossRecoveryDelay, lastSignOfLife: account.lastSignOfLife || null },
  replaces: { ownerKey: "guardians and veto key", guardians: "owner key, and veto key or guardians", vetoKey: "owner key, and veto key or guardians" },
});

const random = () => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));

/**
 * Version 2 accounts: read them, prepare changes, move assets into them.
 *
 * PROTOTYPE. The contracts are unaudited and not deployed on QMS Testnet, so you
 * have to pass a deployment of your own. Like the rest of the SDK it holds no key:
 * the `build…` methods return an unsigned operation, `simulate` checks it, and
 * your wallet signs and sends.
 */
export function createRecoveryClient(options: RecoveryClientOptions) {
  const { deployment, legacy = testnetDeployment } = options;
  requireVersion(deployment, "2");
  if (!isRecoveryDeployment(deployment)) throw new QGuardError("NOT_DEPLOYED", "This manifest names no version 2 contracts.");
  const reader: Reader = options.reader ?? createReader(options.rpcUrl, { genesisHash: deployment.genesisHash });
  const explorer = options.explorer ?? createQmsscan();
  const known: KnownDeployment[] = [deployment, ...(legacy.contracts ? [legacy as LiveDeployment] : [])];

  const account = async (who: string) => {
    const at = address(who);
    return readRecoveryAccount(reader, deployment, at).catch(async (error) => {
      // An account of version 1 gets its own answer. It is a QGuard account, only not one for this client.
      if (error instanceof QGuardError && error.code === "NOT_A_QGUARD_ACCOUNT") await requireAccount(reader, known, at, "2");
      throw error;
    });
  };
  const history = (who: Address) => readRecoveryHistory(reader, explorer, who);
  /** For everything that ends in a transaction. */
  const sendable = async (who: string) => {
    await requireNetwork(reader, deployment);
    return account(who);
  };
  const owned = async (who: string) => {
    const state = await sendable(who);
    return { state, owner: operations.ownerOf(state), context: await recovery.signingContext(reader, deployment, state) };
  };
  /** A contract cannot sign for the ECDSA validator. */
  const canSign = async (value: string, name: string) => {
    const key = address(value, name);
    const code = await reader.getCode({ address: key });
    if (code && code !== "0x" && !code.toLowerCase().startsWith("0xef0100")) {
      throw new QGuardError("INVALID_INPUT", `${name} holds a contract. Use an address that can sign.`);
    }
    return key;
  };
  const newOwner = async (value: string, state: RecoveryAccountState) => {
    const key = await canSign(value, "newSigner");
    if (state.signer && isAddressEqual(state.signer, key)) throw new QGuardError("INVALID_INPUT", "This is already the owner key.");
    if ([state.vetoKey, ...state.guardians].some((who) => isAddressEqual(who, key))) {
      throw new QGuardError("INVALID_INPUT", "A guardian or the veto key must not become the owner key.");
    }
    return key;
  };

  return {
    reader, deployment,
    ...typedErrors({
      checkCompatibility: async () => checkNetwork(reader, deployment),
      /** Version 1, version 2 or neither, by the code on chain. */
      identify: async (who: string) => identifyAccount(reader, known, address(who)),
      getAccount: account,
      getRecoveryPolicy: async (who: string) => recoveryPolicyOf(await account(who)),
      getGuardians: async (who: string) => {
        const { guardians, threshold, guardianSetVersion, vetoKey } = await account(who);
        return { guardians, threshold, version: guardianSetVersion, vetoKey };
      },
      /** Typed events, oldest first. `problem` says what is missing. */
      getHistory: async (who: string) => history((await account(who)).address),
      getRecoveryRequests: async (who: string) => {
        const state = await account(who);
        return readRecoveryRequests(reader, state, await history(state.address));
      },
      getPolicyChanges: async (who: string) => {
        const state = await account(who);
        return readPolicyChanges(reader, deployment, state, await history(state.address));
      },
      getFreezeVotes: async (who: string) => readFreezeVotes(reader, await account(who)),

      /** Owner key and veto key both have to sign, which proves that somebody holds them. */
      buildAccount: async (setup: RecoveryAccountSetup, salt: Hex = random()) => {
        await requireNetwork(reader, deployment);
        const problems = recovery.setupProblems(setup);
        if (problems.length > 0) throw new QGuardError("INVALID_INPUT", problems.join(" "));
        await canSign(setup.signer, "signer");
        const at = await recovery.predictAddress(reader, deployment, setup, salt);
        return { ...recovery.createAccount(deployment, at, setup, salt, random()), salt };
      },
      /** The first guardian's request. The new key does not sign here: confirm it with its owner. */
      buildRecoveryRequest: async (who: string, newSigner: string, expiry?: bigint) => {
        const state = await sendable(who);
        const { timestamp } = await reader.getBlock({ blockTag: "latest" });
        return recovery.proposeRecovery(deployment, state.address, await newOwner(newSigner, state), expiry ?? recovery.latestExpiry(timestamp, state));
      },
      /**
       * New guardians, threshold or veto key; what you leave out stays. After the
       * signatures, the veto key sends it, or guardians do up to the threshold.
       */
      buildPolicyChange: async (who: string, change: Partial<PolicyChange>) => {
        const { state, owner, context } = await owned(who);
        const wanted = { guardians: change.guardians ?? state.guardians, threshold: change.threshold ?? state.threshold, vetoKey: change.vetoKey ?? state.vetoKey };
        return { ...recovery.changePolicy(context, state, owner, wanted, random()), change: wanted, deadline: context.deadline };
      },
      buildFreeze: async (who: string, frozen: boolean, by: "owner" | "guardian" = "owner") => {
        if (by === "guardian") return recovery.voteFreeze((await sendable(who)).address, frozen);
        const { owner, context } = await owned(who);
        return recovery.setFrozen(context, owner, frozen);
      },
      buildSignOfLife: async (who: string, by: "owner" | "veto key" = "owner") => {
        if (by === "veto key") return recovery.signOfLifeByVetoKey((await sendable(who)).address);
        const { owner, context } = await owned(who);
        return recovery.signOfLife(context, owner);
      },
      buildKeyRotation: async (who: string, newSigner: string) => {
        const { state, owner, context } = await owned(who);
        return recovery.rotateValidator(context, deployment, owner, await newOwner(newSigner, state));
      },

      /** Checks the signatures and runs it against the current state. Sends nothing. */
      simulate: async (operation: Operation, from: string, signatures: readonly Hex[] = []): Promise<PreparedTransaction> => {
        const request = operation.toTransaction(signatures);
        await requireNetwork(reader, deployment);
        await Promise.all(operation.signatures.map((wanted, i) => operations.requireSigner(wanted, signatures[i])));
        const sender = address(from, "from");
        const { gas, fees, nonce } = await operations.quoteTransaction(reader, sender, request);
        return { chainId: deployment.chainId, account: sender, ...request, gas, nonce, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas };
      },
      waitForFinality: async (hash: Hex, wait?: WaitOptions) => waitForFinality(reader, hash, wait),

      /** Checks both accounts and runs every transfer. Sends nothing. */
      planMove: async (input: { source: string; destination: string; wanted: RecoveryAccountSetup; assets: { asset: PlanAsset; amount: bigint | "max" }[] }) => {
        requireVersion(legacy, "1");
        return planAccountMove({
          reader, from: legacy as LiveDeployment, to: deployment, source: address(input.source, "source"),
          destination: address(input.destination, "destination"), wanted: input.wanted, assets: input.assets,
        });
      },
      /** Where a move stands, from the chain alone. Save what it returns. `next` is null while anything is unclear. */
      resumeMove: async (move: AccountMove) => {
        const now = await resumeAccountMove(reader, move);
        return { move: now, next: nextBatch(now) };
      },
      buildMoveBatch: async (move: AccountMove) => {
        const batch = nextBatch(move);
        if (!batch) throw new QGuardError("PLAN_REJECTED", "No batch can be sent now. Resume the move to see why.");
        const from = legacy as LiveDeployment;
        await requireNetwork(reader, from);
        const old = await readAccount(reader, from, move.source);
        if (!old) throw new QGuardError("NOT_A_QGUARD_ACCOUNT", "The source is not a version 1 account.");
        return batchOperation(move, batch, await operations.signingContext(reader, from, move.source), operations.ownerOf(old));
      },
      reportMove: async (move: AccountMove) => {
        const report = await reportAccountMove(reader, deployment, move);
        return { report, json: JSON.stringify(report, null, 2), markdown: moveReportToMarkdown(report) };
      },
    }),
  };
}
export type RecoveryClient = ReturnType<typeof createRecoveryClient>;
