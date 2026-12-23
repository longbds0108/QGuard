"use client";

import { Check, LifeBuoy, Minus, Pencil, User } from "lucide-react";
import { useState, type ReactNode } from "react";
import { decodeAbiParameters, encodeFunctionData, isAddressEqual, type Address } from "viem";
import { accountAbi } from "@/lib/qguard/abi";
import type { AccountState } from "@/lib/qguard/account";
import { explain } from "@/lib/qguard/errors";
import type { Proposal, ProposalStatus } from "@/lib/qguard/events";
import { formatDuration, formatTime, shorten } from "@/lib/qguard/format";
import * as typed from "@/lib/qguard/typed-data";
import { GuardianConfig, useGuardianForm } from "./account";
import { useAction, type Action } from "./action";
import { authOf, FreezeBadge, signingContext, WithAccount } from "./account-bits";
import { holds, identity, live, POLL_MS, reader, useHeads, useHistory, useProposals, useRead, useWallet, useWriteBlock } from "./state";
import {
  AccountAddress, AddressField, addressOf, CopyButton, EmptyState, ErrorState, ExplorerLink, Freshness, LoadingSkeleton, Notice, PageHeader, Panel, Rows,
  StatusBadge, type Tone,
} from "./ui";

/** Time guardians have left to act after the delay, before a proposal expires. */
const PROPOSAL_MARGIN = 7n * 86_400n;

export function Recovery() {
  return (
    <>
      <PageHeader title="Recovery">Guardians can replace a lost key after a delay, so a recovery nobody asked for can be stopped.</PageHeader>
      <WithAccount>
        {(account) => (
          <div key={`${account.address}${account.guardianSetVersion}`} className="grid-main">
            <div className="stack">
              <Proposals account={account} />
              <ProposeRecovery account={account} />
            </div>
            <div className="stack">
              <Policy account={account} />
              <GuardianFreeze account={account} />
            </div>
          </div>
        )}
      </WithAccount>
    </>
  );
}

function useRole(account: AccountState) {
  const { address } = useWallet();
  const blocked = useWriteBlock();
  const guardian = holds(account.guardians, address);
  return { address, guardian, blocked, guardianBlock: blocked ?? (guardian ? null : "Connect a guardian wallet to do this.") };
}

/** Guardian operations are plain calls from the guardian's own wallet. */
function useGuardianCall(account: AccountState) {
  const open = useAction();
  const { address } = useWallet();
  return (call: Pick<Action, "title" | "note" | "confirm" | "onSent"> & { rows?: [string, ReactNode][]; functionName: "voteFreeze" | "approveRecovery" | "executeRecovery" | "voteCancelRecovery" | "proposeRecovery"; args: readonly unknown[] }) =>
    open({
      title: call.title, note: call.note, confirm: call.confirm, label: call.title, onSent: call.onSent,
      rows: [["Account", <AccountAddress key="a" value={account.address} full />], ...(call.rows ?? [])],
      sender: address!, account: account.address,
      request: () => ({ to: account.address, data: encodeFunctionData({ abi: accountAbi, functionName: call.functionName, args: call.args } as never) }),
    });
}

function GuardianFreeze({ account }: { account: AccountState }) {
  const { address, guardianBlock } = useRole(account);
  const call = useGuardianCall(account);
  // Guardians can lift any freeze, and can add their own on top of the owner's.
  const votes = useRead({
    queryKey: ["freeze-votes", identity, account.address, account.freeze, address],
    queryFn: async () => {
      const read = (freeze: boolean) => Promise.all([
        reader.readContract({ address: account.address, abi: accountAbi, functionName: "freezeVotes", args: [freeze] }),
        address ? reader.readContract({ address: account.address, abi: accountAbi, functionName: "hasVotedFreeze", args: [freeze, address] }) : false,
      ]);
      const [freeze, unfreeze] = await Promise.all([read(true), read(false)]);
      return { freeze, unfreeze };
    },
    refetchInterval: POLL_MS,
  });
  const ballots = [
    { freeze: true, shown: account.freeze !== "guardians", tally: votes.data?.freeze, verb: "Vote to freeze" },
    { freeze: false, shown: account.freeze !== "none", tally: votes.data?.unfreeze, verb: "Vote to unfreeze" },
  ].filter(({ shown }) => shown);

  return (
    <Panel title="Guardian freeze" aside={<FreezeBadge freeze={account.freeze} />}>
      <div className="grid gap-4">
        {ballots.map(({ freeze, tally, verb }) => (
          <div key={verb} className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <button
              type="button" className="btn btn-secondary" disabled={Boolean(guardianBlock) || !tally || tally[1]}
              onClick={() => call({
                title: verb, confirm: verb, functionName: "voteFreeze", args: [freeze],
                note: freeze
                  ? "At the threshold the account freezes. The owner key cannot lift a guardian freeze."
                  : "At the threshold the account can send again.",
              })}
            >
              {verb}
            </button>
            <span className="text-sm text-muted">
              {tally ? `${tally[0]} of ${account.threshold} votes${tally[1] ? ", including yours" : ""}` : votes.isError ? "Votes unknown" : "Reading votes"}
            </span>
          </div>
        ))}
        {guardianBlock && <p className="text-sm text-muted">{guardianBlock}</p>}
      </div>
    </Panel>
  );
}

