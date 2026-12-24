"use client";

import { useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { createContext, use, useCallback, useEffect, useState, type ReactNode } from "react";
import type { Address, Hex, SignTypedDataParameters } from "viem";
import { getWalletClient } from "wagmi/actions";
import {
  explain, formatAmount, operations, provesNothingSent, requireNetwork, requireWalletNetwork, shorten,
  type Deployment, type Operation, type Problem, type SignatureRequest, type TransactionQuote, type TransactionRequest,
} from "qguard-sdk";
import { deployment, qmsTestnet } from "@/lib/qguard/config";
import { FinalityIndicator } from "./finality";
import { Overlay } from "./overlay";
import { AccountAddress, Notice, Rows, Spinner } from "./ui";
import { holds, reader, refreshAll, rememberSent, useObservation, useWallet, wagmi } from "./state";
import { chooseAccounts } from "./wallet";

/** One thing a person asks for: any signatures first, then one transaction. */
export interface Action {
  title: string;
  rows: [string, ReactNode][];
  note?: ReactNode;
  /** Pays gas and sends the transaction. */
  sender: Address;
  signatures?: (SignatureRequest & { label: string })[];
  request: (signatures: Hex[]) => TransactionRequest;
  /** Replaces the default gas estimate when more has to be checked. */
  quote?: () => Promise<TransactionQuote>;
  /** Button text, naming exactly what will happen. */
  confirm: string;
  /** Name in the activity list. */
  label: string;
  account: Address | null;
  /** The contracts it is for, when they are not those of version 1. */
  on?: Deployment;
  beforeSend?: (nonce: number) => void;
  onSent?: (hash: Hex, nonce: number) => void;
  onProblem?: (problem: Problem) => void;
}

const ActionContext = createContext<((action: Action) => void) | null>(null);
export function useAction() {
  const open = use(ActionContext);
  if (!open) throw new Error("useAction needs ActionProvider");
  return open;
}

export function ActionProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<{ id: number; action: Action } | null>(null);
  const open = useCallback((action: Action) => setCurrent((was) => ({ id: (was?.id ?? 0) + 1, action })), []);
  return (
    <ActionContext value={open}>
      {children}
      {current && <ConfirmationModal key={current.id} id={current.id} action={current.action} onClose={() => setCurrent(null)} />}
    </ActionContext>
  );
}

/** The wallet uses its own RPC, so its chain is checked too, not only ours. */
export async function requireSameChain(client: Awaited<ReturnType<typeof getWalletClient>>, on: Deployment = deployment) {
  await requireNetwork(reader, on);
  await requireWalletNetwork(client, on);
}

/** One signature, checked before anything uses it. */
export async function signRequest(wanted: SignatureRequest, on?: Deployment): Promise<Hex> {
  const client = await getWalletClient(wagmi, { account: wanted.by, chainId: qmsTestnet.id });
  await requireSameChain(client, on);
  const signature = await client.signTypedData({ account: wanted.by, ...(wanted.typedData as object) } as SignTypedDataParameters);
  await operations.requireSigner(wanted, signature);
  return signature;
}

/** Puts a label on each message an SDK operation needs signed. */
export const labelled = ({ signatures, toTransaction }: Operation, ...labels: string[]) => ({
  signatures: signatures.map((wanted, i) => ({ ...wanted, label: labels[i] })),
  request: toTransaction,
});

