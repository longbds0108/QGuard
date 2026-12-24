"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { bytesToHex, isAddressEqual, type Address } from "viem";
import {
  destinationProblems, policyProblems, RECOVERY_DEFAULTS, recoveryOperations, setupProblems, type RecoveryAccountSetup, type RecoveryAccountState,
} from "qguard-sdk";
import { labelled, useAction } from "../action";
import { reader, useWallet } from "../state";
import { AccountAddress, AddressField, addressOf, ErrorState, Notice, PageHeader, Panel, Rows, SelectField, Spinner, unrestored } from "../ui";
import { ActionRow, delayText, ExperimentalNotice, FinalityOfState, NotDeployed, usePrepare } from "./bits";
import { recovery, rememberSetup, rememberV2, useChosenSetup, useRecoveryAccount, useStateFinality, useV2Block } from "./state";

const random = () => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));

export function CreateV2() {
  const [created, setCreated] = useState<Address | null>(null);
  return (
    <>
      <PageHeader title="Create a version 2 account">
        Three separate parties: you, a veto key and guardians. Replacing one always takes the other two.
      </PageHeader>
      <div className="stack">
        <ExperimentalNotice />
        {created ? <Verification key={created} account={created} onAnother={() => setCreated(null)} /> : (
          <div className="grid-main">
            {recovery ? <Setup onCreated={setCreated} /> : <NotDeployed>You will choose the owner wallet, the veto wallet and the guardians here.</NotDeployed>}
            <div className="aside-sticky"><Panel title="Who does what">
              <ul className="list">
                <li><p className="font-medium">Owner key</p><p className="text-sm text-muted">Signs everything the account sends.</p></li>
                <li><p className="font-medium">Veto key</p><p className="text-sm text-muted">Confirms or refuses a recovery, and confirms new guardians. It cannot spend. Keep it on another device, with a seed phrase of its own.</p></li>
                <li><p className="font-medium">Guardians</p><p className="text-sm text-muted">Freeze the account, and start a recovery. They cannot spend.</p></li>
                <li><p className="font-medium">If you lose two of the three</p><p className="text-sm text-muted">The account is locked for good, unless you allow guardians to recover alone.</p></li>
              </ul>
            </Panel></div>
          </div>
        )}
      </div>
    </>
  );
}

const delays = [
  [600n, "10 minutes, for the testnet"], [86_400n, "24 hours"], [RECOVERY_DEFAULTS.mainnetRecoveryDelay, "48 hours"], [604_800n, "7 days"],
] as const;
const DAY = 86_400n;

/** Thresholds the contract accepts: more than half, less than all. */
export const thresholds = (count: number) =>
  Array.from({ length: count }, (_, i) => i + 1).filter((value) => value * 2 > count && value < count);

/** Guardian slots with the shared rules. `taken` are the other parties. */
export function useParties(initial: readonly string[], startThreshold: number, taken: { address: Address | null; name: string }[]) {
  const [guardians, setGuardians] = useState([...initial]);
  const [wanted, setThreshold] = useState(startThreshold);
  const parsed = guardians.map(addressOf);
  const errors = parsed.map((address, i) => {
    if (!address) return null;
    if (parsed.some((other, j) => j < i && other && isAddressEqual(other, address))) return "This guardian is already in the list.";
    const clash = taken.find((other) => other.address && isAddressEqual(other.address, address));
    return clash ? `This is the ${clash.name}. Every party needs an address of its own.` : null;
  });
  const options = thresholds(guardians.length);
  return {
    guardians, setGuardians, errors, options, setThreshold, threshold: options.includes(wanted) ? wanted : options[0],
    valid: parsed.every((address) => address !== null) && errors.every((error) => !error) ? (parsed as Address[]) : null,
  };
}
export function GuardianFields({ form }: { form: ReturnType<typeof useParties> }) {
  const { guardians, setGuardians, errors, options, threshold, setThreshold } = form;
  return (
    <fieldset className="form">
      <legend className="legend mb-1">Guardians</legend>
      <p className="text-sm text-muted">3 to 7 people or devices that would not be lost together.</p>
      {guardians.map((value, i) => (
        <div key={i} className="grid gap-1">
          <AddressField label={`Guardian ${i + 1}`} value={value} error={errors[i]} onChange={(next) => setGuardians(guardians.map((old, j) => (j === i ? next : old)))} />
          {guardians.length > 3 && (
            <button type="button" className="mini-link justify-self-start" onClick={() => setGuardians(guardians.filter((_, j) => j !== i))}>Remove guardian {i + 1}</button>
          )}
        </div>
      ))}
      {guardians.length < 7 && (
        <button type="button" className="btn btn-secondary justify-self-start" onClick={() => setGuardians([...guardians, ""])}><Plus aria-hidden />Add guardian</button>
      )}
      <SelectField
        label="Approvals needed" hint="More than half and less than all, so two groups can never act against each other and one lost guardian blocks nothing."
        value={`${threshold}`} onChange={(value) => setThreshold(Number(value))} options={options.map((value) => [`${value}`, `${value} of ${guardians.length}`])}
      />
    </fieldset>
  );
}

