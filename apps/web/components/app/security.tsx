"use client";

import { Snowflake } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { encodeFunctionData, isAddressEqual } from "viem";
import { accountAbi } from "@/lib/qguard/abi";
import type { AccountState } from "@/lib/qguard/account";
import { explain } from "@/lib/qguard/errors";
import { formatDuration } from "@/lib/qguard/format";
import * as typed from "@/lib/qguard/typed-data";
import { useAction } from "./action";
import { authOf, FreezeBadge, signingContext, validatorName, WithAccount } from "./account-bits";
import { eventText, eventType } from "./activity-data";
import { live, reader, useHistory, useWallet, useWriteBlock } from "./state";
import {
  AccountAddress, AddressField, addressOf, DataTable, ErrorState, ExplorerLink, Freshness, LoadingSkeleton, Notice, PageHeader, Panel, Rows, StatusBadge,
} from "./ui";

export function Security() {
  return (
    <>
      <PageHeader title="Security">Replace the key or freeze the account. The address and its assets stay where they are.</PageHeader>
      <WithAccount>
        {(account) => (
          <div key={account.address} className="stack">
            <div className="grid-halves">
              <KeyRotationForm account={account} />
              <div className="stack">
                <Freeze account={account} />
                <Configuration account={account} />
              </div>
            </div>
            <SecurityEvents account={account} />
          </div>
        )}
      </WithAccount>
    </>
  );
}

const Configuration = ({ account }: { account: AccountState }) => (
  <Panel title="Security configuration" aside={<Link href="/app/recovery" className="mini-link">Manage in Recovery</Link>}>
    <Rows rows={[
      ["Guardians", <span key="g" className="grid gap-1">{account.guardians.map((guardian) => <AccountAddress key={guardian} value={guardian} />)}</span>],
      ["Approvals needed", `${account.threshold} of ${account.guardians.length}`],
      ["Recovery delay", formatDuration(Number(account.recoveryDelay))],
    ]} />
  </Panel>
);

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
          ["Account", <AccountAddress key="a" value={account.address} full />],
          ["Current key", <AccountAddress key="o" value={account.signer} full />],
          ["New key", <AccountAddress key="n" value={key} full />],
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
    <Panel title="Authentication">
      <Rows rows={[
        ["Validator", <AccountAddress key="v" value={account.validator} />],
        ["Validator status", account.signer ? <StatusBadge key="s" tone="good">In use</StatusBadge> : <StatusBadge key="s" tone="warn">Not recognized</StatusBadge>],
        ["Type", `${validatorName(account)}, not quantum-resistant`],
        ["Current key", account.signer ? <AccountAddress key="k" value={account.signer} /> : "Unknown"],
        ["Key epoch", account.keyEpoch.toString()],
      ]} />
      <div className="form mt-6 border-t border-line pt-5">
        <h3 className="legend text-base">Rotate key</h3>
        <AddressField
          label="New key" value={text} onChange={setText}
          error={same ? "This is already the account's key." : guardian ? "This address is a guardian. Use a separate key." : null}
          hint="Both keys sign: the current one approves, the new one proves you hold it."
        />
        {problem && <Notice tone="bad">{problem}</Notice>}
        <div className="flex flex-wrap items-center gap-4">
          <button type="button" className="btn btn-primary" disabled={Boolean(reason) || !key || same || guardian} onClick={review}>Review new key</button>
          {reason && <p className="text-sm text-muted">{reason}</p>}
        </div>
      </div>
    </Panel>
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
        rows: [["Account", <AccountAddress key="a" value={account.address} full />], ["Key", <AccountAddress key="k" value={account.signer} full />]],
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
    <Panel title="Account protection" aside={<FreezeBadge freeze={account.freeze} />}>
      <p className="text-muted">
        {freeze ? "Freeze if you think the key leaked. The account cannot send, but approvals it already gave keep working." : "The account cannot send while it is frozen."}
      </p>
      {problem && <div className="mt-4"><Notice tone="bad">{problem}</Notice></div>}
      <div className="mt-4 flex flex-wrap items-center gap-4">
        <button type="button" className={`btn ${freeze ? "btn-danger" : "btn-secondary"}`} disabled={Boolean(reason)} onClick={review}>
          {freeze && <Snowflake aria-hidden />}{verb}
        </button>
        {reason && <p className="text-sm text-muted">{reason}</p>}
      </div>
    </Panel>
  );
}

function SecurityEvents({ account }: { account: AccountState }) {
  const history = useHistory(account.address);
  const events = history.data?.events.filter((event) => eventType(event) !== "Transfers and calls").toReversed() ?? [];
  return (
    <Panel title="Security events" aside={<Freshness query={history} />} flush>
      {(history.isError || history.data?.problem) && (
        <div className="surface-body">
          <ErrorState query={history} what="The history" />
          {history.data?.problem && <Notice tone="warn" title="Older events are missing">QMSScan did not answer. Only blocks after {history.data.recentFrom.toString()} were read.</Notice>}
        </div>
      )}
      {history.isPending ? <div className="surface-body"><LoadingSkeleton /></div> : history.data && (
        <DataTable
          label="Security events" rows={events} rowKey={(event) => `${event.transactionHash}${event.logIndex}`} empty="No security events in the blocks that were read."
          columns={[
            { header: "Event", cell: eventText },
            { header: "Type", cell: eventType },
            { header: "Block", cell: ({ blockNumber }) => <ExplorerLink kind="block" value={`${blockNumber}`}>{blockNumber.toLocaleString("en-US")}</ExplorerLink> },
            { header: "Transaction", cell: ({ transactionHash }) => <ExplorerLink kind="tx" value={transactionHash} /> },
          ]}
        />
      )}
    </Panel>
  );
}