function ConfirmationModal({ id, action, onClose }: { id: number; action: Action; onClose: () => void }) {
  const { addresses } = useWallet();
  const needed = action.signatures ?? [];
  // Signatures live only here and disappear with the dialog.
  const [signatures, setSignatures] = useState<Hex[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [hash, setHash] = useState<Hex | null>(null);
  // The wallet was asked and failed without saying whether it sent anything.
  const [uncertain, setUncertain] = useState(false);
  const signed = signatures.length === needed.length;

  const quote = useQuery({
    queryKey: ["quote", id, signatures.length],
    queryFn: () => (action.quote ? action.quote() : operations.quoteTransaction(reader, action.sender, action.request(signatures))),
    enabled: signed && hash === null && !busy && !uncertain,
    refetchInterval: 20_000,
    gcTime: 0,
  });
  const observation = useObservation(hash);
  const landed = observation.data?.receipt?.transactionHash;
  useEffect(() => {
    if (landed) void refreshAll();
  }, [landed]);

  const signer = signed ? action.sender : needed[signatures.length].by;
  const available = holds(addresses, signer);

  async function sign() {
    const next = needed[signatures.length];
    setBusy(true);
    setProblem(null);
    try {
      const signature = await signRequest(next, action.on);
      setSignatures((all) => [...all, signature]);
    } catch (error) {
      setProblem(explain(error));
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    setBusy(true);
    setProblem(null);
    let asked = false;
    try {
      const { gas, fees, nonce } = quote.data!;
      const client = await getWalletClient(wagmi, { account: action.sender, chainId: qmsTestnet.id });
      await requireSameChain(client, action.on);
      action.beforeSend?.(nonce);
      asked = true;
      const sent = await client.sendTransaction({
        account: action.sender, chain: qmsTestnet, ...action.request(signatures), gas, nonce,
        maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
      });
      rememberSent({ hash: sent, label: action.label, from: action.sender, account: action.account, sentAt: new Date().toISOString() });
      action.onSent?.(sent, nonce);
      setHash(sent);
    } catch (error) {
      const found = explain(error);
      setProblem(found);
      if (asked) {
        setUncertain(!provesNothingSent(found));
        action.onProblem?.(found);
      }
    } finally {
      setBusy(false);
    }
  }

  const maxFee = quote.data ? quote.data.gas * quote.data.fees.maxFeePerGas : null;
  const quoteProblem = quote.error ? explain(quote.error) : null;

  const requests = [...needed.map(({ label, by }) => ({ label, by })), { label: "Transaction", by: action.sender }];
  const shown = problem ?? quoteProblem;
  const alert = !hash && (
    <>
      {shown && (
        <Notice
          tone="bad"
          title={uncertain ? "Your wallet did not say whether this was sent" : problem ? undefined : ["contract", "funds", "unsupported", "other"].includes(quoteProblem!.kind) ? "This would fail, so it cannot be sent" : "The fee could not be estimated"}
          action={!problem && <button type="button" className="btn btn-secondary" disabled={quote.isFetching} onClick={() => quote.refetch()}>Check again</button>}
        >
          {shown.message}{uncertain && " Look at your wallet's history before you try again."}
        </Notice>
      )}
      {!available && (
        <Notice
          tone="warn" title={`Your wallet has not shared ${shorten(signer)}`}
          action={<button type="button" className="btn btn-secondary" onClick={() => chooseAccounts().catch((e) => setProblem(explain(e)))}>Choose accounts</button>}
        >
          Allow that account for this site, then continue.
        </Notice>
      )}
    </>
  );

  return (
    <Overlay
      title={action.title} onClose={onClose} locked={busy} alert={alert}
      footer={hash ? (
        <button type="button" className="btn btn-secondary" onClick={onClose}>Done</button>
      ) : uncertain ? (
        <button type="button" className="btn btn-secondary" onClick={onClose}>Close</button>
      ) : (
        <>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
          {signed ? (
            <button type="button" className="btn btn-primary" disabled={busy || !available || !quote.data || quote.isError} onClick={send}>
              {busy ? <><Spinner />Confirm in your wallet</> : action.confirm}
            </button>
          ) : (
            <button type="button" className="btn btn-primary" disabled={busy || !available} onClick={sign}>
              {busy ? <><Spinner />Sign in your wallet</> : `Sign with ${shorten(signer)}`}
            </button>
          )}
        </>
      )}
    >
      {hash ? (
        <>
          <Notice title="Sent">You can close this. Activity keeps track of it.</Notice>
          <FinalityIndicator hash={hash} />
        </>
      ) : action.note && <Notice tone="warn" title="Before you confirm">{action.note}</Notice>}
      <TransactionPreview
        rows={[
          ...action.rows,
          ["Network", `QMS Testnet, chain ${qmsTestnet.id}`],
          ["Paid by", <AccountAddress key="p" value={action.sender} />],
          ["Highest fee", maxFee !== null
            ? <span key="f">{formatAmount(maxFee, 18, 9)} QMS <span className="text-muted">for up to {quote.data!.gas.toLocaleString("en-US")} gas</span></span>
            : quoteProblem ? "Not available" : signed ? "Estimating" : "Shown after signing"],
        ]}
      />
      {!hash && needed.length > 0 && (
        <ol className="requests" aria-label="Wallet requests">
          {requests.map(({ label, by }, i) => (
            <li key={i} data-state={i < signatures.length ? "done" : i === signatures.length ? "now" : "next"}>
              <span className="node" aria-hidden>{i < signatures.length ? <Check /> : i + 1}</span>
              <span>{label} from <span className="font-mono text-[0.8125rem]">{shorten(by)}</span></span>
            </li>
          ))}
        </ol>
      )}
    </Overlay>
  );
}

/** What will be sent, in full, before anyone is asked to confirm it. */
export const TransactionPreview = ({ rows }: { rows: [string, ReactNode][] }) => <Rows rows={rows} />;
