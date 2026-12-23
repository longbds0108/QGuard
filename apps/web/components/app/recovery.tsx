"use client";

import { useState, type ReactNode } from "react";
import { decodeAbiParameters, encodeFunctionData, isAddressEqual, type Address } from "viem";
import { Check } from "@/components/landing/icons";
import { accountAbi } from "@/lib/qguard/abi";
import type { AccountState } from "@/lib/qguard/account";
import { explain } from "@/lib/qguard/errors";
import type { Proposal, ProposalStatus } from "@/lib/qguard/events";
import { formatDuration, formatTime, shorten } from "@/lib/qguard/format";
import * as typed from "@/lib/qguard/typed-data";
import { GuardianConfig, useGuardianForm } from "./account";
import { useAction, type Action } from "./action";
import { authOf, signingContext, WithAccount } from "./account-bits";
import { holds, identity, live, POLL_MS, reader, useHeads, useHistory, useProposals, useRead, useWallet, useWriteBlock } from "./state";
import { AddressField, addressOf, AddressText, Badge, ExplorerLink, Freshness, Notice, PageHead, ReadError, Section, Skeleton } from "./ui";

/** Time guardians have left to act after the delay, before a proposal expires. */
const PROPOSAL_MARGIN = 7n * 86_400n;

export function Recovery() {
  return (
    <>
      <PageHead title="Recovery">
        If the key is lost, guardians propose a new one. It takes effect after a delay, so a recovery nobody asked for can be stopped.
      </PageHead>
      <WithAccount>
        {(account) => (
          <div key={`${account.address}${account.guardianSetVersion}`}>
            <Guardians account={account} />
            <Proposals account={account} />
            <ProposeRecovery account={account} />
            <ChangeGuardians account={account} />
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
      rows: [["Account", <AddressText key="a" value={account.address} full />], ...(call.rows ?? [])],
      sender: address!, account: account.address,
      request: () => ({ to: account.address, data: encodeFunctionData({ abi: accountAbi, functionName: call.functionName, args: call.args } as never) }),
    });
}

function Guardians({ account }: { account: AccountState }) {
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
    <Section title="Guardians" aside={<span className="text-sm text-muted">{account.threshold.toString()} of {account.guardians.length} needed, delay {formatDuration(Number(account.recoveryDelay))}</span>}>
      <ul className="grid gap-2">
        {account.guardians.map((guardian) => (
          <li key={guardian} className="flex flex-wrap items-center gap-x-4">
            <AddressText value={guardian} />
            {address && isAddressEqual(guardian, address) && <Badge tone="good">You</Badge>}
          </li>
        ))}
      </ul>
      <div className="mt-6 grid gap-4">
        {ballots.map(({ freeze, tally, verb }) => (
          <div key={verb} className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <button
              type="button" className="btn btn-secondary btn-sm" disabled={Boolean(guardianBlock) || !tally || tally[1]}
              onClick={() => call({
                title: verb, confirm: verb, functionName: "voteFreeze", args: [freeze],
                note: freeze
                  ? "At the threshold the account freezes. The owner key cannot lift a guardian freeze."
                  : "At the threshold the account can send again.",
              })}
            >
              {verb}
            </button>
            <span className="text-muted">
              {tally ? `${tally[0]} of ${account.threshold} votes${tally[1] ? ", including yours" : ""}` : "Reading votes"}
            </span>
          </div>
        ))}
        {guardianBlock && <p className="text-muted">{guardianBlock}</p>}
      </div>
    </Section>
  );
}

const proposalBadge: Record<ProposalStatus, ["good" | "wait" | "warn", string]> = {
  collecting: ["wait", "Collecting approvals"], waiting: ["wait", "In the delay"], ready: ["warn", "Ready to carry out"],
  executed: ["good", "Carried out"], cancelled: ["wait", "Cancelled"], expired: ["wait", "Expired"], stale: ["wait", "No longer applies"],
};

function Proposals({ account }: { account: AccountState }) {
  const history = useHistory(account.address);
  const query = useProposals(account.address);
  const all = query.data ?? [];
  const isOpen = ({ status }: Proposal) => ["collecting", "waiting", "ready"].includes(status);
  return (
    <Section title="Recovery proposals" aside={<Freshness query={history} />}>
      <div className="app-stack">
        <ReadError query={history} what="Proposals" />
        <ReadError query={query} what="Proposals" />
        {history.data?.problem && (
          <Notice tone="warn" title="Older proposals may be missing">QMSScan did not answer, so only blocks after {history.data.recentFrom.toString()} were read.</Notice>
        )}
      </div>
      {all.length > 0 ? (
        <ul className="list">
          {[...all.filter(isOpen), ...all.filter((p) => !isOpen(p))].map((proposal) => <ProposalRow key={proposal.id} account={account} proposal={proposal} />)}
        </ul>
      ) : history.isPending ? <Skeleton /> : !query.isError && !history.isError && <p className="text-muted">Nobody has proposed a recovery.</p>}
    </Section>
  );
}