function Setup({ onCreated }: { onCreated: (account: Address) => void }) {
  const open = useAction();
  const blocked = useV2Block();
  const { address } = useWallet();
  const { problem, busy, prepare } = usePrepare();
  const [ownerText, setOwner] = useState("");
  const [vetoText, setVeto] = useState("");
  const [delay, setDelay] = useState<bigint>(RECOVERY_DEFAULTS.recoveryDelay);
  const [alone, setAlone] = useState(false);
  const [aloneAfter, setAloneAfter] = useState<bigint>(RECOVERY_DEFAULTS.lossRecoveryDelayWhenOn);
  const [separate, setSeparate] = useState(false);
  const [owner, veto] = [addressOf(ownerText), addressOf(vetoText)];
  const form = useParties(["", "", ""], 2, [{ address: owner, name: "owner key" }, { address: veto, name: "veto key" }]);
  const sameKeys = Boolean(owner && veto && isAddressEqual(owner, veto));
  const setup: RecoveryAccountSetup | null = owner && veto && form.valid
    ? { signer: owner, vetoKey: veto, guardians: form.valid, threshold: BigInt(form.threshold), recoveryDelay: delay, lossRecoveryDelay: alone ? aloneAfter : 0n } : null;
  const invalid = setup ? setupProblems(setup) : [];

  const review = () => prepare(async () => {
    if (!setup || !recovery || !address) return;
    for (const [name, key] of [["owner", setup.signer], ["veto", setup.vetoKey]] as const) {
      const code = await reader.getCode({ address: key });
      if (code && code !== "0x" && !code.startsWith("0xef0100")) throw new Error(`The ${name} address holds a contract. Use a wallet address that can sign.`);
    }
    const salt = random();
    const account = await recoveryOperations.predictAddress(reader, recovery, setup, salt);
    open({
      title: "Create version 2 account", label: "Create version 2 account", confirm: "Create account", sender: address, account, on: recovery,
      rows: [
        ["Account address", <span key="a" className="font-mono text-[0.8125rem] break-all">{account}</span>],
        ...setupRows(setup),
      ],
      note: "Owner key and veto key each sign a check first, which proves that you hold both. The checks move nothing and are not stored. Do not send anything to the address before the account is verified.",
      ...labelled(recoveryOperations.createAccount(recovery, account, setup, salt, random()), "Key check by the owner key", "Key check by the veto key"),
      onSent: () => {
        rememberSetup(account, setup);
        rememberV2(account);
        onCreated(account);
      },
    });
  });

  return (
    <Panel title="Account setup">
      <div className="form">
        <AddressField label="Owner wallet" value={ownerText} onChange={setOwner} hint="The address that signs for the account. Better a new one than the wallet you are moving away from." />
        <AddressField
          label="Veto wallet" value={vetoText} onChange={setVeto} error={sameKeys ? "Owner and veto key must be different." : null}
          hint="An independent second key, for example on a hardware wallet. It has to be reachable from this browser once, to prove that you hold it."
        />
        <Notice tone="warn" title="Two addresses are not always two keys">
          Accounts of one wallet usually share a device and a seed phrase. A thief who gets one then has both, and the veto key protects nothing. QGuard cannot see this.
        </Notice>
        <label className="flex items-start gap-3">
          <input type="checkbox" className="checkbox mt-0.5" checked={separate} onChange={(event) => setSeparate(event.target.checked)} />
          <span>The veto key is on another device and has a seed phrase of its own.</span>
        </label>
        <GuardianFields form={form} />
        <SelectField
          label="Recovery delay" hint="How long a recovery waits after guardians and veto key agreed. It cannot be changed later. For real value, 48 hours is the suggestion."
          value={delay.toString()} onChange={(value) => setDelay(BigInt(value))} options={delays.map(([seconds, label]) => [seconds.toString(), label])}
        />
        <fieldset className="grid gap-3">
          <legend className="legend mb-1">If owner key and veto key are both lost</legend>
          <label className="flex items-start gap-3">
            <input type="checkbox" className="checkbox mt-0.5" checked={alone} onChange={(event) => setAlone(event.target.checked)} />
            <span>
              Let guardians recover alone
              <span className="block text-sm text-muted">Off: two lost keys lock the account for good. On: guardians who work together can take the account if neither key is used for the whole time below. This cannot be changed later.</span>
            </span>
          </label>
          {alone && (
            <SelectField
              label="Only after this long without use" value={aloneAfter.toString()} onChange={(value) => setAloneAfter(BigInt(value))}
              options={[30n, 60n, 90n, 180n].map((days) => [(days * DAY).toString(), `${days} days`])}
              hint="It counts from the guardians' agreement. Every transaction of the owner key starts it again."
            />
          )}
        </fieldset>
        {invalid.length > 0 && !sameKeys && <Notice tone="bad">{invalid.join(" ")}</Notice>}
        {problem && <Notice tone="bad">{problem}</Notice>}
        <ActionRow reason={blocked ?? (setup && !separate ? "Confirm that the veto key is separate." : null)}>
          <button type="button" className="btn btn-primary" {...unrestored} disabled={Boolean(blocked) || busy || !setup || invalid.length > 0 || !separate} onClick={review}>
            {busy ? <><Spinner />Preparing</> : "Review account"}
          </button>
        </ActionRow>
      </div>
    </Panel>
  );
}

