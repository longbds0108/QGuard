"use client";

import { Check, Download, Minus, MoveRight } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { isAddressEqual, type Address } from "viem";
import {
  batchOperation, destinationProblems, formatAmount, isMoveVerified, moveReportToMarkdown, nextBatch, operations, planAccountMove, quoteFees, readAccount,
  readRecoveryAccount, readStateFinality, reportAccountMove, resumeAccountMove, shorten, unmoved, type AccountMove, type AccountState, type BatchStatus, type MoveBatch,
  type PlanAsset, type RecoveryAccountSetup, type RecoveryAccountState, type Scan,
} from "qguard-sdk";
import { withMove } from "@/lib/qguard/storage";
import { AccountSelector } from "../account-bits";
import { labelled, useAction } from "../action";
import { approvalsKnown, ScanCoverage, tokenAmount } from "../scanner";
import { holds, live, POLL_MS, reader, refreshBalances, useAccounts, useAccountState, useObservation, useRead, useSaved, useScan, useWallet } from "../state";
import {
  AccountAddress, DataTable, download, EmptyState, ErrorState, ExplorerLink, Freshness, LoadingSkeleton, Notice, PageHeader, Panel, Rows, Spinner, StatusBadge,
  Token, TokenIcon, type Tone,
} from "../ui";
import { ActionRow, ExperimentalNotice, NotDeployed, usePrepare } from "./bits";
import { setupRows } from "./create";
import { LimitList, v1Limits } from "./security";
import { recovery, saveV2, useChosenSetup, useRecoveryAccount, useSavedV2, useV2Accounts, useV2Block } from "./state";

const QMS: PlanAsset = { kind: "native", token: null, symbol: "QMS", decimals: 18 };
const amountOf = ({ asset, amount }: { asset: PlanAsset; amount: string }) => `${formatAmount(BigInt(amount), asset.decimals, asset.decimals)} ${asset.symbol}`;

