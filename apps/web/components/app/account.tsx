"use client";

import { ExternalLink, KeyRound, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { encodeFunctionData, erc20Abi, isAddressEqual, toHex, type Address, type Hex } from "viem";
import { accountAbi, factoryAbi } from "@/lib/qguard/abi";
import { isQGuardAccount, type AccountState } from "@/lib/qguard/account";
import { explorerLink } from "@/lib/qguard/chain";
import { explain } from "@/lib/qguard/errors";
import { formatAmount, formatDuration, parseAmount, shorten } from "@/lib/qguard/format";
import * as typed from "@/lib/qguard/typed-data";
import { useAction } from "./action";
import { authOf, signingContext, validatorName, WithAccount } from "./account-bits";
import { live, reader, rememberAccount, useAccounts, useScan, useWallet, useWriteBlock } from "./state";
import { AccountAddress, AddressField, addressOf, Field, Notice, PageHeader, Panel, Rows, SelectField, Spinner, StatusBadge } from "./ui";
import { tokenAmount } from "./scanner";

export function AccountPage() {
  const { selected } = useAccounts();
  const [creating, setCreating] = useState(false);
  const showForm = Boolean(live) && (creating || !selected);
  return (
    <>
      <PageHeader
        title="Smart Account"
        action={live && selected && (creating ? (
          <button type="button" className="btn btn-secondary" onClick={() => setCreating(false)}>Back to account</button>
        ) : (
          <>
            <Link href="/app/security" className="btn btn-secondary"><KeyRound aria-hidden />Manage authentication</Link>
            <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}><Plus aria-hidden />Create account</button>
          </>
        ))}
      >
        A smart account keeps its address when its key changes.
      </PageHeader>
      <div className="stack">
        {showForm ? (
          <div className="grid-main">
            <CreateAccount onCreated={() => setCreating(false)} />
            <div className="stack aside-sticky"><BeforeYouStart /><OpenAccount /></div>
          </div>
        ) : (
          <WithAccount>{(account) => <AccountDetails key={account.address} account={account} />}</WithAccount>
        )}
      </div>
    </>
  );
}

const BeforeYouStart = () => (
  <Panel title="What you need">
    <ul className="list">
      <li><p className="font-medium">A new key</p><p className="text-sm text-muted">An address you control that is not the wallet you are moving away from.</p></li>
      <li><p className="font-medium">At least three guardians</p><p className="text-sm text-muted">Addresses that can replace a lost key together. They cannot spend.</p></li>
      <li><p className="font-medium">A little test QMS</p><p className="text-sm text-muted">The connected wallet pays the network fee.</p></li>
    </ul>
  </Panel>
);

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
    <fieldset className="form">
      <legend className="legend mb-1">Guardians</legend>
      <p className="text-sm text-muted">
        They can freeze the account and replace a lost key after the delay. Choose people or devices that would not be lost together.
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
        <button type="button" className="btn btn-secondary justify-self-start" onClick={() => setGuardians([...guardians, ""])}><Plus aria-hidden />Add guardian</button>
      )}
      <SelectField
        label="Approvals needed" hint="How many guardians must agree before anything happens."
        value={`${threshold}`} onChange={(value) => setThreshold(Number(value))}
        options={guardians.slice(1).map((_, i) => [`${i + 2}`, `${i + 2} of ${guardians.length}`])}
      />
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
        title: "Create smart account",
        rows: [
          ["Account address", <span key="a" className="font-mono text-[0.8125rem] break-all">{account}</span>],
          ["Key", <AccountAddress key="k" value={signer} full />],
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
    <Panel title="Account setup">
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
        <SelectField
          label="Recovery delay" hint="Time you have to cancel a recovery you did not ask for. It cannot be changed later."
          value={delay.toString()} onChange={(value) => setDelay(BigInt(value))}
          options={delays.map(([seconds, label]) => [seconds.toString(), label])}
        />
        {problem && <Notice tone="bad">{problem}</Notice>}
        <div className="flex flex-wrap items-center gap-4">
          <button type="button" className="btn btn-primary" disabled={Boolean(blocked) || busy || !signer || !form.valid} onClick={review}>
            {busy ? <><Spinner />Preparing</> : "Review account"}
          </button>
          {blocked && <p className="text-sm text-muted">{blocked}</p>}
        </div>
      </div>
    </Panel>
  );
}

