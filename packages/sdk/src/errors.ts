import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError, decodeErrorResult, type Hex } from "viem";
import { accountAbi } from "./abi.ts";
import { accountAbiV2 } from "./recovery-abi.ts";
import { EndpointError } from "./rpc.ts";

const contractMessages: Record<string, string> = {
  AccountFrozen: "The account is frozen. Unfreeze it first.",
  SignatureExpired: "The signature expired. Sign again.",
  InvalidNonce: "The account changed since this was signed. Refresh and sign again.",
  InvalidKeyEpoch: "The key was replaced since this was signed. Sign with the current key.",
  InvalidSignature: "This was not signed by the account's current key.",
  InvalidPossessionProof: "The new key did not sign its proof.",
  SameKey: "This is already the account's key.",
  ValidatorNotAllowed: "This validator is not allowed for the account.",
  OwnerCannotLiftGuardianFreeze: "Guardians froze this account, so only guardians can unfreeze it.",
  FreezeUnchanged: "The account is already in that state.",
  SelfCallNotAllowed: "A signed call cannot target the account itself.",
  TargetHasNoCode: "There is no contract at that address.",
  NotGuardian: "The connected wallet is not a guardian of this account.",
  AlreadyVoted: "This guardian has already voted on this.",
  ProposalStale: "The key or guardians changed since this proposal was made, so it no longer applies.",
  ProposalInactive: "This proposal was cancelled or already carried out.",
  ProposalExpired: "This proposal expired.",
  NotScheduled: "Somebody still has to agree to this recovery: guardians, or the veto key of a version 2 account.",
  DelayNotElapsed: "The recovery delay has not passed yet.",
  InvalidExpiry: "This proposal ends before the recovery delay would be over, or lives too long. Propose it again.",
  InvalidThreshold: "Use 3 to 7 guardians and a threshold of at least 2. In version 2, the threshold is more than half and less than all of them.",
  DuplicateGuardian: "Each guardian must be a different address.",
  InvalidGuardian: "One of the guardian addresses cannot be used.",
  // Recovery V2 only.
  NotVetoKey: "The connected wallet does not hold the account's veto key.",
  InvalidVetoKey: "This address cannot be the veto key.",
  PartiesNotSeparate: "The owner key, the veto key and the guardians must all be different.",
  InvalidRecoveryDelay: "One of the recovery delays is outside the allowed range.",
};

export type QGuardErrorCode =
  | "INVALID_INPUT"
  | "NOT_DEPLOYED" // no manifest for this network
  | "WRONG_CHAIN"
  | "GENESIS_MISMATCH" // the testnet was restarted, or this is another network
  | "CODE_MISMATCH"
  | "RPC_UNREACHABLE"
  | "RATE_LIMITED"
  | "RPC_READ_ONLY" // only a backup answers, so nothing should be sent
  | "RPC_CONFLICT" // endpoints disagree about a final block
  | "NOT_A_QGUARD_ACCOUNT"
  | "UNSUPPORTED_ACCOUNT_VERSION" // a function for one contract version was given another
  | "UNSUPPORTED_VALIDATOR"
  | "PLAN_REJECTED"
  | "WRONG_SIGNER"
  | "SIGNATURE_MISSING"
  | "REJECTED_BY_USER"
  | "INSUFFICIENT_FUNDS"
  | "UNSUPPORTED_TRANSACTION"
  | "CONTRACT_REJECTED"
  | "TIMEOUT" // says nothing about whether a transaction succeeded
  | "UNKNOWN";

/** Every error the SDK throws. Decide on `code`; `message` is for people and may change. */
export class QGuardError extends Error {
  override readonly name = "QGuardError";
  /** Name of the contract's own error, for CONTRACT_REJECTED. */
  readonly contractError: string | null;
  constructor(readonly code: QGuardErrorCode, message: string, options: { cause?: unknown; contractError?: string | null } = {}) {
    super(message, { cause: options.cause });
    this.contractError = options.contractError ?? null;
  }
}

