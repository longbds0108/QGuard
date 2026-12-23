"use client";

import Link from "next/link";
import { useState } from "react";
import { encodeFunctionData, erc20Abi, isAddressEqual, toHex, type Address, type Hex } from "viem";
import { accountAbi, factoryAbi } from "@/lib/qguard/abi";
import { isQGuardAccount, type AccountState } from "@/lib/qguard/account";
import { explain } from "@/lib/qguard/errors";
import { formatAmount, formatDuration, parseAmount, shorten } from "@/lib/qguard/format";
import * as typed from "@/lib/qguard/typed-data";
import { useAction } from "./action";
import { authOf, signingContext, WithAccount } from "./account-bits";
import { live, reader, rememberAccount, useAccounts, useScan, useWallet, useWriteBlock } from "./state";
import { AddressField, addressOf, AddressText, Field, Notice, PageHead, Rows, Section } from "./ui";
import { tokenAmount } from "./scanner";

export function AccountPage() {
  const { selected } = useAccounts();
  const [creating, setCreating] = useState(false);
  const showForm = Boolean(live) && (creating || !selected);
  return (
    <>
      <PageHead
        title="Account"
        action={live && selected && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setCreating(!creating)}>
            {creating ? "Back to account" : "Create another account"}
          </button>
        )}
      >
        A smart account keeps its address when its key changes.
      </PageHead>
      {showForm ? (
        <CreateAccount onCreated={() => setCreating(false)} />
      ) : (
        <WithAccount>{(account) => <AccountDetails key={account.address} account={account} />}</WithAccount>
      )}
      {live && <OpenAccount />}
    </>
  );
}

const delays = [
  [86_400n, "24 hours"], [259_200n, "3 days"], [604_800n, "7 days"], [600n, "10 minutes, for testnet demos only"],
] as const;

/** Address slots with the shared rules: valid, different, and not the key itself. */
export function useGuardianForm(initial: string[], forbidden: (Address | null)[]) {
  const [guardians, setGuardians] = useState(initial);
  const [threshold, setThreshold] = useState(2);
  const parsed = guardians.map(addressOf);
  const errors = parsed.map((address, i) => {
    if (!address) return null;
    if (parsed.some((other, j) => j < i && other && isAddressEqual(other, address))) return "This guardian is already in the list.";
    if (forbidden.some((other) => other && isAddressEqual(other, address))) return "The account's own key should not also be a guardian.";
    return null;
  });
  const valid = parsed.every((address) => address !== null) && errors.every((error) => error === null) ? (parsed as Address[]) : null;
  return { guardians, setGuardians, threshold: Math.min(threshold, guardians.length), setThreshold, errors, valid };
}

export function GuardianConfig({ form }: { form: ReturnType<typeof useGuardianForm> }) {
  const { guardians, setGuardians, threshold, setThreshold, errors } = form;
  return (
    <fieldset className="grid gap-5">
      <legend className="mb-1 font-medium">Guardians</legend>
      <p className="-mt-4 text-sm text-muted">
        Guardians can freeze the account and replace a lost key after the delay. They cannot spend. Choose people or devices that would not be lost together.
      </p>
      {guardians.map((value, i) => (
        <div key={i} className="grid gap-1">
          <AddressField
            label={`Guardian ${i + 1}`} value={value} error={errors[i]}
            onChange={(next) => setGuardians(guardians.map((old, j) => (j === i ? next : old)))}
          />
          {guardians.length > 3 && (
            <button type="button" className="mini-link justify-self-start" onClick={() => setGuardians(guardians.filter((_, j) => j !== i))}>
              Remove guardian {i + 1}
            </button>
          )}
        </div>
      ))}
      {guardians.length < 7 && (
        <button type="button" className="btn btn-secondary btn-sm justify-self-start" onClick={() => setGuardians([...guardians, ""])}>Add guardian</button>
      )}
      <Field label="Approvals needed" hint="How many guardians must agree before anything happens.">
        {(props) => (
          <select {...props} className="input" value={threshold} onChange={(event) => setThreshold(Number(event.target.value))}>
            {guardians.slice(1).map((_, i) => <option key={i} value={i + 2}>{i + 2} of {guardians.length}</option>)}
          </select>
        )}
      </Field>
    </fieldset>
  );
}

