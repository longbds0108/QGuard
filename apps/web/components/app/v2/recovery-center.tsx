"use client";

import { Check, Download, LifeBuoy, Minus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { isAddressEqual } from "viem";
import { formatDuration, formatTime, readRecoveryHistory, readRecoveryRequests, recoveryOperations, shorten, type RecoveryAccountState, type RecoveryRequest } from "qguard-sdk";
import { FreezeBadge } from "../account-bits";
import { explorer, reader, useHeads } from "../state";
import {
  AccountAddress, AddressField, addressOf, CopyButton, download, EmptyState, ErrorState, ExplorerLink, Freshness, LoadingSkeleton, Notice, PageHeader, Panel, Rows,
  StatusBadge, unrestored,
} from "../ui";
import { ActionRow, delayText, ExperimentalNotice, FinalityOfState, OpenV2Account, People, Tally, usePrepare, useParts, useV2Action, WithRecoveryAccount } from "./bits";
import { isOpenRequest, newOwnerOf, outcomeOf, statusBadge } from "./requests";
import { freshContext, recovery, useRecoveryRequests, useStateFinality } from "./state";

export function RecoveryCenter() {
  return (
    <>
      <PageHeader title="Recovery Center">For a lost or stolen owner key. The address and its assets stay where they are.</PageHeader>
      <div className="stack">
        <ExperimentalNotice />
        <WithRecoveryAccount>
          {(account) => (
            <div key={`${account.address}${account.guardianSetVersion}`} className="grid-main">
              <Requests account={account} />
              <div className="stack">
                <Start account={account} />
                <HowItGoes account={account} />
                <OpenV2Account title="Open another account" />
              </div>
            </div>
          )}
        </WithRecoveryAccount>
      </div>
    </>
  );
}

const HowItGoes = ({ account }: { account: RecoveryAccountState }) => (
  <Panel title="What it takes">
    <Rows rows={[
      ["Guardians", `${account.threshold} of ${account.guardians.length} approve. The account freezes then.`],
      ["Veto key", "Confirms, or refuses"],
      ["Waiting time", `${delayText(account.recoveryDelay)} after both agreed`],
      ["Without the veto key", account.lossRecoveryDelay === 0n ? "Not possible for this account" : `After ${delayText(account.lossRecoveryDelay)} in which neither key was used`],
      ["Owner key", "Has no say, because it may be stolen"],
    ]} />
  </Panel>
);

function Start({ account }: { account: RecoveryAccountState }) {
  const { need } = useParts(account);
  const act = useV2Action(account);
  const { problem, busy, prepare } = usePrepare();
  const [text, setText] = useState("");
  const key = addressOf(text);
  const reason = need("guardian");
  const clash = !key ? null : account.signer && isAddressEqual(key, account.signer) ? "This is already the owner key."
    : [account.vetoKey, ...account.guardians].some((who) => isAddressEqual(who, key)) ? "The owner key must not be the veto key or a guardian." : null;
  const review = () => prepare(async () => {
    if (!key || !recovery) return;
    const code = await reader.getCode({ address: key });
    if (code && code !== "0x" && !code.startsWith("0xef0100")) throw new Error("This address holds a contract. The owner key has to be a wallet address that can sign.");
    const { state } = await freshContext(account);
    const { timestamp } = await reader.getBlock({ blockTag: "latest" });
    const expiry = recoveryOperations.latestExpiry(timestamp, state);
    act({
      title: "Start recovery", confirm: "Start recovery", rows: [["New owner key", <AccountAddress key="k" value={key} full />], ["Expires", formatTime(expiry)]],
      note: "This also counts as your approval and as a vote to freeze. The new key does not sign here. Check the address with the owner in person or by phone: a wrong one locks the account.",
      request: recoveryOperations.proposeRecovery(recovery, account.address, key, expiry).toTransaction, onSent: () => setText(""),
    });
  });
  return (
    <Panel title="Start a recovery">
      <div className="form">
        <AddressField label="New owner key" value={text} onChange={setText} error={clash} hint="Confirmed with the owner of the account." />
        {problem && <Notice tone="bad">{problem}</Notice>}
        <ActionRow reason={reason}>
          <button type="button" className="btn btn-primary" {...unrestored} disabled={Boolean(reason) || busy || !key || Boolean(clash)} onClick={review}>Review recovery</button>
        </ActionRow>
      </div>
    </Panel>
  );
}

function Requests({ account }: { account: RecoveryAccountState }) {
  const { history, query } = useRecoveryRequests(account);
  const all = query.data ?? [];
  const closed = all.filter((request) => !isOpenRequest(request));
  const failed = history.isError ? history : query;
  return (
    <div className="stack">
      {(failed.isError || history.data?.problem) && (
        <div className="stack stack-tight">
          <ErrorState query={failed} what="The recoveries" />
          {history.data?.problem && <Notice tone="warn" title="Some recoveries may be missing">{history.data.problem}</Notice>}
        </div>
      )}
      {all.filter(isOpenRequest).map((request) => <Request key={request.id} account={account} request={request} />)}
      {!query.data ? !failed.isError && <div className="surface surface-body"><LoadingSkeleton lines={5} /></div>
        : !all.some(isOpenRequest) && (
          <div className="surface"><EmptyState icon={LifeBuoy} title="No recovery is open">A guardian can start one. Every step shown here is read from the chain.</EmptyState></div>
        )}
      {closed.map((request) => <Request key={request.id} account={account} request={request} />)}
      {all.length > 0 && <div className="surface surface-body flex flex-wrap items-center justify-between gap-3"><span className="text-sm text-muted">Read from the chain</span><Freshness query={history} /></div>}
    </div>
  );
}

type Mark = "done" | "now" | "next" | "stopped";

/** Every stage comes from the chain's answer. A stage nobody can prove is not marked as done. */
function stagesOf(account: RecoveryAccountState, request: RecoveryRequest, final: boolean | undefined): [Mark, string][] {
  const { status, approvedAt, confirmedAt, byGuardiansAlone } = request;
  const ended = status === "cancelled" ? "Refused or withdrawn" : status === "expired" ? "Expired" : status === "stale" ? "Keys or guardians changed since" : null;
  const executed = status === "executed";
  const agreed = Boolean(approvedAt);
  const mark = (done: boolean, now: boolean): Mark => (done ? "done" : now && !ended ? "now" : "next");
  const outcome = outcomeOf(account, request);
  return [
    ["done", "Started"],
    [mark(agreed, status === "collecting"), agreed ? "Guardians agreed, account frozen" : "Guardians agree"],
    [mark(Boolean(confirmedAt), status === "needs-veto-key" || (status === "collecting" && !confirmedAt)), byGuardiansAlone ? "Veto key has not confirmed" : "Veto key confirms"],
    [mark(status === "ready" || executed, status === "waiting"), "Waiting time over"],
    ended ? ["stopped", ended] : [mark(executed, status === "ready"), "New key installed"],
    [outcome === "in-use" ? mark(final === true, true) : outcome ? "done" : "next", outcome === "replaced-later" ? "Key replaced again since" : "New owner verified"],
  ];
}

function Request({ account, request }: { account: RecoveryAccountState; request: RecoveryRequest }) {
  const { address, part, blocked } = useParts(account);
  const act = useV2Action(account);
  const heads = useHeads();
  const finality = useStateFinality(account);
  const { problem, busy, prepare } = usePrepare();
  const { id, status } = request;
  const key = newOwnerOf(request);
  const open = isOpenRequest(request);
  const has = (list: readonly `0x${string}`[]) => Boolean(address && list.some((who) => isAddressEqual(who, address)));
  const rows: [string, ReactNode][] = [
    ["New owner key", key ? <AccountAddress key="k" value={key} full /> : "Unknown validator"],
    ["Request", <span key="i" className="font-mono text-[0.8125rem] break-all">{id}</span>],
  ];
  const now = heads.data?.latest.timestamp;
  const left = request.executableAt !== null && now !== undefined ? request.executableAt - now : null;

  /** The last look before the key is replaced: everything again from the chain, not from this page. */
  const finalize = () => prepare(async () => {
    const { state } = await freshContext(account);
    const fresh = (await readRecoveryRequests(reader, state, await readRecoveryHistory(reader, explorer, account.address))).find((other) => other.id === id);
    if (fresh?.status !== "ready") throw new Error("The recovery is not ready any more. Look at its state again.");
    act({
      title: "Finalize recovery", confirm: "Replace the owner key",
      rows: [
        ...rows, ["Guardians who approved", fresh.approvedBy.map((who) => shorten(who)).join(", ")],
        ["Veto key", fresh.confirmedAt ? `Confirmed ${formatTime(fresh.confirmedAt)}` : "Did not confirm. Guardians act alone."],
        ["Key epoch", `${state.keyEpoch} becomes ${state.keyEpoch + 1n}`],
      ],
      note: "The state was read again just now, and your wallet's request was tried against it. Anyone may send this. The new key can then lift the freeze.",
      request: recoveryOperations.executeRecovery(account.address, id).toTransaction,
    });
  });
  const simple = (title: string, confirm: string, note: string, operation: ReturnType<typeof recoveryOperations.approveRecovery>) =>
    act({ title, confirm, note, rows, request: operation.toTransaction });

  return (
    <Panel
      title={key ? `New owner key ${shorten(key)}` : "New owner key with an unknown validator"}
      aside={<StatusBadge tone={statusBadge[status][0]}>{statusBadge[status][1]}</StatusBadge>}
    >
      <div className="stack">
        <ol className="grid gap-3 sm:grid-cols-2" aria-label="Stages">
          {stagesOf(account, request, finality.data?.final).map(([mark, label], i) => (
            <li key={label} data-state={mark} className="flex items-center gap-3 text-sm">
              <span className="node" aria-hidden>{mark === "done" ? <Check /> : mark === "stopped" ? <Minus /> : i + 1}</span>
              <span className={mark === "next" ? "text-muted" : ""}>{label}<span className="sr-only">{mark === "done" ? " (done)" : " (not done)"}</span></span>
            </li>
          ))}
        </ol>
        {open && !key && <Notice tone="bad" title="Do not approve this">It would install a validator that this app does not know.</Notice>}
        <Rows rows={[
          ["Request", <span key="i" className="inline-flex items-center gap-1"><span className="font-mono text-[0.8125rem]" title={id}>{shorten(id, 10, 8)}</span><CopyButton value={id} label="request ID" /></span>],
          ["Started in", <ExplorerLink key="t" kind="tx" value={request.proposedTx} />],
          ["New owner key", key ? <AccountAddress key="k" value={key} full /> : "Unknown validator"],
          ["Approvals", <span key="a" className="grid gap-2"><span>{request.approvals.toString()} of {account.threshold.toString()}</span><Tally count={Number(request.approvals)} needed={Number(account.threshold)} /></span>],
          ["Veto key", request.confirmedAt ? `Confirmed ${formatTime(request.confirmedAt)}` : status === "cancelled" ? "Did not confirm" : "Has not confirmed"],
          ...(open ? [
            ["Can be finalized", request.executableAt === null ? "When guardians and veto key agreed, and the waiting time is over" : (
              <span key="w">{formatTime(request.executableAt)}{left !== null && left > 0n && <span className="block text-sm text-muted">In {formatDuration(Number(left))} by chain time</span>}</span>
            )] as [string, ReactNode],
            ["Expires", formatTime(request.expiry)] as [string, ReactNode],
            ["Account", <FreezeBadge key="f" freeze={account.freeze} />] as [string, ReactNode],
          ] : []),
          ...(request.executedTx ? [["Finalized in", <ExplorerLink key="e" kind="tx" value={request.executedTx} />] as [string, ReactNode]] : []),
        ]} />
        {open && request.byGuardiansAlone && <Notice tone="warn" title="Guardians act alone here">The veto key has not confirmed. If either key still exists, use it now: a sign of life postpones this, and the veto key can refuse it.</Notice>}
        {open && <People list={account.guardians} done={request.approvedBy} you={address} doneText="Approved" openText="Not yet" />}
        {open && request.withdrawnBy.length > 0 && <p className="text-sm text-muted">{request.withdrawnBy.length} of {account.threshold.toString()} guardians voted to withdraw it.</p>}
        {status === "executed" && <Outcome account={account} request={request} />}
        {problem && <Notice tone="bad">{problem}</Notice>}
        {open && (
          <ActionRow reason={blocked ?? (part === "owner" ? "The owner key has no say in a recovery." : !part && status !== "ready" ? "Connect a guardian or the veto key to act." : null)}>
            {status === "ready" && address && <button type="button" className="btn btn-primary" disabled={Boolean(blocked) || busy} onClick={finalize}>Check and finalize</button>}
            {part === "guardian" && !has(request.approvedBy) && (
              <button type="button" className="btn btn-primary" disabled={Boolean(blocked) || !key} onClick={() => simple(
                "Approve recovery", "Approve recovery", "It is also a vote to freeze. Check the new key with the owner in person or by phone first.", recoveryOperations.approveRecovery(account.address, id),
              )}>Approve recovery</button>
            )}
            {part === "guardian" && !has(request.withdrawnBy) && (
              <button type="button" className="btn btn-secondary" disabled={Boolean(blocked)} onClick={() => simple(
                "Vote to withdraw recovery", "Vote to withdraw", `It ends when ${account.threshold} guardians vote for this.`, recoveryOperations.voteCancelRecovery(account.address, id),
              )}>Vote to withdraw</button>
            )}
            {part === "veto" && !request.confirmedAt && (
              <button type="button" className="btn btn-primary" disabled={Boolean(blocked) || !key} onClick={() => simple(
                "Confirm recovery", "Confirm recovery", `Once the guardians agreed too, the new key can take over after ${delayText(account.recoveryDelay)}. Until then you can still refuse.`, recoveryOperations.confirmRecovery(account.address, id),
              )}>Confirm recovery</button>
            )}
            {part === "veto" && (
              <button type="button" className="btn btn-danger" disabled={Boolean(blocked)} onClick={() => simple(
                "Refuse recovery", "Refuse recovery", "It ends at once. A guardian freeze stays until guardians lift it.", recoveryOperations.vetoRecovery(account.address, id),
              )}>Refuse recovery</button>
            )}
          </ActionRow>
        )}
      </div>
    </Panel>
  );
}

function Outcome({ account, request }: { account: RecoveryAccountState; request: RecoveryRequest }) {
  const { data } = useStateFinality(account);
  const outcome = outcomeOf(account, request);
  const verified = outcome === "in-use" && data?.final === true;
  const report = {
    schemaVersion: "1.0", kind: "qguard-recovery", createdAt: new Date().toISOString(), chainId: recovery?.chainId, genesisHash: recovery?.genesisHash,
    account: account.address, requestId: request.id, newOwnerKey: newOwnerOf(request), currentOwnerKey: account.signer,
    status: verified ? "VERIFIED" : outcome === "in-use" ? "AWAITING_FINALITY" : "KEY_REPLACED_SINCE",
    guardiansAgreedAt: request.approvedAt?.toString() ?? null, vetoKeyConfirmedAt: request.confirmedAt?.toString() ?? null,
    executableAt: request.executableAt?.toString() ?? null, startedIn: request.proposedTx, finalizedIn: request.executedTx,
    accountNow: { readAtBlock: account.blockNumber.toString(), finalizedBlock: data?.finalizedBlock.toString() ?? null, keyEpoch: account.keyEpoch.toString(), freeze: account.freeze },
    notice: "Read from public RPC endpoints and written by QGuard. Not an audit. Version 2 is an unaudited prototype and not quantum-resistant.",
  };
  return (
    <div className="stack stack-tight">
      {verified ? (
        <Notice tone="good" title="Verified: the new owner key is in force">
          Read from the final state.{account.freeze !== "none" && " The account is still frozen. The new owner key can lift that on the Emergency Freeze page."}
        </Notice>
      ) : outcome === "in-use" ? <Notice title="The new owner key is in force, but its block is not final yet"><FinalityOfState account={account} /></Notice>
        : <Notice title="The owner key was replaced again after this recovery">The account now uses {account.signer ? shorten(account.signer) : "another validator"}.</Notice>}
      <button type="button" className="btn btn-secondary justify-self-start" onClick={() => download(`qguard-recovery-${request.id.slice(2, 10)}.json`, "application/json", JSON.stringify(report, null, 2))}>
        <Download aria-hidden />Download recovery report
      </button>
    </div>
  );
}