function OpenAccount() {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const address = addressOf(text);
  return (
    <Panel title="Open an existing account">
      <form
        className="form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!live || !address) return;
          setBusy(true);
          try {
            if (await isQGuardAccount(reader, live, address)) {
              rememberAccount(address);
              setText("");
              setProblem(null);
            } else setProblem("There is no QGuard account at this address.");
          } catch (error) {
            setProblem(explain(error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <AddressField label="Account address" value={text} error={problem} onChange={(value) => { setText(value); setProblem(null); }} hint="For accounts you own or guard." />
        <button className="btn btn-secondary justify-self-start" disabled={!address || busy}>{busy ? <><Spinner />Checking</> : "Open account"}</button>
      </form>
    </Panel>
  );
}

function AccountDetails({ account }: { account: AccountState }) {
  const scan = useScan(account.address);
  const native = scan.data?.native;
  return (
    <div className="grid-main">
      <div className="stack">
        <Panel title="Account details">
          <Rows rows={[
            ["Address", <AccountAddress key="a" value={account.address} full />],
            ["Deployment", <span key="d" className="flex flex-wrap items-center gap-3"><StatusBadge tone="good">Deployed</StatusBadge><span className="text-sm text-muted">Code read at block {account.blockNumber.toLocaleString("en-US")}</span></span>],
            ["QMS balance", native === undefined ? (scan.isError ? "Unknown" : "Reading") : native === null ? "Unknown" : `${formatAmount(native, 18)} QMS`],
            ["Key epoch", account.keyEpoch.toString()],
            ["Nonce", account.nonce.toString()],
          ]} />
        </Panel>
        <SendFromAccount account={account} />
      </div>
      <div className="stack">
        <Panel
          title="Contract details"
          aside={<a href={explorerLink.address(account.address)} target="_blank" rel="noreferrer" className="mini-link">View contract<ExternalLink aria-hidden /><span className="sr-only"> (opens in a new tab)</span></a>}
        >
          <Rows rows={[
            ["Validator", <span key="v">{validatorName(account)}<br /><AccountAddress value={account.validator} /></span>],
            ["Key", account.signer ? <AccountAddress key="k" value={account.signer} /> : "Unknown"],
            ["Implementation", <AccountAddress key="i" value={live!.contracts.implementation.address} />],
            ["Factory", <AccountAddress key="f" value={live!.contracts.factory.address} />],
          ]} />
        </Panel>
        <Panel title="Recovery setup" aside={<Link href="/app/recovery" className="mini-link">Open recovery</Link>}>
          <Rows rows={[
            ["Guardians", `${account.guardians.length}`],
            ["Approvals needed", `${account.threshold} of ${account.guardians.length}`],
            ["Recovery delay", formatDuration(Number(account.recoveryDelay))],
          ]} />
        </Panel>
        <OpenAccount />
      </div>
    </div>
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
          ["From", <AccountAddress key="f" value={account.address} full />],
          ["To", <AccountAddress key="t" value={recipient} full />],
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
    <Panel title="Execute transaction">
      <div className="form">
        <div className="form-row">
          <SelectField
            label="Asset" value={choice} onChange={setChoice}
            hint={scan ? `Balance ${token ? tokenAmount(token) : scan.native === null ? "unknown" : formatAmount(scan.native, 18)}` : "Reading balances"}
            options={[["native", "QMS"], ...(scan?.tokens.filter((t) => t.balance && t.decimals !== null).map((t) => [t.address, `${t.symbol} ${shorten(t.address)}`] as const) ?? [])]}
          />
          <Field label="Amount" error={text && !amount ? `Enter a positive amount with at most ${asset.decimals} decimals.` : tooMuch ? "This is more than the balance." : null}>
            {(props) => <input {...props} className="input" inputMode="decimal" autoComplete="off" value={text} onChange={(event) => setText(event.target.value)} />}
          </Field>
        </div>
        <AddressField label="Recipient" value={to} onChange={setTo} />
        {problem && <Notice tone="bad">{problem}</Notice>}
        <div className="flex flex-wrap items-center gap-4">
          <button type="button" className="btn btn-primary" disabled={Boolean(reason) || !recipient || !amount || tooMuch} onClick={review}>Review transfer</button>
          {reason && <p className="text-sm text-muted">{reason}</p>}
        </div>
      </div>
    </Panel>
  );
}