const proposalBadge: Record<ProposalStatus, [Tone, string]> = {
  collecting: ["info", "Collecting approvals"], waiting: ["info", "In the delay"], ready: ["warn", "Ready to finalize"],
  executed: ["good", "Finalized"], cancelled: ["neutral", "Cancelled"], expired: ["neutral", "Expired"], stale: ["neutral", "No longer applies"],
};

function Proposals({ account }: { account: AccountState }) {
  const history = useHistory(account.address);
  const query = useProposals(account.address);
  const all = query.data ?? [];
  const isOpen = ({ status }: Proposal) => ["collecting", "waiting", "ready"].includes(status);
  return (
    <Panel title="Recovery requests" aside={<Freshness query={history} />} flush>
      {(history.isError || query.isError || history.data?.problem) && (
        <div className="surface-body stack stack-tight">
          <ErrorState query={history} what="Recovery requests" />
          {!history.isError && <ErrorState query={query} what="Recovery requests" />}
          {history.data?.problem && (
            <Notice tone="warn" title="Older requests may be missing">QMSScan did not answer, so only blocks after {history.data.recentFrom.toString()} were read.</Notice>
          )}
        </div>
      )}
      {all.length > 0 ? (
        <ul>
          {[...all.filter(isOpen), ...all.filter((p) => !isOpen(p))].map((proposal) => <ProposalCard key={proposal.id} account={account} proposal={proposal} />)}
        </ul>
      ) : history.isPending || query.isPending ? !history.isError && !query.isError && <div className="surface-body"><LoadingSkeleton /></div>
        : !query.isError && !history.isError && <EmptyState icon={LifeBuoy} title="No recovery requested">A guardian can start one below.</EmptyState>}
    </Panel>
  );
}

function newKeyOf(proposal: Proposal): Address | null {
  if (!live || proposal.newValidator !== live.contracts.ecdsaValidator.address) return null;
  return decodeAbiParameters([{ type: "address" }], proposal.newConfig)[0];
}

