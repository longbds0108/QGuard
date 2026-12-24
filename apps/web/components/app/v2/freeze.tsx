"use client";

import { isAddressEqual } from "viem";
import { formatTime, recoveryOperations, type RecoveryAccountEvent, type RecoveryAccountState } from "qguard-sdk";
import { FreezeBadge } from "../account-bits";
import { labelled } from "../action";
import { reader, useRead } from "../state";
import { DataTable, ErrorState, ExplorerLink, Freshness, LoadingSkeleton, Notice, PageHeader, Panel } from "../ui";
import { ActionRow, ExperimentalNotice, People, Tally, usePrepare, useParts, useV2Action, WithRecoveryAccount } from "./bits";
import { eventTextV2 } from "./events";
import { freshContext, useFreezeVotes, useRecoveryHistory } from "./state";

export function EmergencyFreeze() {
  return (
    <>
      <PageHeader title="Emergency freeze">Stops everything the account sends. Approvals it already gave to other contracts keep working.</PageHeader>
      <div className="stack">
        <ExperimentalNotice />
        <WithRecoveryAccount>
          {(account) => (
            <div key={account.address} className="stack">
              <Meaning account={account} />
              <div className="grid-halves">
                <OwnerFreeze account={account} />
                <GuardianVotes account={account} />
              </div>
              <FreezeHistory account={account} />
            </div>
          )}
        </WithRecoveryAccount>
      </div>
    </>
  );
}

const Meaning = ({ account }: { account: RecoveryAccountState }) => ({
  none: <Notice title="The account is active">Freeze it if a key may be stolen. Nobody can spend while it is frozen, a recovery can still run.</Notice>,
  owner: <Notice tone="warn" title="Frozen by the owner key">The owner key can lift this freeze. If that key may be stolen, guardians should freeze the account too.</Notice>,
  guardians: <Notice tone="warn" title="Frozen by guardians">The owner key cannot lift it. {account.threshold.toString()} guardians can, or a finished recovery hands it to the new owner key.</Notice>,
})[account.freeze];

function OwnerFreeze({ account }: { account: RecoveryAccountState }) {
  const { address, needOwner } = useParts(account);
  const act = useV2Action(account);
  const { problem, busy, prepare } = usePrepare();
  const freeze = account.freeze === "none";
  const verb = freeze ? "Freeze account" : "Unfreeze account";
  const reason = needOwner ?? (address ? null : "Connect a wallet.") ?? (account.freeze === "guardians" ? "Only guardians can lift this freeze." : null);
  const review = () => prepare(async () => {
    const { context } = await freshContext(account);
    act({
      title: verb, confirm: verb, note: freeze ? "It takes effect as soon as this lands." : "The account can send again.",
      ...labelled(recoveryOperations.setFrozen(context, account.signer!, freeze), "Signature by the owner key"),
    });
  });
  return (
    <Panel title="With the owner key" aside={<FreezeBadge freeze={account.freeze} />}>
      <div className="grid gap-4">
        <p className="text-muted">One signature is enough. Any connected wallet can send it and pay the gas.</p>
        {problem && <Notice tone="bad">{problem}</Notice>}
        <ActionRow reason={reason}><button type="button" className={freeze ? "btn btn-danger" : "btn btn-secondary"} disabled={Boolean(reason) || busy} onClick={review}>{verb}</button></ActionRow>
      </div>
    </Panel>
  );
}

function GuardianVotes({ account }: { account: RecoveryAccountState }) {
  const votes = useFreezeVotes(account);
  const { address, need } = useParts(account);
  const act = useV2Action(account);
  const reason = need("guardian");
  const ballots = [
    { freeze: true, shown: account.freeze !== "guardians", title: "Freeze", by: votes.data?.freeze },
    { freeze: false, shown: account.freeze !== "none", title: "Unfreeze", by: votes.data?.unfreeze },
  ].filter(({ shown }) => shown);
  return (
    <Panel title="With guardians">
      <div className="stack">
        <ErrorState query={votes} what="The votes" />
        {ballots.map(({ freeze, title, by }) => {
          const voted = Boolean(address && by?.some((who) => isAddressEqual(who, address)));
          const verb = freeze ? "Vote to freeze" : "Vote to unfreeze";
          return (
            <section key={title} aria-label={title} className="grid gap-3">
              <h3 className="font-medium">{title}: {by ? `${by.length} of ${account.threshold} votes` : votes.isError ? "votes unknown" : "reading votes"}</h3>
              {by && <><Tally count={by.length} needed={Number(account.threshold)} /><People list={account.guardians} done={by} you={address} doneText="Voted" openText="Not yet" /></>}
              <ActionRow reason={reason ?? (voted ? "You voted already." : null)}>
                <button
                  type="button" className={freeze ? "btn btn-danger" : "btn btn-secondary"} disabled={Boolean(reason) || !by || voted}
                  onClick={() => act({
                    title: verb, confirm: verb, request: recoveryOperations.voteFreeze(account.address, freeze).toTransaction,
                    note: freeze ? "At the threshold the account freezes, and the owner key cannot lift it." : "At the threshold the account can send again.",
                  })}
                >{verb}</button>
              </ActionRow>
            </section>
          );
        })}
        <p className="text-sm text-muted">Votes count together for seven days. Approving a recovery is also a vote to freeze.</p>
      </div>
    </Panel>
  );
}

function FreezeHistory({ account }: { account: RecoveryAccountState }) {
  const history = useRecoveryHistory(account.address);
  const events = (history.data?.events ?? []).filter(({ name }) => name === "FreezeChanged" || name === "FreezeVoted").reverse();
  return (
    <Panel title="Freeze history" aside={<Freshness query={history} />} flush>
      {(history.isError || history.data?.problem) && (
        <div className="surface-body stack stack-tight">
          <ErrorState query={history} what="The history" />
          {history.data?.problem && <Notice tone="warn" title="Some events may be missing">{history.data.problem}</Notice>}
        </div>
      )}
      {!history.data ? !history.isError && <div className="surface-body"><LoadingSkeleton /></div> : (
        <DataTable
          label="Freeze history" rows={events} rowKey={({ transactionHash, logIndex }) => `${transactionHash}${logIndex}`} empty="This account was never frozen, and no guardian has voted."
          columns={[
            { header: "Event", cell: (event) => eventTextV2(event) },
            { header: "Time", cell: (event) => <BlockTime event={event} /> },
            { header: "Transaction", cell: ({ transactionHash }) => <ExplorerLink kind="tx" value={transactionHash} /> },
          ]}
        />
      )}
    </Panel>
  );
}

function BlockTime({ event }: { event: RecoveryAccountEvent }) {
  const { data, isError } = useRead({
    queryKey: ["block-time", event.blockNumber.toString()], queryFn: () => reader.getBlock({ blockNumber: event.blockNumber }).then(({ timestamp }) => timestamp), staleTime: Infinity,
  });
  return <>{data ? formatTime(data) : isError ? "Unknown" : "Reading"}</>;
}