function newKeyOf(proposal: Proposal): Address | null {
  if (!live || proposal.newValidator !== live.contracts.ecdsaValidator.address) return null;
  return decodeAbiParameters([{ type: "address" }], proposal.newConfig)[0];
}

function ProposalRow({ account, proposal }: { account: AccountState; proposal: Proposal }) {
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
    ["New key", key ? <AddressText key="k" value={key} full /> : "Unknown validator"],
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
        rows: [["Account", <AddressText key="a" value={account.address} full />], ...details],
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
    <li>
      <div className="title-row">
        <h3 className="font-medium">New key {key ? <span className="font-mono text-base">{shorten(key)}</span> : "with an unknown validator"}</h3>
        <Badge tone={tone}>{label}</Badge>
      </div>
      <RecoveryTimeline proposal={proposal} threshold={account.threshold} chainTime={chainTime} />
      {problem && <div className="mt-3"><Notice tone="bad">{problem}</Notice></div>}
      {active && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {status === "ready" && (
            <button type="button" className="btn btn-primary btn-sm" disabled={Boolean(blocked)} onClick={() => call({
              title: "Carry out recovery", confirm: "Replace the key", functionName: "executeRecovery", args: [proposal.id], rows: details,
              note: "The new key takes over and the old one stops working. Anyone can send this transaction.",
            })}>Carry out recovery</button>
          )}
          {status === "collecting" && guardian && !approved && (
            <button type="button" className="btn btn-primary btn-sm" disabled={Boolean(blocked)} onClick={() => call({
              title: "Approve recovery", confirm: "Approve recovery", functionName: "approveRecovery", args: [proposal.id], rows: details,
              note: "Confirm the new key with the owner in person or by phone before you approve.",
            })}>Approve recovery</button>
          )}
          {guardian && (
            <button type="button" className="btn btn-secondary btn-sm" disabled={Boolean(blocked)} onClick={() => call({
              title: "Vote to cancel recovery", confirm: "Vote to cancel", functionName: "voteCancelRecovery", args: [proposal.id], rows: details,
            })}>Vote to cancel</button>
          )}
          {account.signer && (
            <button type="button" className="btn btn-secondary btn-sm" disabled={Boolean(blocked)} onClick={ownerCancel}>Cancel with the current key</button>
          )}
          {blocked && <span className="text-muted">{blocked}</span>}
        </div>
      )}
    </li>
  );
}

function RecoveryTimeline({ proposal, threshold, chainTime }: { proposal: Proposal; threshold: bigint; chainTime: bigint | undefined }) {
  const { status, approvals, executeAfter, expiry, approvedBy, proposedTx } = proposal;
  const scheduled = executeAfter > 0n;
  const passed = status === "ready" || status === "executed";
  const steps: [boolean, ReactNode][] = [
    [true, <>Proposed in <ExplorerLink key="t" kind="tx" value={proposedTx} /></>],
    [scheduled, <>{approvals.toString()} of {threshold.toString()} approvals{approvedBy.length > 0 && <span className="text-muted"> from {approvedBy.map((g) => shorten(g)).join(", ")}</span>}</>],
    [passed, scheduled
      ? <>Can be carried out from {formatTime(executeAfter)}{status === "waiting" && chainTime !== undefined && <span className="text-muted">, in {formatDuration(Number(executeAfter - chainTime))} by chain time</span>}</>
      : "The delay starts when there are enough approvals"],
    [status === "executed", status === "executed" ? "Key replaced" : <>Expires {formatTime(expiry)}</>],
  ];
  return (
    <ol className="mt-3 grid gap-2">
      {steps.map(([done, text], i) => (
        <li key={i} className="flex items-start gap-3">
          <span className={`mt-1 ${done ? "text-teal" : "text-steel"}`} aria-hidden>
            {done ? <Check className="size-4" /> : <span className="block size-4 rounded-[3px] border border-current" />}
          </span>
          <span className="min-w-0">{text}<span className="sr-only">{done ? " (done)" : " (not done)"}</span></span>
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
    <Section title="Propose a recovery">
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
              rows: [["New key", <AddressText key="k" value={key} full />], ["Expires", formatTime(expiry)]],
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
          <button className="btn btn-primary btn-sm" disabled={Boolean(guardianBlock) || !key || Boolean(clash)}>Review proposal</button>
          {guardianBlock && <p className="text-muted">{guardianBlock}</p>}
        </div>
      </form>
    </Section>
  );
}

function ChangeGuardians({ account }: { account: AccountState }) {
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
          ["Account", <AddressText key="a" value={account.address} full />],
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
    <Section title="Change guardians">
      {editing ? (
        <div className="form">
          <GuardianConfig form={form} />
          {problem && <Notice tone="bad">{problem}</Notice>}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-primary btn-sm" disabled={Boolean(reason) || !form.valid} onClick={review}>Review guardians</button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(false)}>Cancel</button>
            {reason && <span className="text-muted">{reason}</span>}
          </div>
        </div>
      ) : (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(true)}>Edit guardians</button>
      )}
    </Section>
  );
}
