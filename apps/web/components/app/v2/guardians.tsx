"use client";

import { useState } from "react";
import { bytesToHex, isAddressEqual, type Address, type Hex } from "viem";
import { formatTime, recoveryOperations, shorten, type PolicyChangeRequest, type RecoveryAccountState } from "qguard-sdk";
import { labelled, signRequest } from "../action";
import { reader } from "../state";
import {
  AccountAddress, AddressField, addressOf, CopyButton, ErrorState, ExplorerLink, Field, Freshness, LoadingSkeleton, Notice, PageHeader, Panel, Rows, SelectField,
  Spinner, StatusBadge, unrestored, type Tone,
} from "../ui";
import { ActionRow, delayText, ExperimentalNotice, FinalityOfState, OpenV2Account, People, Tally, usePrepare, useParts, useV2Action, WithRecoveryAccount } from "./bits";
import { changeFromText, changeToText, checkedChange, type SignedChange } from "./change";
import { GuardianFields, useParties } from "./create";
import { freshContext, recovery, usePolicyChanges } from "./state";

const random = () => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
const noContract = async (key: Address) => {
  const code = await reader.getCode({ address: key });
  if (code && code !== "0x" && !code.startsWith("0xef0100")) throw new Error("This address holds a contract. Use a wallet address that can sign.");
};

export function KeysAndGuardians() {
  return (
    <>
      <PageHeader title="Keys and guardians">Every change needs two of the three parties, so one stolen key cannot make it.</PageHeader>
      <div className="stack">
        <ExperimentalNotice />
        <WithRecoveryAccount>
          {(account) => (
            <div key={`${account.address}${account.guardianSetVersion}${account.keyEpoch}`} className="grid-main">
              <div className="stack">
                <ChangePolicy account={account} />
                <CollectedChanges account={account} />
              </div>
              <div className="stack">
                <Current account={account} />
                <ReplaceOwner account={account} />
                {account.lossRecoveryDelay > 0n && <SignOfLife account={account} />}
                <OpenV2Account title="Open another account" />
              </div>
            </div>
          )}
        </WithRecoveryAccount>
      </div>
    </>
  );
}

const Current = ({ account }: { account: RecoveryAccountState }) => (
  <Panel title="In force now">
    <Rows rows={[
      ["Owner key", account.signer ? <AccountAddress key="o" value={account.signer} /> : "Unknown validator"],
      ["Veto key", <AccountAddress key="v" value={account.vetoKey} />],
      ["Guardians", <span key="g" className="grid gap-1">{account.guardians.map((who) => <AccountAddress key={who} value={who} />)}</span>],
      ["Approvals needed", `${account.threshold} of ${account.guardians.length}`],
      ["Set version", account.guardianSetVersion.toString()],
      ["Finality", <FinalityOfState key="f" account={account} />],
    ]} />
  </Panel>
);

// ----------------------------------------------------- guardians and veto key

