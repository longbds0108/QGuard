"use client";

import { useState } from "react";
import { encodeFunctionData, isAddressEqual } from "viem";
import { accountAbi } from "@/lib/qguard/abi";
import type { AccountState } from "@/lib/qguard/account";
import { explain } from "@/lib/qguard/errors";
import * as typed from "@/lib/qguard/typed-data";
import { useAction } from "./action";
import { authOf, freezeText, signingContext, WithAccount } from "./account-bits";
import { live, reader, useHistory, useWallet, useWriteBlock } from "./state";
import { AddressField, addressOf, AddressText, Badge, ExplorerLink, Freshness, Notice, PageHead, ReadError, Section, Skeleton } from "./ui";

export function Security() {
  return (
    <>
      <PageHead title="Security">Replace the key or freeze the account. The address and its assets stay where they are.</PageHead>
      <WithAccount>
        {(account) => (
          <div key={account.address}>
            <KeyRotationForm account={account} />
            <Freeze account={account} />
            <KeyHistory account={account} />
          </div>
        )}
      </WithAccount>
    </>
  );
}

function KeyRotationForm({ account }: { account: AccountState }) {
  const open = useAction();
  const blocked = useWriteBlock();
  const { address } = useWallet();
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const key = addressOf(text);
  const same = Boolean(key && account.signer && isAddressEqual(key, account.signer));
  const guardian = Boolean(key && account.guardians.some((g) => isAddressEqual(g, key)));
  const reason = blocked
    ?? (account.freeze === "guardians" ? "Guardians froze this account, so the key can only be replaced through recovery." : null)
    ?? (account.signer ? null : "This account's validator is not supported here.");

  async function review() {
    if (!key || !address || !account.signer) return;
    setProblem(null);
    try {
      const code = await reader.getCode({ address: key });
      if (code && code !== "0x") throw new Error("The new key address holds a contract. Use a regular wallet address that can sign.");
      const c = await signingContext(account);
      const next = { newValidator: live!.contracts.ecdsaValidator.address, newConfig: typed.signerConfig(key) };
      open({
        title: "Replace the account key",
        rows: [
          ["Account", <AddressText key="a" value={account.address} full />],
          ["Current key", <AddressText key="o" value={account.signer} full />],
          ["New key", <AddressText key="n" value={key} full />],
          ["Key epoch", `${c.keyEpoch} becomes ${c.keyEpoch + 1n}`],
        ],
        note: "Everything signed with the current key stops working once this lands, including open recovery proposals. This replaces one ECDSA key with another. It does not make the account quantum-resistant.",
        sender: address, account: account.address, label: "Replace key", confirm: "Replace key",
        signatures: [
          { by: account.signer, label: "Approval by the current key", data: typed.rotateValidator(c, next) },
          { by: key, label: "Proof by the new key", data: typed.keyPossession(c, next) },
        ],
        request: ([approval, proof]) => ({
          to: account.address,
          data: encodeFunctionData({ abi: accountAbi, functionName: "rotateValidator", args: [next.newValidator, next.newConfig, authOf(c), approval, proof] }),
        }),
        onSent: () => setText(""),
      });
    } catch (error) {
      setProblem(explain(error).message);
    }
  }

  return (
    <Section title="Replace key">
      <div className="form">
        <div><p className="text-sm text-muted">Current key</p>{account.signer ? <AddressText value={account.signer} /> : "Unknown"}</div>
        <AddressField
          label="New key" value={text} onChange={setText}
          error={same ? "This is already the account's key." : guardian ? "This address is a guardian. Use a separate key." : null}
          hint="Both keys sign: the current one approves, the new one proves you hold it."
        />
        {problem && <Notice tone="bad">{problem}</Notice>}
        <div className="flex flex-wrap items-center gap-4">
          <button type="button" className="btn btn-primary btn-sm" disabled={Boolean(reason) || !key || same || guardian} onClick={review}>Review new key</button>
          {reason && <p className="text-muted">{reason}</p>}
        </div>
      </div>
    </Section>
  );
}

function Freeze({ account }: { account: AccountState }) {
  const open = useAction();
  const blocked = useWriteBlock();
  const { address } = useWallet();
  const [problem, setProblem] = useState<string | null>(null);
  const freeze = account.freeze === "none";
  const verb = freeze ? "Freeze account" : "Unfreeze account";
  const reason = blocked ?? (account.freeze === "guardians" ? "Only guardians can lift this freeze, on the Recovery page." : account.signer ? null : "This account's validator is not supported here.");

  async function review() {
    if (!address || !account.signer) return;
    setProblem(null);
    try {
      const c = await signingContext(account);
      open({
        title: verb,
        rows: [["Account", <AddressText key="a" value={account.address} full />], ["Key", <AddressText key="k" value={account.signer} full />]],
        note: freeze
          ? "Transfers and calls from the account stop. Approvals it already gave to other contracts keep working."
          : "Transfers and calls from the account work again.",
        sender: address, account: account.address, label: verb, confirm: verb,
        signatures: [{ by: account.signer, label: "Approval", data: typed.setFrozen(c, freeze) }],
        request: ([signature]) => ({
          to: account.address,
          data: encodeFunctionData({ abi: accountAbi, functionName: "setFrozen", args: [freeze, authOf(c), signature] }),
        }),
      });
    } catch (error) {
      setProblem(explain(error).message);
    }
  }

  return (
    <Section title="Freeze" aside={<Badge tone={freeze ? "good" : "warn"}>{freezeText[account.freeze]}</Badge>}>
      <p className="max-w-[62ch] text-muted">
        Use this if you think the key leaked. It blocks everything the account can send. It does not cancel approvals the account already gave, so revoke those as well.
      </p>
      {problem && <div className="mt-4"><Notice tone="bad">{problem}</Notice></div>}
      <div className="mt-5 flex flex-wrap items-center gap-4">
        <button type="button" className="btn btn-secondary btn-sm" disabled={Boolean(reason)} onClick={review}>{verb}</button>
        {reason && <p className="text-muted">{reason}</p>}
      </div>
    </Section>
  );
}

function KeyHistory({ account }: { account: AccountState }) {
  const history = useHistory(account.address);
  const changes = history.data?.events.filter(({ name }) => name === "ValidatorRotated" || name === "RecoveryExecuted").toReversed() ?? [];
  return (
    <Section title="Key history" aside={<Freshness query={history} />}>
      <ReadError query={history} what="The history" />
      {history.isPending ? <Skeleton /> : changes.length === 0 ? (
        <p className="text-muted">The account still uses the key it was created with.</p>
      ) : (
        <ul className="list">
          {changes.map(({ name, args, transactionHash, logIndex }) => (
            <li key={`${transactionHash}${logIndex}`} className="flex flex-wrap items-center justify-between gap-3">
              <span>Key epoch {String(args.newEpoch)}, {name === "ValidatorRotated" ? "replaced by the owner" : "replaced through recovery"}</span>
              <ExplorerLink kind="tx" value={transactionHash} />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