const steps = [
  "Scan the old account", "Find what can move", "Know its limits", "Create the new account", "Verify the new account", "Plan batches", "Simulate them",
  "Review balances and fees", "Send batches", "Wait for finality", "Verify balances", "Report",
];
function Steps({ current }: { current: number }) {
  return (
    <Panel title={current > steps.length ? "All 12 steps done" : `Step ${current} of ${steps.length}: ${steps[current - 1]}`}>
      <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Steps">
        {steps.map((label, i) => {
          const state = i + 1 < current ? "done" : i + 1 === current ? "now" : "next";
          return (
            <li key={label} data-state={state} aria-current={state === "now" ? "step" : undefined} className="flex items-center gap-3 text-sm">
              <span className="node" aria-hidden>{state === "done" ? <Check /> : i + 1}</span>
              <span className={state === "next" ? "text-muted" : ""}>{label}{state === "done" && <span className="sr-only"> (done)</span>}</span>
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}

export function MoveToV2() {
  const source = useAccounts();
  const destination = useV2Accounts();
  const { moves } = useSavedV2();
  const [view, setView] = useState<string | null>(null);
  // One that can still go on comes first. One that was replaced by a newer plan never does, so it must not hide that.
  const goesOn = (other: AccountMove) => nextBatch(other) !== null || other.batches.some(({ status }) => status === "awaiting-finality");
  const move = view === "new" ? undefined : moves.find(({ id }) => id === view) ?? moves.find(goesOn) ?? moves[0];
  const others = moves.filter(({ id }) => id !== move?.id);
  return (
    <>
      <PageHeader title="Move to version 2" action={move && <button type="button" className="btn btn-secondary" onClick={() => setView("new")}>New move</button>}>
        An account cannot be upgraded. Its assets move to a new account with a new address, in signed batches.
      </PageHeader>
      <div className="stack">
        <ExperimentalNotice />
        {!live || !recovery ? (
          <>
            <Steps current={1} />
            <NotDeployed>There is no version 2 account to move assets to. Version 1 accounts keep working as they are.</NotDeployed>
            {source.selected && <V1Limits address={source.selected} />}
          </>
        ) : move ? <MoveView key={move.id} move={move} onRest={() => setView("new")} />
          : !source.selected ? (
            <><Steps current={1} /><div className="surface"><EmptyState icon={MoveRight} title="Open your version 1 account first" action={<Link href="/app/account" className="btn btn-primary">Open an account</Link>}>Its assets are read first. Nothing moves until you sign.</EmptyState></div></>
          ) : <NewMove key={`${source.selected}${destination.selected}`} source={source.selected} destination={destination.selected} onStart={setView} />}
        {others.length > 0 && (
          <Panel title="Other moves" flush>
            <DataTable
              label="Other moves" rows={others} rowKey={({ id }) => id}
              columns={[
                { header: "From", cell: (other) => <ExplorerLink kind="address" value={other.source} /> },
                { header: "To", cell: (other) => <ExplorerLink kind="address" value={other.destination} /> },
                { header: "Batches", cell: (other) => `${other.batches.filter(({ status }) => status === "verified").length} of ${other.batches.length} verified` },
                { header: "Actions", cell: ({ id }) => <button type="button" className="mini-link" onClick={() => setView(id)}>Open move</button> },
              ]}
            />
          </Panel>
        )}
      </div>
    </>
  );
}

function V1Limits({ address }: { address: Address }) {
  const { data } = useAccountState(address);
  return data ? <LimitsPanel account={data} /> : null;
}
const LimitsPanel = ({ account }: { account: AccountState }) => (
  <Panel title="Why leave version 1">
    <LimitList items={v1Limits(account)} />
    <p className="mt-4 text-sm text-muted">Version 2 changes the first two. It is not audited and not quantum-resistant either.</p>
  </Panel>
);

// ------------------------------------------------------------------- new move

interface Draft {
  move: AccountMove;
  warnings: string[];
  maxFeePerGas: bigint;
}

function NewMove({ source, destination, onStart }: { source: Address; destination: Address | null; onStart: (id: string) => void }) {
  const scan = useScan(source);
  const old = useAccountState(source);
  const account = useRecoveryAccount(destination);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [checked, setChecked] = useState(false);
  const chosen = useChosenSetup(destination);
  const to = account.data;
  // Compared with what was chosen here. Without that, a person has to say that the parties are right.
  const wanted: RecoveryAccountSetup | null = chosen ?? (to && checked && to.signer ? { ...to, signer: to.signer } : null);
  const problems = to ? destinationProblems(to, wanted ?? { ...to, signer: to.signer ?? source }, old.data ?? undefined) : [];
  const finality = useStateFinalityOf(to);
  const ready = Boolean(to && wanted && problems.length === 0 && finality === true);
  const current = !scan.data || !old.data ? 1 : !to ? 4 : draft ? 8 : ready ? 6 : 5;

  if (draft && to) {
    return (
      <>
        <Steps current={8} />
        <Review draft={draft} scan={scan.data} onBack={() => setDraft(null)} onStart={() => { saveV2((saved) => withMove(saved, draft.move)); onStart(draft.move.id); }} />
      </>
    );
  }
  return (
    <>
      <Steps current={current} />
      <ErrorState query={scan} what="The old account's assets" />
      <ErrorState query={old} what="The old account" />
      {old.data === null && <Notice tone="bad" title="This is not a version 1 account">Open one on the Smart Account page.</Notice>}
      {old.data && old.data.freeze !== "none" && <Notice tone="bad" title="The old account is frozen">Nothing can leave it until it is unfrozen, on the Security or Recovery page.</Notice>}
      <div className="grid-main">
        <div className="stack">
          <Destination account={to} query={account} address={destination} chosen={chosen} problems={problems} final={finality} checked={checked} onChecked={setChecked} />
          {scan.data ? <Choose scan={scan.data} source={source} account={ready ? to! : null} wanted={wanted} onDraft={setDraft} freshness={<Freshness query={scan} />} />
            : !scan.isError && <div className="surface surface-body"><LoadingSkeleton lines={5} /></div>}
          {scan.data && <ScanCoverage coverage={scan.data.coverage} />}
        </div>
        <div className="stack">
          <SourcePanel source={source} />
          {old.data && <LimitsPanel account={old.data} />}
          {scan.data && <StaysBehind scan={scan.data} />}
        </div>
      </div>
    </>
  );
}

function useStateFinalityOf(account: RecoveryAccountState | null | undefined) {
  const { data } = useRead({
    queryKey: ["state-finality", account?.address, account?.blockNumber.toString()], enabled: Boolean(account),
    queryFn: () => readStateFinality(reader, account!), placeholderData: (previous) => previous,
  });
  return data?.final;
}

function SourcePanel({ source }: { source: Address }) {
  const { accounts } = useAccounts();
  return <Panel title="Old account"><div className="grid gap-3"><AccountAddress value={source} /><AccountSelector accounts={accounts} selected={source} /></div></Panel>;
}

function Destination({ address, account, query, chosen, problems, final, checked, onChecked }: {
  address: Address | null; account: RecoveryAccountState | null | undefined; query: Parameters<typeof ErrorState>[0]["query"];
  chosen: RecoveryAccountSetup | null; problems: string[]; final: boolean | undefined; checked: boolean; onChecked: (checked: boolean) => void;
}) {
  const create = <Link href="/app/v2/create" className="btn btn-primary">Create a version 2 account</Link>;
  return (
    <Panel title="New account">
      {!address ? <EmptyState title="No version 2 account yet" action={create}>Assets can only move to an account that is already on chain.</EmptyState> : (
        <div className="stack">
          <ErrorState query={query} what="The new account" />
          {account === null && <Notice tone="warn" title="It is not on chain yet">Wait for the creation to land. Nothing can be planned before.</Notice>}
          {account && (
            <>
              <Rows rows={[["Address", <AccountAddress key="a" value={address} full />], ...(account.signer ? setupRows({ ...account, signer: account.signer }) : [])]} />
              {problems.length > 0 ? <Notice tone="bad" title="Do not send assets there">{problems.join(" ")}</Notice>
                : !chosen ? (
                  <label className="flex items-start gap-3">
                    <input type="checkbox" className="checkbox mt-0.5" checked={checked} onChange={(event) => onChecked(event.target.checked)} />
                    <span>I compared every address above, and they are the ones I chose.<span className="block text-sm text-muted">The account was not created in this browser, so QGuard cannot compare them.</span></span>
                  </label>
                ) : final ? <Notice tone="good" title="Verified: exactly what you chose, and final" /> : <Notice title="It matches what you chose, but is not final yet">This usually takes about a minute.</Notice>}
              {!chosen && checked && !final && <Notice title="Its block is not final yet">This usually takes about a minute.</Notice>}
            </>
          )}
        </div>
      )}
    </Panel>
  );
}

const StaysBehind = ({ scan }: { scan: Scan }) => (
  <Panel title="What does not move">
    <Rows rows={[
      ["NFTs", scan.nfts === null ? "Could not be checked" : scan.nfts.count ? `${scan.nfts.count}${scan.nfts.more ? " or more" : ""} seen. They stay.` : "None seen"],
      ["Approvals", approvalsKnown(scan) ? `${scan.approvals.length} seen. They stay active on the old account until revoked.` : "Unknown"],
      ["Staking, liquidity, debt", "Not checked. Close them yourself first."],
      ["Roles and ownership", "Not checked. Transfer them yourself."],
    ]} />
  </Panel>
);

function Choose({ scan, source, account, wanted, onDraft, freshness }: {
  scan: Scan; source: Address; account: RecoveryAccountState | null; wanted: RecoveryAccountSetup | null; onDraft: (draft: Draft) => void; freshness: ReactNode;
}) {
  const { problem, busy, prepare } = usePrepare();
  const [off, setOff] = useState<Record<string, boolean>>({});
  const choices = [
    ...scan.tokens.filter(({ balance }) => balance !== 0n).map((token) => ({
      id: token.address as string, balance: tokenAmount(token),
      asset: { kind: "erc20", token: token.address, symbol: token.symbol, decimals: token.decimals ?? 0 } satisfies PlanAsset,
      problem: token.balance === null ? "Its balance could not be read." : token.decimals === null ? "It does not report its decimals." : null,
    })),
    {
      id: "native", balance: scan.native === null ? "Unknown" : formatAmount(scan.native, 18), asset: QMS,
      problem: scan.native === null ? "Its balance could not be read." : scan.native === 0n ? "There is none to move." : null,
    },
  ];
  const active = choices.filter((choice) => !choice.problem && !off[choice.id]);
  const plan = () => prepare(async () => {
    if (!account || !wanted || !live || !recovery) return;
    const [result, fees] = await Promise.all([
      planAccountMove({ reader, from: live, to: recovery, source, destination: account.address, wanted, assets: active.map(({ asset }) => ({ asset, amount: "max" as const })) }),
      quoteFees(reader),
    ]);
    onDraft({ ...result, maxFeePerGas: fees.maxFeePerGas });
  });
  return (
    <Panel title="Assets that can move" aside={freshness}>
      <ul className="list">
        {choices.map((choice) => (
          <li key={choice.id}>
            <label className="flex items-center gap-3">
              <input type="checkbox" className="checkbox" checked={!choice.problem && !off[choice.id]} disabled={Boolean(choice.problem)} onChange={(event) => setOff({ ...off, [choice.id]: !event.target.checked })} />
              <TokenIcon symbol={choice.asset.symbol} native={choice.id === "native"} />
              <span className="min-w-0"><span className="block font-medium">{choice.asset.symbol}</span><span className="block text-sm break-all text-muted">Balance {choice.balance}{choice.problem && `. ${choice.problem}`}</span></span>
            </label>
          </li>
        ))}
      </ul>
      <div className="mt-5 grid gap-4">
        {problem && <Notice tone="bad" title="The move could not be planned">{problem}</Notice>}
        <ActionRow reason={!account ? "The new account has to be verified first." : active.length === 0 ? "Choose at least one asset." : "The whole balance of each one moves."}>
          <button type="button" className="btn btn-primary" disabled={busy || !account || active.length === 0} onClick={plan}>{busy ? <><Spinner />Simulating batches</> : "Plan and simulate"}</button>
        </ActionRow>
      </div>
    </Panel>
  );
}

function Review({ draft, scan, onBack, onStart }: { draft: Draft; scan: Scan | undefined; onBack: () => void; onStart: () => void }) {
  const { move, warnings, maxFeePerGas } = draft;
  const blocked = useV2Block();
  const highest = move.batches.reduce((sum, { gas }) => sum + BigInt(gas) * maxFeePerGas, 0n);
  const planned = move.batches.flatMap(({ items }) => items);
  const left = scan ? [
    ...scan.tokens.filter(({ address, balance }) => balance !== 0n && !planned.some(({ asset }) => asset.token && isAddressEqual(asset.token, address))).map(({ symbol }) => symbol),
    ...(scan.native && !planned.some(({ asset }) => !asset.token) ? ["QMS"] : []),
  ] : null;
  return (
    <div className="grid-main">
      <Panel title="Review the move" flush>
        <DataTable
          label="Planned batches" rows={move.batches} rowKey={({ nonce }) => nonce}
          columns={[
            { header: "Batch", cell: ({ nonce }) => `Account nonce ${nonce}` },
            { header: "Moves together", cell: ({ items }) => <span className="grid gap-1 wrap-anywhere">{items.map((item) => <span key={item.asset.token ?? "native"}>{amountOf(item)}</span>)}</span> },
            { header: "Highest fee", align: "right", nowrap: true, cell: ({ gas }) => `${formatAmount(BigInt(gas) * maxFeePerGas, 18, 9)} QMS` },
          ]}
        />
        <div className="surface-body stack stack-tight border-t border-line">
          <Notice tone="good" title="Simulated">All transfers ran together against block {move.snapshot.number}, without sending anything.</Notice>
          <Notice tone="warn" title="Know before you start"><ul className="grid gap-1">{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></Notice>
        </div>
      </Panel>
      <div className="aside-sticky">
        <Panel title="Summary">
          <Rows rows={[
            ["From", <AccountAddress key="f" value={move.source} full />], ["To", <AccountAddress key="t" value={move.destination} full />],
            ["Signatures", `${move.batches.length} by the old account's owner key`],
            ["Highest network fee", `${formatAmount(highest, 18, 9)} QMS, paid by the wallet that sends`],
            ["Stays in the old account", left === null ? "Unknown" : left.join(", ") || "Nothing that was found"],
          ]} />
          <div className="mt-5 grid gap-3 border-t border-line pt-5">
            <button type="button" className="btn btn-primary w-full" disabled={Boolean(blocked)} onClick={onStart}>Start the move</button>
            <button type="button" className="btn btn-secondary w-full" onClick={onBack}>Change it</button>
            <p className="text-sm text-muted">{blocked ?? "You still sign and confirm every batch."}</p>
          </div>
        </Panel>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ execution

const batchBadge: Record<BatchStatus, [Tone, string]> = {
  pending: ["neutral", "Not sent"], "awaiting-finality": ["info", "Awaiting finality"], verified: ["good", "Verified"], superseded: ["warn", "Did not run"],
  failed: ["bad", "Wrong amounts"], unknown: ["warn", "Not enough data"],
};
const sentLabel = (move: AccountMove, batch: MoveBatch) => `Move batch ${batch.nonce} to ${shorten(move.destination)}`;

function MoveView({ move, onRest }: { move: AccountMove; onRest: () => void }) {
  const progress = useRead({
    queryKey: ["v2-move", move.id], refetchInterval: POLL_MS,
    queryFn: async () => {
      const now = await resumeAccountMove(reader, move);
      // Only what the chain says is kept. An "unknown" of this moment is shown, not stored over a better answer.
      if (JSON.stringify(now.batches) !== JSON.stringify(move.batches) && !now.batches.some(({ status }) => status === "unknown")) {
        saveV2((saved) => (saved.moves.some(({ id }) => id === move.id) ? withMove(saved, now) : saved));
        void refreshBalances();
      }
      return now;
    },
  });
  // Until the chain has answered on this visit, nothing may be sent.
  const now = progress.isError ? null : progress.data ?? null;
  const shown = now ?? move;
  const verified = now !== null && isMoveVerified(now);
  const next = now && nextBatch(now);
  const stopped = shown.batches.some(({ status }) => status === "superseded" || status === "failed");
  const awaiting = shown.batches.some(({ status }) => status === "awaiting-finality");
  return (
    <>
      <Steps current={verified ? 13 : next ? 9 : awaiting ? 10 : stopped ? 11 : 9} />
      <ErrorState query={progress} what="The state of this move" />
      {verified && <Notice tone="good" title="Every batch is final and every amount arrived">The old account still exists. Keep its key and guardians until nothing arrives there any more.</Notice>}
      {!verified && stopped && (
        <Notice tone="warn" title="The move is not complete" action={unmoved(shown).length > 0 ? <button type="button" className="btn btn-secondary" onClick={onRest}>Plan what is left</button> : undefined}>
          {unmoved(shown).length > 0 ? `Still in the old account: ${unmoved(shown).map(amountOf).join(", ")}.` : "A batch did not move the planned amounts. See below."}
        </Notice>
      )}
      <div className="grid-main">
        <div className="stack">
          <Panel title="Batches" aside={<Freshness query={progress} />}>
            <ol className="transfers">
              {shown.batches.map((batch, i) => {
                const mark = batch.status === "verified" ? "done" : ["superseded", "failed", "unknown"].includes(batch.status) ? "stopped" : batch.status === "pending" ? "next" : "active";
                return (
                  <li key={batch.nonce} data-state={mark}>
                    <span className="node" aria-hidden>{mark === "done" ? <Check /> : mark === "stopped" ? <Minus /> : i + 1}</span>
                    <div className="grid justify-items-start gap-2">
                      <h3 className="font-medium wrap-anywhere">{batch.items.map(amountOf).join(", ")}</h3>
                      <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
                        <StatusBadge tone={batchBadge[batch.status][0]}>{batchBadge[batch.status][1]}</StatusBadge>{batch.txHash && <ExplorerLink kind="tx" value={batch.txHash} />}
                      </p>
                      {batch.detail && <p className="text-sm text-muted">{batch.detail}</p>}
                      {next?.nonce === batch.nonce && <Send move={shown} batch={batch} />}
                    </div>
                  </li>
                );
              })}
            </ol>
          </Panel>
          {shown.batches.some(({ status }) => status !== "pending") && <MoveResult move={shown} />}
        </div>
        <div className="aside-sticky">
          <Panel title="Summary">
            <Rows rows={[
              ["From", <AccountAddress key="f" value={move.source} />], ["To", <AccountAddress key="t" value={move.destination} />],
              ["Verified", `${shown.batches.filter(({ status }) => status === "verified").length} of ${shown.batches.length} batches`],
              ["If this page closes", "Nothing is lost. The state is read from the chain again."],
            ]} />
          </Panel>
        </div>
      </div>
    </>
  );
}

function Send({ move, batch }: { move: AccountMove; batch: MoveBatch }) {
  const open = useAction();
  const { address, addresses } = useWallet();
  const blocked = useV2Block();
  const old = useAccountState(move.source);
  const { problem, busy, prepare } = usePrepare();
  // One that is on its way must land or disappear before the same batch is offered again.
  const label = sentLabel(move, batch);
  const sent = useSaved().sent.find((tx) => tx.label === label && tx.account && isAddressEqual(tx.account, move.source));
  const observation = useObservation(sent?.hash ?? null);
  const onItsWay = Boolean(sent) && (!observation.data || ["PENDING", "UNKNOWN", "RECONCILE", "AWAITING_FINALITY"].includes(observation.data.state));
  const owner = old.data?.signer;
  const reason = blocked ?? (onItsWay ? "It was sent and is not in a block yet. Wait for it." : !address ? "Connect a wallet." : !owner ? "Reading the old account."
    : !holds(addresses, owner) ? `Your wallet has not shared the old owner key ${shorten(owner)}.` : null);

  const review = () => prepare(async () => {
    // From the chain, right before signing. The same batch can never run twice: its account nonce is used up by the first.
    const fresh = await resumeAccountMove(reader, move);
    const wanted = nextBatch(fresh);
    if (wanted?.nonce !== batch.nonce) throw new Error("The old account has moved on. Look at the batches again.");
    const state = await readAccount(reader, live!, move.source);
    const target = await readStateFinality(reader, await requireDestination(move));
    if (!target.final) throw new Error("The new account changed a moment ago. Wait until that is final.");
    open({
      title: "Move to your version 2 account", label, confirm: "Send batch", sender: address!, account: move.source, on: live!,
      rows: [
        ["From", <AccountAddress key="f" value={move.source} full />], ["To", <AccountAddress key="t" value={move.destination} full />],
        ["Moves together", <span key="m" className="grid gap-1 wrap-anywhere">{batch.items.map((item) => <span key={item.asset.token ?? "native"}>{amountOf(item)}</span>)}</span>],
        ["Account nonce", batch.nonce],
      ],
      note: "All of it moves, or nothing. If your wallet does not answer, wait: the page finds the batch on chain by its nonce, and it cannot run twice.",
      ...labelled(batchOperation(fresh, wanted, await operations.signingContext(reader, live!, move.source), operations.ownerOf(state!)), "Signature by the old owner key"),
    });
  });
  return (
    <div className="grid gap-3">
      {observation.data?.receipt?.status === "reverted" && <Notice tone="warn" title="The last try failed">Nothing moved, only gas was spent. You can try again.</Notice>}
      {observation.data?.state === "NOT_FOUND" && <Notice tone="warn" title="The last try is not known to the network">It may have been dropped. Sending again is safe, because the batch can run only once.</Notice>}
      {problem && <Notice tone="bad">{problem}</Notice>}
      <ActionRow reason={reason}><button type="button" className="btn btn-primary" disabled={Boolean(reason) || busy} onClick={review}>{busy ? <><Spinner />Checking</> : "Review batch"}</button></ActionRow>
    </div>
  );
}

/** The destination again, right before money goes there. */
async function requireDestination(move: AccountMove) {
  const account = await readRecoveryAccount(reader, recovery!, move.destination);
  if (account.freeze !== "none") throw new Error("The new account is frozen. Check it before you send anything there.");
  return account;
}

function MoveResult({ move }: { move: AccountMove }) {
  const report = useRead({
    queryKey: ["v2-report", move.id, move.batches.map(({ status }) => status).join()], queryFn: () => reportAccountMove(reader, recovery!, move), refetchInterval: POLL_MS * 3,
    placeholderData: (previous) => previous,
  });
  const rest = useScan(move.source);
  if (!report.data) return report.isError ? <ErrorState query={report} what="The report" /> : <div className="surface surface-body"><LoadingSkeleton /></div>;
  const { status, balances, balancesAtBlock, missing, notChecked } = report.data;
  const name = `qguard-move-${move.id.slice(2, 10)}`;
  const tone: Tone = status === "VERIFIED" ? "good" : status === "INCOMPLETE" ? "bad" : "neutral";
  const left = rest.data ? [...rest.data.tokens.filter(({ balance }) => balance !== 0n).map(({ symbol }) => symbol), ...(rest.data.native ? ["QMS"] : [])] : null;
  return (
    <Panel title="Report" aside={<StatusBadge tone={tone}>{{ VERIFIED: "Verified", INCOMPLETE: "Incomplete", OPEN: "Not finished" }[status]}</StatusBadge>} flush>
      {balances ? (
        <DataTable
          label="Balances after the move" rows={balances} rowKey={({ asset }) => asset}
          columns={[
            { header: "Asset", cell: ({ asset }) => <Token symbol={asset} native={asset === "QMS"} /> },
            { header: "Old account", align: "right", cell: ({ source }) => source },
            { header: "New account", align: "right", cell: ({ destination }) => destination },
          ]}
        />
      ) : <div className="surface-body"><Notice tone="warn">The balances could not be read, so nothing about them is claimed.</Notice></div>}
      <div className="surface-body border-t border-line">
        <Rows rows={[
          ["Balances at", balancesAtBlock ? <>final block <ExplorerLink kind="block" value={balancesAtBlock}>{balancesAtBlock}</ExplorerLink></> : "Unknown"],
          ["Did not arrive", missing.length ? missing.map(({ amount, asset }) => `${amount} ${asset}`).join(", ") : "Nothing"],
          ["Still in the old account", left === null ? (rest.isError ? "Unknown" : "Reading") : left.join(", ") || "Nothing that was found"],
          ["Not checked", notChecked.join(", ")],
        ]} />
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" className="btn btn-secondary" onClick={() => download(`${name}.json`, "application/json", JSON.stringify(report.data, null, 2))}><Download aria-hidden />Download JSON</button>
          <button type="button" className="btn btn-secondary" onClick={() => download(`${name}.md`, "text/markdown", moveReportToMarkdown(report.data!))}><Download aria-hidden />Download Markdown</button>
        </div>
      </div>
    </Panel>
  );
}