function ProposalCard({ account, proposal }: { account: AccountState; proposal: Proposal }) {
  const open = useAction();
  const { address, guardian, blocked } = useRole(account);
  const call = useGuardianCall(account);
  const heads = useHeads();
  const [problem, setProblem] = useState<string | null>(null);
  const key = newKeyOf(proposal);
  const { status } = proposal;
  const active = ["collecting", "waiting", "ready"].includes(status);
  const approved = holds(proposal.approvedBy, address);
  const [tone, label] = proposalBadge[status];
  const details: [string, ReactNode][] = [
    ["New key", key ? <AccountAddress key="k" value={key} full /> : "Unknown validator"],
    ["Proposal", <span key="p" className="font-mono text-[0.8125rem] break-all">{proposal.id}</span>],
  ];
  const chainTime = heads.data?.latest.timestamp;

  async function ownerCancel() {
    if (!address || !account.signer) return;
    setProblem(null);
    try {
      const c = await signingContext(account);
      open({
        title: "Cancel recovery", confirm: "Cancel recovery", label: "Cancel recovery",
        rows: [["Account", <AccountAddress key="a" value={account.address} full />], ...details],
        sender: address, account: account.address,
        signatures: [{ by: account.signer, label: "Approval", data: typed.cancelRecovery(c, proposal.id) }],
        request: ([signature]) => ({
          to: account.address,
          data: encodeFunctionData({ abi: accountAbi, functionName: "cancelRecovery", args: [proposal.id, authOf(c), signature] }),
        }),
      });
    } catch (error) {
      setProblem(explain(error).message);
    }
  }

  return (
    <li className="grid gap-5 border-t border-line px-4 py-5 first:border-t-0 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-medium">New key {key ? <span className="font-mono text-[0.9em]">{shorten(key)}</span> : "with an unknown validator"}</h3>
        <StatusBadge tone={tone}>{label}</StatusBadge>
      </div>
      <Rows rows={[
        ["Proposal ID", <span key="i" className="inline-flex items-center gap-1"><span className="font-mono text-[0.8125rem]" title={proposal.id}>{shorten(proposal.id, 10, 8)}</span><CopyButton value={proposal.id} label="proposal ID" /></span>],
        ["Proposed in", <ExplorerLink key="t" kind="tx" value={proposal.proposedTx} />],
        ["Proposed new key", key ? <AccountAddress key="k" value={key} full /> : "Unknown validator"],
        ["Approvals", <span key="a" className="grid gap-2">
          <span>{proposal.approvals.toString()} of {account.threshold.toString()}{proposal.approvedBy.length > 0 && <span className="text-sm text-muted"> from {proposal.approvedBy.map((g) => shorten(g)).join(", ")}</span>}</span>
          <span className="segments max-w-40" aria-hidden>{Array.from({ length: Number(account.threshold) }, (_, i) => <i key={i} data-on={BigInt(i) < proposal.approvals} />)}</span>
        </span>],
        ["Can be finalized", availability(proposal, chainTime)],
        ["Expires", formatTime(proposal.expiry)],
      ]} />
      <RecoveryTimeline proposal={proposal} />
      {problem && <Notice tone="bad">{problem}</Notice>}
      {active && (
        <div className="flex flex-wrap items-center gap-3">
          {status === "ready" && (
            <button type="button" className="btn btn-primary" disabled={Boolean(blocked)} onClick={() => call({
              title: "Finalize recovery", confirm: "Replace the key", functionName: "executeRecovery", args: [proposal.id], rows: details,
              note: "The new key takes over and the old one stops working. Anyone can send this transaction.",
            })}>Finalize recovery</button>
          )}
          {status === "collecting" && guardian && !approved && (
            <button type="button" className="btn btn-primary" disabled={Boolean(blocked)} onClick={() => call({
              title: "Approve recovery", confirm: "Approve recovery", functionName: "approveRecovery", args: [proposal.id], rows: details,
              note: "Confirm the new key with the owner in person or by phone before you approve.",
            })}>Approve recovery</button>
          )}
          {guardian && (
            <button type="button" className="btn btn-secondary" disabled={Boolean(blocked)} onClick={() => call({
              title: "Vote to cancel recovery", confirm: "Vote to cancel", functionName: "voteCancelRecovery", args: [proposal.id], rows: details,
              note: "At the threshold this recovery stops and has to be proposed again.",
            })}>Vote to cancel</button>
          )}
          {account.signer && (
            <button type="button" className="btn btn-danger" disabled={Boolean(blocked)} onClick={ownerCancel}>Cancel with the current key</button>
          )}
          {blocked && <span className="text-sm text-muted">{blocked}</span>}
        </div>
      )}
    </li>
  );
}

/** Counted against the chain's clock, which is the one the contract uses. */
function availability({ status, executeAfter }: Proposal, chainTime: bigint | undefined): ReactNode {
  if (status === "executed") return "Already finalized";
  if (["cancelled", "expired", "stale"].includes(status)) return "No longer possible";
  if (executeAfter === 0n) return "The delay starts when there are enough approvals";
  if (status === "ready") return `Now, since ${formatTime(executeAfter)}`;
  const left = chainTime === undefined ? null : executeAfter - chainTime;
  return <>{formatTime(executeAfter)}{left !== null && left > 0n && <span className="block text-sm text-muted">In {formatDuration(Number(left))} by chain time</span>}</>;
}

function RecoveryTimeline({ proposal }: { proposal: Proposal }) {
  const { status, executeAfter } = proposal;
  const ended = { cancelled: "Cancelled", expired: "Expired", stale: "Replaced by a newer key or guardian set" }[status as string];
  const steps: ["done" | "now" | "next" | "stopped", ReactNode][] = [
    ["done", "Proposed"],
    [executeAfter > 0n ? "done" : ended ? "next" : "now", "Approved"],
    [status === "ready" || status === "executed" ? "done" : status === "waiting" ? "now" : "next", "Delay passed"],
    ended ? ["stopped", ended] : [status === "executed" ? "done" : status === "ready" ? "now" : "next", "Finalized"],
  ];
  return (
    <ol className="grid gap-3 sm:grid-cols-4" aria-label="Timeline">
      {steps.map(([state, text], i) => (
        <li key={i} data-state={state} className="flex items-center gap-3 text-sm">
          <span className="node" aria-hidden>{state === "done" ? <Check /> : state === "stopped" ? <Minus /> : i + 1}</span>
          <span className={state === "next" ? "text-muted" : ""}>{text}<span className="sr-only">{state === "done" ? " (done)" : " (not done)"}</span></span>
        </li>
      ))}
    </ol>
  );
}

