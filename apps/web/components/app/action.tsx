"use client";

import { useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { createContext, use, useCallback, useEffect, useState, type ReactNode } from "react";
import { isAddressEqual, recoverTypedDataAddress, type Address, type Hex, type RecoverTypedDataAddressParameters, type SignTypedDataParameters } from "viem";
import { getWalletClient } from "wagmi/actions";
import { qmsTestnet } from "@/lib/qguard/chain";
import { checkNetwork, deployment, networkProblem } from "@/lib/qguard/deployment";
import { explain, provesNothingSent, type Problem } from "@/lib/qguard/errors";
import { formatAmount, shorten } from "@/lib/qguard/format";
import { quoteFees, type FeeQuote } from "@/lib/qguard/migration";
import { FinalityIndicator } from "./finality";
import { Overlay } from "./overlay";
import { AccountAddress, Notice, Rows, Spinner } from "./ui";
import { holds, reader, refreshAll, rememberSent, useObservation, useWallet, wagmi } from "./state";
import { chooseAccounts } from "./wallet";

export interface TxRequest {
  to: Address;
  data: Hex;
  value?: bigint;
}
interface Quote {
  gas: bigint;
  fees: FeeQuote;
  nonce: number;
}
/** One thing a person asks for: any signatures first, then one transaction. */
export interface Action {
  title: string;
  rows: [string, ReactNode][];
  note?: ReactNode;
  /** Pays gas and sends the transaction. */
  sender: Address;
  signatures?: { by: Address; label: string; data: unknown }[];
  request: (signatures: Hex[]) => TxRequest;
  /** Replaces the default gas estimate when more has to be checked. */
  quote?: () => Promise<Quote>;
  /** Button text, naming exactly what will happen. */
  confirm: string;
  /** Name in the activity list. */
  label: string;
  account: Address | null;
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

const estimate = async (action: Action, signatures: Hex[]): Promise<Quote> => {
  const request = action.request(signatures);
  const [estimated, fees, nonce, balance] = await Promise.all([
    reader.estimateGas({ account: action.sender, ...request }),
    quoteFees(reader),
    reader.getTransactionCount({ address: action.sender, blockTag: "pending" }),
    reader.getBalance({ address: action.sender }),
  ]);
  const gas = (estimated * 120n) / 100n;
  if (balance < gas * fees.maxFeePerGas + (request.value ?? 0n)) throw new Error("insufficient funds");
  return { gas, fees, nonce };
};

/** The wallet uses its own RPC, so its chain is checked too, not only ours. */
async function requireSameChain(client: Awaited<ReturnType<typeof getWalletClient>>) {
  const check = await checkNetwork(reader, deployment);
  if (check.status !== "ok") throw new Error(networkProblem(check.status));
  const genesis = await client
    .request({ method: "eth_getBlockByNumber", params: ["0x0", false] } as never)
    .catch(() => null) as { hash?: Hex } | null;
  if (!genesis?.hash) throw new Error("Your wallet could not show which network it is connected to. Check its QMS Testnet settings, then try again.");
  if (genesis.hash !== deployment.genesisHash) {
    throw new Error("Your wallet is connected to a different network that uses the same chain ID. Remove it and add QMS Testnet again.");
  }
}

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
    queryFn: () => (action.quote ? action.quote() : estimate(action, signatures)),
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
      const client = await getWalletClient(wagmi, { account: next.by, chainId: qmsTestnet.id });
      await requireSameChain(client);
      const signature = await client.signTypedData({ account: next.by, ...(next.data as object) } as SignTypedDataParameters);
      const by = await recoverTypedDataAddress({ ...(next.data as object), signature } as RecoverTypedDataAddressParameters);
      if (!isAddressEqual(by, next.by)) {
        throw new Error(`The wallet signed with ${shorten(by)}, but ${shorten(next.by)} is needed.`);
      }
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
      await requireSameChain(client);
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
const TransactionPreview = ({ rows }: { rows: [string, ReactNode][] }) => <Rows rows={rows} />;