function ChangePolicy({ account }: { account: RecoveryAccountState }) {
  const { needOwner } = useParts(account);
  const { problem, busy, prepare } = usePrepare();
  const [vetoText, setVeto] = useState<string>(account.vetoKey);
  const [days, setDays] = useState("1");
  // Lives only in this page. Nothing that is signed and not yet sent is stored.
  const [signed, setSigned] = useState<SignedChange | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const veto = addressOf(vetoText);
  const form = useParties(account.guardians, Number(account.threshold), [{ address: account.signer, name: "owner key" }, { address: veto, name: "veto key" }]);
  const same = Boolean(veto && isAddressEqual(veto, account.vetoKey));
  const unchanged = same && form.threshold === Number(account.threshold) && form.valid !== null
    && [...form.valid].map((who) => who.toLowerCase()).sort().join() === account.guardians.map((who) => who.toLowerCase()).sort().join();
  const vetoError = veto && account.signer && isAddressEqual(veto, account.signer) ? "Owner and veto key must be different." : null;

  const sign = () => prepare(async () => {
    if (!form.valid || !veto || !account.signer || !recovery) return;
    try {
      if (!same) await noContract(veto);
      const { state } = await freshContext(account);
      const context = await recoveryOperations.signingContext(reader, recovery, state, BigInt(days) * 86_400n);
      const change = { guardians: form.valid, threshold: BigInt(form.threshold), vetoKey: veto };
      const { signatures } = recoveryOperations.changePolicy(context, state, account.signer, change, random());
      const done: Hex[] = [];
      // The new veto key goes first: if it cannot sign, the owner never signs a change that would lock everybody out.
      for (const [i, wanted] of [...signatures.entries()].reverse()) {
        setStep(`Sign with ${shorten(wanted.by)}`);
        done[i] = await signRequest(wanted, recovery);
      }
      setSigned({ change, deadline: context.deadline, ownerSignature: done[0] });
    } finally {
      setStep(null);
    }
  });

  if (signed) return <Panel title="Second party"><SecondParty account={account} signed={signed} onBack={() => setSigned(null)} /></Panel>;
  return (
    <>
      <Panel title="Change guardians or veto key">
        <div className="form">
          <Notice>The owner key signs first and moves nothing. Then either the veto key sends the change, which applies it at once, or {account.threshold.toString()} guardians each send it. There is no waiting time after that.</Notice>
          <GuardianFields form={form} />
          <AddressField label="Veto key" value={vetoText} onChange={setVeto} error={vetoError} hint="A new veto key signs a check first, so it has to be in this browser's wallet." />
          <SelectField label="The second party has" value={days} onChange={setDays} options={[["1", "1 day"], ["3", "3 days"], ["7", "7 days"]]} hint="After that the owner has to sign again." />
          {problem && <Notice tone="bad">{problem}</Notice>}
          <ActionRow reason={needOwner ?? (unchanged ? "Nothing is different yet." : null)}>
            <button type="button" className="btn btn-primary" {...unrestored} disabled={Boolean(needOwner) || busy || !form.valid || !veto || Boolean(vetoError) || unchanged} onClick={sign}>
              {busy ? <><Spinner />{step ?? "Preparing"}</> : "Sign as owner"}
            </button>
          </ActionRow>
        </div>
      </Panel>
      <Handed account={account} onOpen={setSigned} />
    </>
  );
}

const changeRows = (account: RecoveryAccountState, { change, deadline }: Pick<SignedChange, "change" | "deadline">): [string, React.ReactNode][] => {
  const has = (list: readonly Address[], who: Address) => list.some((other) => isAddressEqual(other, who));
  const lines = (list: readonly Address[]) => <span className="grid gap-1 font-mono text-[0.8125rem] break-all">{list.map((who) => <span key={who}>{who}</span>)}</span>;
  const added = change.guardians.filter((who) => !has(account.guardians, who));
  const removed = account.guardians.filter((who) => !has(change.guardians, who));
  return [
    ["Added guardians", added.length ? lines(added) : "None"],
    ["Removed guardians", removed.length ? lines(removed) : "None"],
    ["Approvals needed", `${change.threshold} of ${change.guardians.length}${change.threshold === account.threshold && change.guardians.length === account.guardians.length ? ", as now" : `, was ${account.threshold} of ${account.guardians.length}`}`],
    ["Veto key", isAddressEqual(change.vetoKey, account.vetoKey) ? "Stays the same" : lines([change.vetoKey])],
    ["Valid until", formatTime(deadline)],
  ];
};

/** What the second party sees, on this device or on their own. */
function SecondParty({ account, signed, onBack }: { account: RecoveryAccountState; signed: SignedChange; onBack: () => void }) {
  const { part, blocked, need } = useParts(account);
  const act = useV2Action(account);
  const { problem, busy, prepare } = usePrepare();
  const text = changeToText(account.address, signed);
  const send = () => prepare(async () => {
    const { state } = await freshContext(account);
    await checkedChange(state, signed);
    const { change, deadline, ownerSignature } = signed;
    act({
      title: part === "veto" ? "Change guardians or veto key" : "Agree to the change", confirm: part === "veto" ? "Apply change" : "Agree to change",
      label: "Change guardians or veto key", rows: changeRows(state, signed),
      note: `${part === "veto" ? "This applies at once." : `It applies when ${state.threshold} guardians agreed.`} Open recoveries stop applying. Confirm the new addresses with the owner first, in person or by phone.`,
      request: recoveryOperations.approvePolicyChange(account.address, change, deadline, ownerSignature).toTransaction, onSent: onBack,
    });
  });
  return (
    <div className="stack">
      <Rows rows={[["Signed by the owner key", <StatusBadge key="s" tone="good">Checked</StatusBadge>], ...changeRows(account, signed)]} />
      {problem && <Notice tone="bad">{problem}</Notice>}
      <ActionRow reason={part === "veto" || part === "guardian" ? blocked : need("veto", "guardian")}>
        <button type="button" className="btn btn-primary" disabled={busy || Boolean(need("veto", "guardian"))} onClick={send}>
          {part === "guardian" ? "Review as guardian" : "Review as veto key"}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onBack}>Back</button>
      </ActionRow>
      <Field label="For another device" hint="Send this to the holder of the veto key or to a guardian. It is not saved here, and without them it changes nothing.">
        {(props) => (
          <span className="flex items-start gap-2">
            <textarea {...props} readOnly rows={3} className="input h-auto py-2 font-mono text-[0.8125rem]" value={text} onFocus={(event) => event.target.select()} />
            <CopyButton value={text} label="signed change" />
          </span>
        )}
      </Field>
    </div>
  );
}