function ProposeRecovery({ account }: { account: AccountState }) {
  const { guardianBlock } = useRole(account);
  const call = useGuardianCall(account);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const key = addressOf(text);
  const clash = key && (account.signer && isAddressEqual(key, account.signer)
    ? "This is already the account's key." : holds(account.guardians, key) ? "A guardian address should not become the key." : null);
  return (
    <Panel title="Propose a recovery">
      <form
        className="form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!key || !live) return;
          setProblem(null);
          try {
            const { timestamp } = await reader.getBlock({ blockTag: "latest" });
            const expiry = timestamp + account.recoveryDelay + PROPOSAL_MARGIN;
            call({
              title: "Propose recovery", confirm: "Propose recovery", functionName: "proposeRecovery",
              args: [live.contracts.ecdsaValidator.address, typed.signerConfig(key), expiry],
              rows: [["New key", <AccountAddress key="k" value={key} full />], ["Expires", formatTime(expiry)]],
              note: "This also counts as your approval. The new key does not sign here, so check the address with its owner first. A wrong address would lock the account.",
              onSent: () => setText(""),
            });
          } catch (error) {
            setProblem(explain(error).message);
          }
        }}
      >
        <AddressField label="New key" value={text} onChange={setText} error={clash} hint="The replacement key's address, confirmed with the account owner." />
        {problem && <Notice tone="bad">{problem}</Notice>}
        <div className="flex flex-wrap items-center gap-4">
          <button className="btn btn-primary" disabled={Boolean(guardianBlock) || !key || Boolean(clash)}>Review proposal</button>
          {guardianBlock && <p className="text-sm text-muted">{guardianBlock}</p>}
        </div>
      </form>
    </Panel>
  );
}

function Policy({ account }: { account: AccountState }) {
  const open = useAction();
  const { address, blocked } = useRole(account);
  const [editing, setEditing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const form = useGuardianForm([...account.guardians], [account.signer]);
  const reason = blocked ?? (account.freeze === "guardians" ? "Guardians froze this account, so its key cannot change them." : account.signer ? null : "This account's validator is not supported here.");

  async function review() {
    if (!form.valid || !address || !account.signer) return;
    setProblem(null);
    try {
      const c = await signingContext(account);
      const set = { guardians: form.valid, threshold: BigInt(form.threshold) };
      open({
        title: "Change guardians", confirm: "Change guardians", label: "Change guardians",
        rows: [
          ["Account", <AccountAddress key="a" value={account.address} full />],
          ["Guardians", <span key="g" className="grid gap-1 font-mono text-[0.8125rem] break-all">{form.valid.map((g) => <span key={g}>{g}</span>)}</span>],
          ["Approvals needed", `${form.threshold} of ${form.valid.length}`],
        ],
        note: "Open recovery proposals stop applying, because they belong to the old guardians.",
        sender: address, account: account.address,
        signatures: [{ by: account.signer, label: "Approval", data: typed.updateGuardians(c, set) }],
        request: ([signature]) => ({
          to: account.address,
          data: encodeFunctionData({ abi: accountAbi, functionName: "updateGuardians", args: [set.guardians, set.threshold, authOf(c), signature] }),
        }),
      });
    } catch (error) {
      setProblem(explain(error).message);
    }
  }

  return (
    <Panel title="Guardians" aside={!editing && <button type="button" className="mini-link" onClick={() => setEditing(true)}><Pencil aria-hidden />Edit guardians</button>}>
      {editing ? (
        <div className="form">
          <GuardianConfig form={form} />
          {problem && <Notice tone="bad">{problem}</Notice>}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-primary" disabled={Boolean(reason) || !form.valid} onClick={review}>Review guardians</button>
            <button type="button" className="btn btn-secondary" onClick={() => setEditing(false)}>Cancel</button>
            {reason && <span className="text-sm text-muted">{reason}</span>}
          </div>
        </div>
      ) : (
        <>
          <ul className="list">
            {account.guardians.map((guardian) => (
              <li key={guardian} className="flex flex-wrap items-center justify-between gap-x-4">
                <AccountAddress value={guardian} />
                {address && isAddressEqual(guardian, address) && <StatusBadge tone="info" icon={User}>You</StatusBadge>}
              </li>
            ))}
          </ul>
          <div className="mt-4 border-t border-line pt-4">
            <Rows rows={[["Approvals needed", `${account.threshold} of ${account.guardians.length}`], ["Recovery delay", formatDuration(Number(account.recoveryDelay))]]} />
          </div>
        </>
      )}
    </Panel>
  );
}