export const setupRows = (setup: RecoveryAccountSetup): [string, React.ReactNode][] => [
  ["Owner key", <AccountAddress key="o" value={setup.signer} full />],
  ["Veto key", <AccountAddress key="v" value={setup.vetoKey} full />],
  ["Guardians", <span key="g" className="grid gap-1 font-mono text-[0.8125rem] break-all">{setup.guardians.map((who) => <span key={who}>{who}</span>)}</span>],
  ["Approvals needed", `${setup.threshold} of ${setup.guardians.length}`],
  ["Recovery delay", delayText(setup.recoveryDelay)],
  ["Guardians alone", setup.lossRecoveryDelay === 0n ? "Never" : `After ${delayText(setup.lossRecoveryDelay)} without use`],
];

/** Reads the new account back. It is ready only when everything is as chosen, and final. */
function Verification({ account, onAnother }: { account: Address; onAnother: () => void }) {
  const query = useRecoveryAccount(account);
  const chosen = useChosenSetup(account);
  const state = query.data;
  return (
    <Panel title="Check the new account">
      <div className="stack">
        <Rows rows={[["Account address", <AccountAddress key="a" value={account} full />], ...(chosen ? setupRows(chosen) : [])]} />
        <ErrorState query={query} what="The new account" />
        {!state ? (
          <Notice title="Waiting for the account to appear on chain">Nothing is confirmed yet. Do not send anything to it.</Notice>
        ) : <Checked state={state} chosen={chosen} />}
        <ActionRow>
          <Link href="/app/v2" className="btn btn-secondary">Open account security</Link>
          <button type="button" className="btn btn-secondary" onClick={onAnother}>Create another</button>
        </ActionRow>
      </div>
    </Panel>
  );
}

function Checked({ state, chosen }: { state: RecoveryAccountState; chosen: RecoveryAccountSetup | null }) {
  const finality = useStateFinality(state);
  const problems = chosen ? destinationProblems(state, chosen) : [...policyProblems({ ...state, signer: state.signer }), "What was chosen is not saved in this browser, so nothing could be compared."];
  if (problems.length > 0) return <Notice tone="bad" title="Do not use this account">{problems.join(" ")}</Notice>;
  return finality.data?.final ? (
    <Notice tone="good" title="Verified: the account on chain is exactly what you chose">Owner key, veto key, guardians, threshold and delays were read from the final state.</Notice>
  ) : (
    <Notice title="The configuration matches, but its block is not final yet">
      <span className="inline-flex flex-wrap items-center gap-2"><FinalityOfState account={state} />This usually takes about a minute.</span>
    </Notice>
  );
}