function CreateAccount({ onCreated }: { onCreated: () => void }) {
  const open = useAction();
  const blocked = useWriteBlock();
  const { address } = useWallet();
  const [key, setKey] = useState("");
  const [delay, setDelay] = useState<bigint>(delays[0][0]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signer = addressOf(key);
  const form = useGuardianForm(["", "", ""], [signer]);
  const reused = signer && address && isAddressEqual(signer, address);

  async function review() {
    if (!live || !signer || !form.valid || !address) return;
    setBusy(true);
    setProblem(null);
    try {
      const code = await reader.getCode({ address: signer });
      if (code && code !== "0x") throw new Error("The key address holds a contract. Use a regular wallet address that can sign.");
      const config = {
        validator: live.contracts.ecdsaValidator.address, validatorConfig: typed.signerConfig(signer),
        guardians: form.valid, guardianThreshold: BigInt(form.threshold), recoveryDelay: delay,
      };
      const salt = toHex(crypto.getRandomValues(new Uint8Array(32)));
      const factory = { address: live.contracts.factory.address, abi: factoryAbi } as const;
      const account = await reader.readContract({ ...factory, functionName: "predictAddress", args: [config, salt] });
      open({
        title: "Create QGuard account",
        rows: [
          ["Account address", <span key="a" className="font-mono text-[0.8125rem] break-all">{account}</span>],
          ["Key", <AddressText key="k" value={signer} full />],
          ["Guardians", <span key="g" className="grid gap-1 font-mono text-[0.8125rem] break-all">{form.valid.map((g) => <span key={g}>{g}</span>)}</span>],
          ["Approvals needed", `${form.threshold} of ${form.valid.length}`],
          ["Recovery delay", formatDuration(Number(delay))],
        ],
        note: "First the new key signs a check that proves you hold it. The check moves nothing. Do not send anything to the address before the transaction lands.",
        sender: address, account, label: "Create account", confirm: "Create account",
        signatures: [{
          by: signer, label: "Key check",
          data: typed.keyChallenge(live.chainId, live.instanceId, signer, toHex(crypto.getRandomValues(new Uint8Array(32)))),
        }],
        request: () => ({ to: factory.address, data: encodeFunctionData({ abi: factoryAbi, functionName: "createAccount", args: [config, salt] }) }),
        onSent: () => {
          rememberAccount(account);
          onCreated();
        },
      });
    } catch (error) {
      setProblem(explain(error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title="Create an account">
      <div className="form">
        <AddressField
          label="Key" value={key} onChange={setKey}
          hint="The address of a new key you hold, in this wallet or another one. It signs for the account."
        />
        {reused && (
          <Notice tone="warn" title="This is the wallet you are connected with">
            Reusing its key leaves the new account exposed to the same key. Create a new address in your wallet instead.
          </Notice>
        )}
        <GuardianConfig form={form} />
        <Field label="Recovery delay" hint="Time you have to cancel a recovery you did not ask for. It cannot be changed later.">
          {(props) => (
            <select {...props} className="input" value={delay.toString()} onChange={(event) => setDelay(BigInt(event.target.value))}>
              {delays.map(([seconds, label]) => <option key={label} value={seconds.toString()}>{label}</option>)}
            </select>
          )}
        </Field>
        {problem && <Notice tone="bad">{problem}</Notice>}
        <div className="flex flex-wrap items-center gap-4">
          <button type="button" className="btn btn-primary btn-sm" disabled={Boolean(blocked) || busy || !signer || !form.valid} onClick={review}>
            {busy ? "Preparing" : "Review account"}
          </button>
          {blocked && <p className="text-muted">{blocked}</p>}
        </div>
      </div>
    </Section>
  );
}

function OpenAccount() {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const address = addressOf(text);
  return (
    <Section title="Open an existing account">
      <form
        className="field-row"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!live || !address) return;
          try {
            if (await isQGuardAccount(reader, live, address)) {
              rememberAccount(address);
              setText("");
              setProblem(null);
            } else setProblem("There is no QGuard account at this address.");
          } catch (error) {
            setProblem(explain(error).message);
          }
        }}
      >
        <div className="min-w-0 flex-1">
          <AddressField label="Account address" value={text} error={problem} onChange={(value) => { setText(value); setProblem(null); }} hint="For accounts you own or guard." />
        </div>
        <button className="btn btn-secondary btn-sm" disabled={!address}>Open account</button>
      </form>
    </Section>
  );
}

function AccountDetails({ account }: { account: AccountState }) {
  return (
    <>
      <Section title="Configuration" aside={<Link href="/app/security" className="text-link">Replace key</Link>}>
        <Rows rows={[
          ["Key", account.signer ? <AddressText key="k" value={account.signer} /> : "Unknown"],
          ["Validator", <AddressText key="v" value={account.validator} />],
          ["Guardians", <span key="g" className="grid gap-1">{account.guardians.map((g) => <AddressText key={g} value={g} />)}</span>],
          ["Approvals needed", `${account.threshold} of ${account.guardians.length}`],
          ["Recovery delay", formatDuration(Number(account.recoveryDelay))],
          ["Next signature number", account.nonce.toString()],
        ]} />
      </Section>
      <SendFromAccount account={account} />
    </>
  );
}

function SendFromAccount({ account }: { account: AccountState }) {
  const open = useAction();
  const blocked = useWriteBlock();
  const { address } = useWallet();
  const scan = useScan(account.address).data;
  const [choice, setChoice] = useState("native");
  const [to, setTo] = useState("");
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const token = scan?.tokens.find((t) => t.address === choice);
  const asset = token
    ? { symbol: token.symbol, decimals: token.decimals, balance: token.balance }
    : { symbol: "QMS", decimals: 18, balance: scan?.native ?? null };
  const recipient = addressOf(to);
  const amount = asset.decimals === null ? null : parseAmount(text, asset.decimals);
  const tooMuch = amount !== null && asset.balance !== null && amount > asset.balance;
  const reason = blocked ?? (account.freeze !== "none" ? "The account is frozen." : !account.signer ? "This account's validator is not supported here." : null);

  async function review() {
    if (!recipient || !amount || !address || !account.signer || asset.decimals === null) return;
    setProblem(null);
    try {
      const c = await signingContext(account);
      const call: { target: Address; value: bigint; data: Hex } = token
        ? { target: token.address, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [recipient, amount] }) }
        : { target: recipient, value: amount, data: "0x" };
      open({
        title: `Send ${asset.symbol} from the account`,
        rows: [
          ["From", <AddressText key="f" value={account.address} full />],
          ["To", <AddressText key="t" value={recipient} full />],
          ["Amount", `${formatAmount(amount, asset.decimals, asset.decimals)} ${asset.symbol}`],
        ],
        sender: address, account: account.address, label: `Send ${asset.symbol} from account`, confirm: `Send ${asset.symbol}`,
        signatures: [{ by: account.signer, label: "Approval", data: typed.signedCall(c, call) }],
        request: ([signature]) => ({
          to: account.address,
          data: encodeFunctionData({ abi: accountAbi, functionName: "executeSigned", args: [{ ...call, ...authOf(c) }, signature] }),
        }),
        onSent: () => setText(""),
      });
    } catch (error) {
      setProblem(explain(error).message);
    }
  }

  return (
    <Section title="Send from this account">
      <div className="form">
        <div className="form-row">
          <Field label="Asset" hint={scan ? `Balance ${token ? tokenAmount(token) : scan.native === null ? "unknown" : formatAmount(scan.native, 18)}` : "Reading balances"}>
            {(props) => (
              <select {...props} className="input" value={choice} onChange={(event) => setChoice(event.target.value)}>
                <option value="native">QMS</option>
                {scan?.tokens.filter((t) => t.balance && t.decimals !== null).map((t) => (
                  <option key={t.address} value={t.address}>{t.symbol} {shorten(t.address)}</option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Amount" error={text && !amount ? `Enter a positive amount with at most ${asset.decimals} decimals.` : tooMuch ? "This is more than the balance." : null}>
            {(props) => <input {...props} className="input" inputMode="decimal" autoComplete="off" value={text} onChange={(event) => setText(event.target.value)} />}
          </Field>
        </div>
        <AddressField label="Recipient" value={to} onChange={setTo} />
        {problem && <Notice tone="bad">{problem}</Notice>}
        <div className="flex flex-wrap items-center gap-4">
          <button type="button" className="btn btn-primary btn-sm" disabled={Boolean(reason) || !recipient || !amount || tooMuch} onClick={review}>Review transfer</button>
          {reason && <p className="text-muted">{reason}</p>}
        </div>
      </div>
    </Section>
  );
}