function Handed({ account, onOpen }: { account: RecoveryAccountState; onOpen: (signed: SignedChange) => void }) {
  const [text, setText] = useState("");
  const { problem, busy, prepare } = usePrepare();
  return (
    <Panel title="Agree to a change the owner signed">
      <form className="form" onSubmit={(event) => { event.preventDefault(); void prepare(async () => onOpen(await changeFromText(text, account))); }}>
        <Field label="Signed change" error={problem} hint="Paste the text from the owner. You see what it changes before you send anything.">
          {(props) => <textarea {...props} rows={3} className="input h-auto py-2 font-mono text-[0.8125rem]" spellCheck={false} autoComplete="off" value={text} onChange={(event) => setText(event.target.value)} />}
        </Field>
        <button className="btn btn-secondary justify-self-start" {...unrestored} disabled={busy || !text.trim()}>Check change</button>
      </form>
    </Panel>
  );
}

const changeBadge: Record<PolicyChangeRequest["status"], [Tone, string]> = {
  collecting: ["info", "Collecting approvals"], applied: ["good", "Applied"], expired: ["neutral", "Expired"], void: ["neutral", "No longer applies"], unknown: ["warn", "Content unknown"],
};
function CollectedChanges({ account }: { account: RecoveryAccountState }) {
  const { history, query } = usePolicyChanges(account);
  const { address, part, blocked } = useParts(account);
  const act = useV2Action(account);
  const { problem, prepare } = usePrepare();
  const failed = history.isError ? history : query;
  const agree = (change: SignedChange) => prepare(async () => {
    const { state } = await freshContext(account);
    await checkedChange(state, change);
    act({
      title: "Agree to the change", confirm: "Agree to change", label: "Change guardians or veto key", rows: changeRows(state, change),
      note: `It applies when ${state.threshold} guardians agreed. Confirm the new addresses with the owner first, in person or by phone.`,
      request: recoveryOperations.approvePolicyChange(account.address, change.change, change.deadline, change.ownerSignature).toTransaction,
    });
  });
  return (
    <Panel title="Changes guardians voted on" aside={<Freshness query={history} />}>
      <div className="stack">
        <ErrorState query={failed} what="The changes" />
        {history.data?.problem && <Notice tone="warn" title="Some changes may be missing">{history.data.problem}</Notice>}
        {problem && <Notice tone="bad">{problem}</Notice>}
        {!query.data ? !failed.isError && <LoadingSkeleton /> : query.data.length === 0 ? (
          <p className="text-muted">None. A change that the veto key sends applies at once and is in the account&apos;s history.</p>
        ) : (
          <ul className="list">
            {query.data.map((request) => {
              const { hash, status, change, deadline, ownerSignature, approvedBy, firstTx } = request;
              const voted = Boolean(address && approvedBy.some((who) => isAddressEqual(who, address)));
              const complete = change && deadline !== null && ownerSignature ? { change, deadline, ownerSignature } : null;
              return (
                <li key={hash} className="grid gap-4">
                  <p className="flex flex-wrap items-center gap-3">
                    <StatusBadge tone={changeBadge[status][0]}>{changeBadge[status][1]}</StatusBadge>
                    <ExplorerLink kind="tx" value={firstTx} />
                  </p>
                  {status === "collecting" && complete && (
                    <>
                      <Rows rows={changeRows(account, complete)} />
                      <Tally count={approvedBy.length} needed={Number(account.threshold)} />
                      <People list={account.guardians} done={approvedBy} you={address} doneText="Agreed" openText="Not yet" />
                      {part === "guardian" && !voted && (
                        <ActionRow reason={blocked}>
                          <button type="button" className="btn btn-primary" disabled={Boolean(blocked)} onClick={() => agree(complete)}>Review change</button>
                        </ActionRow>
                      )}
                    </>
                  )}
                  {status === "unknown" && <p className="text-sm text-muted">It was sent through another contract, so what it changes cannot be shown. Do not agree to it.</p>}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Panel>
  );
}

// ------------------------------------------------------------------ owner key

function ReplaceOwner({ account }: { account: RecoveryAccountState }) {
  const { address, needOwner } = useParts(account);
  const act = useV2Action(account);
  const { problem, busy, prepare } = usePrepare();
  const [text, setText] = useState("");
  const key = addressOf(text);
  const others = [account.vetoKey, ...account.guardians];
  const clash = !key ? null : account.signer && isAddressEqual(key, account.signer) ? "This is already the owner key."
    : others.some((who) => isAddressEqual(who, key)) ? "The owner key must not be the veto key or a guardian." : null;
  const reason = needOwner ?? (address ? null : "Connect a wallet.") ?? (account.freeze === "guardians" ? "Guardians froze this account, so only a recovery can replace the key." : null);
  const review = () => prepare(async () => {
    if (!key || !account.signer || !recovery) return;
    await noContract(key);
    const { context } = await freshContext(account);
    act({
      title: "Replace owner key", confirm: "Replace key",
      rows: [["Current key", <AccountAddress key="o" value={account.signer} full />], ["New key", <AccountAddress key="n" value={key} full />]],
      note: "Everything signed with the current key stops working, and open recoveries no longer apply. This is one ECDSA key for another.",
      ...labelled(recoveryOperations.rotateValidator(context, recovery, account.signer, key), "Approval by the current key", "Proof by the new key"),
      onSent: () => setText(""),
    });
  });
  return (
    <Panel title="Replace the owner key">
      <div className="form">
        <AddressField label="New owner key" value={text} onChange={setText} error={clash} hint="Both keys sign. Neither guardians nor the veto key are asked." />
        {problem && <Notice tone="bad">{problem}</Notice>}
        <ActionRow reason={reason}>
          <button type="button" className="btn btn-secondary" {...unrestored} disabled={Boolean(reason) || busy || !key || Boolean(clash)} onClick={review}>Review new key</button>
        </ActionRow>
      </div>
    </Panel>
  );
}

function SignOfLife({ account }: { account: RecoveryAccountState }) {
  const { part, blocked, needOwner } = useParts(account);
  const act = useV2Action(account);
  const { problem, busy, prepare } = usePrepare();
  const byVeto = part === "veto";
  const reason = byVeto ? blocked : needOwner;
  const review = () => prepare(async () => {
    const { context } = await freshContext(account);
    act({
      title: "Show a sign of life", confirm: "Show sign of life", note: `Guardians alone have to wait another ${delayText(account.lossRecoveryDelay)} from now. A recovery the veto key confirmed goes on.`,
      ...(byVeto ? { request: recoveryOperations.signOfLifeByVetoKey(account.address).toTransaction }
        : labelled(recoveryOperations.signOfLife(context, account.signer!), "Signature by the owner key")),
    });
  });
  return (
    <Panel title="Sign of life">
      <div className="form">
        <Rows rows={[
          ["Last one", account.lastSignOfLife ? formatTime(account.lastSignOfLife) : "None yet"],
          ["Guardians alone", `After ${delayText(account.lossRecoveryDelay)} without use`],
        ]} />
        <p className="text-sm text-muted">Everything the owner key signs counts, and refusing a recovery with the veto key. If you use neither, show one now and then.</p>
        {problem && <Notice tone="bad">{problem}</Notice>}
        <ActionRow reason={reason}><button type="button" className="btn btn-secondary" disabled={Boolean(reason) || busy} onClick={review}>Show a sign of life</button></ActionRow>
      </div>
    </Panel>
  );
}