const codeOf: Record<Problem["kind"], QGuardErrorCode> = {
  rejected: "REJECTED_BY_USER", funds: "INSUFFICIENT_FUNDS", contract: "CONTRACT_REJECTED", unsupported: "UNSUPPORTED_TRANSACTION",
  "rate-limit": "RATE_LIMITED", network: "RPC_UNREACHABLE", other: "UNKNOWN",
};
/** Gives a wallet, RPC or contract error a code. Keeps the original as `cause`. */
export function toQGuardError(error: unknown): QGuardError {
  if (error instanceof QGuardError) return error;
  const { kind, message } = explain(error);
  return new QGuardError(codeOf[kind], message, { cause: error, contractError: contractErrorName(error) });
}

export interface Problem {
  kind: "rejected" | "funds" | "contract" | "unsupported" | "rate-limit" | "network" | "other";
  message: string;
}

/** Errors that prove the wallet or node refused before anything was sent. After any other, it may be on its way. */
export const provesNothingSent = ({ kind }: Problem) => ["rejected", "funds", "unsupported"].includes(kind);

/** True when the endpoint failed, so the error says nothing about the contract. */
export const isEndpointFailure = (error: unknown) => ["network", "rate-limit"].includes(explain(error).kind);

/** Turns a wallet, RPC or contract error into what happened and what to do. */
export function explain(error: unknown): Problem {
  if (error instanceof QGuardError) {
    const kind = (Object.keys(codeOf) as Problem["kind"][]).find((k) => codeOf[k] === error.code) ?? "other";
    return { kind, message: error.message };
  }
  const base = error instanceof BaseError ? error : undefined;
  const code = (base?.walk((e) => typeof (e as { code?: unknown }).code === "number") as { code?: number } | null)?.code
    ?? (error as { code?: number })?.code;
  const text = `${base?.shortMessage ?? ""} ${error instanceof Error ? error.message : String(error)}`;

  if (base?.walk((e) => e instanceof UserRejectedRequestError) || code === 4001 || /user (rejected|denied)/i.test(text)) {
    return { kind: "rejected", message: "You declined the request in your wallet. Nothing was sent." };
  }
  const name = contractErrorName(error);
  if (name) return { kind: "contract", message: contractMessages[name] ?? `The contract refused: ${name}.` };
  if (/insufficient funds|exceeds the balance|exceeds balance/i.test(text)) {
    return { kind: "funds", message: "This wallet does not have enough QMS for the amount plus gas." };
  }
  if (code === -32003 || /transaction type not supported/i.test(text)) {
    return { kind: "unsupported", message: "QMS does not accept this transaction type. It was not sent again." };
  }
  if (code === 429 || /rate limit|too many requests|\b429\b/i.test(text)) {
    return { kind: "rate-limit", message: "The public QMS endpoint is limiting requests. Wait a moment and refresh." };
  }
  const endpoint = base?.walk((e) => e instanceof EndpointError);
  if (endpoint instanceof EndpointError) {
    return { kind: "network", message: `QMS Testnet cannot be read reliably right now. ${endpoint.shortMessage}` };
  }
  if (/fetch failed|failed to fetch|timed out|timeout|HTTP request failed|network error/i.test(text)) {
    return { kind: "network", message: "QMS Testnet did not answer. Check the connection and refresh." };
  }
  return { kind: "other", message: base?.shortMessage ?? (error instanceof Error ? error.message.split("\n")[0] : "Something went wrong.") };
}

function contractErrorName(error: unknown): string | null {
  if (!(error instanceof BaseError)) return null;
  const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
  if (reverted instanceof ContractFunctionRevertedError && reverted.data) return reverted.data.errorName;
  const withData = error.walk((e) => typeof (e as { data?: unknown }).data === "string") as { data?: Hex } | null;
  if (!withData?.data || withData.data.length < 10) return null;
  // Errors with the same name have the same meaning in both versions, so the order does not matter.
  for (const abi of [accountAbi, accountAbiV2]) {
    try {
      return decodeErrorResult({ abi, data: withData.data }).errorName;
    } catch {
      // Not an error of this version.
    }
  }
  return null;
}
