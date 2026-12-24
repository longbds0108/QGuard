import type { Metadata } from "next";
import Link from "next/link";
import { CodeBlock, OnThisPage, type Toc } from "@/components/app/docs-bits";
import { docsSections } from "@/components/app/nav";
import { isLive, LIMITATIONS } from "qguard-sdk";
import { deployment, recoveryDeployment } from "@/lib/qguard/config";
import { site } from "@/lib/site";

export const metadata: Metadata = { title: "Documentation | QGuard" };

const Out = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} target="_blank" rel="noreferrer" className="text-link">
    {children}
    <span className="sr-only"> (opens in a new tab)</span>
  </a>
);

const signedCall = `domain: {
  name: "QGuardAccount",
  version: "1",
  chainId: ${deployment.chainId},
  verifyingContract: <account>
}

SignedCall(
  address target,
  uint256 value,
  bytes data,
  uint256 nonce,       // account.nonce()
  uint256 keyEpoch,    // account.keyEpoch()
  uint256 deadline,    // unix seconds
  bytes32 instanceId   // from the deployment below
)`;

const planRequest = `POST /api/migrations/plan
{
  "chainId": ${deployment.chainId},
  "source": "0x...",
  "destination": "0x...",
  "assets": [
    { "token": "0x...", "amount": "1500000" },
    { "token": null, "amount": "max" }
  ]
}`;

const endpoints = [
  ["GET /api/network", "Chain identity, latest and finalized blocks, deployment check"],
  ["GET /api/scan/{address}", "Account type, balances, approvals, findings and coverage"],
  ["GET /api/accounts/{address}", "Key, epoch, guardians and freeze state of a QGuard account"],
  ["POST /api/migrations/plan", "An unsigned plan with amounts, gas and expiry"],
  ["GET /api/transactions/{hash}", "Receipt, canonical check and finality"],
];

const errors = [
  ["400", "The address, hash or body is not valid"],
  ["404", "The address is not a QGuard account"],
  ["413", "The request body is too large"],
  ["422", "The plan is not possible, for example more than the balance"],
  ["429", "Too many requests. Wait before trying again"],
  ["502", "QMS Testnet could not be read"],
  ["503", "QGuard is not deployed on this network, or the testnet was restarted"],
  ["504", "QMS Testnet took too long to answer"],
];

/** Headings under each section, for the list on the right. */
const toc: Toc = {
  "getting-started": [["requirements", "What you need"], ["first-migration", "First migration"]],
  network: [["finality", "Finality"], ["restarts", "Restarts"]],
  account: [["roles", "Who can do what"], ["contracts", "Contracts"]],
  migration: [["states", "Transfer states"], ["report", "The report"]],
  authentication: [["signing", "Sign a call"], ["rotation", "Replace the key"]],
  security: [["freeze", "Freeze"], ["recovery", "Recovery"]],
  "recovery-v2": [["v2-parties", "Three parties"], ["v2-limits", "What it does not do"], ["v2-move", "Moving there"]],
  integration: [["api", "HTTP API"], ["plan-api", "Request a plan"], ["errors", "Errors"], ["source", "Source code and SDK"]],
};

const Section = ({ id, children }: { id: (typeof docsSections)[number][0]; children: React.ReactNode }) => (
  <section aria-labelledby={id}>
    <h2 id={id}>{docsSections.find(([key]) => key === id)![1]}</h2>
    {children}
  </section>
);
const Table = ({ label, head, rows }: { label: string; head: [string, string]; rows: string[][] }) => (
  <div className="surface table-wrap" tabIndex={0} role="group" aria-label={label}>
    <table className="table">
      <thead><tr>{head.map((name) => <th key={name}>{name}</th>)}</tr></thead>
      <tbody>{rows.map(([key, text]) => <tr key={key}><td data-label={head[0]}><code>{key}</code></td><td data-label={head[1]}>{text}</td></tr>)}</tbody>
    </table>
  </div>
);

export default function Docs() {
  const live = isLive(deployment) ? deployment : null;
  return (
    <div className="docs">
      <article className="prose">
        <h1 className="app-title">Documentation</h1>

        <Section id="introduction">
          <p>
            QGuard moves assets from a regular wallet to a smart account whose key can be replaced. It runs on QMS Testnet
            only. It has not been audited, so do not use it with anything of value.
          </p>
        </Section>

        <Section id="getting-started">
          <h3 id="requirements">What you need</h3>
          <ul>
            <li>An EVM browser wallet with QMS Testnet added: chain ID {site.qms.chainId}, RPC <code>{site.qms.rpcUrl}</code>.</li>
            <li>Test QMS from the <Out href={site.qms.faucet}>faucet</Out>, for network fees.</li>
            <li>A new address for the account key, and at least three guardian addresses.</li>
          </ul>
          <h3 id="first-migration">First migration</h3>
          <ol>
            <li><Link href="/app/scanner" className="text-link">Scan</Link> the wallet you want to move away from.</li>
            <li><Link href="/app/account" className="text-link">Create a smart account</Link> with the new key and the guardians.</li>
            <li><Link href="/app/migration" className="text-link">Plan the migration</Link> and confirm each transfer in your wallet.</li>
            <li>Wait for finality, then download the report.</li>
          </ol>
        </Section>

        <Section id="network">
          <p>
            QGuard identifies the network by chain ID and genesis hash, because another network can reuse a chain ID. For the network itself, read
            the <Out href={site.qms.docs}>QMS developer docs</Out>.
          </p>
          <p>Genesis hash <code>{deployment.genesisHash}</code></p>
          <h3 id="finality">Finality</h3>
          <p>
            A transaction in a block can still disappear until that block is final. Finality says nothing about success: a failed
            transaction becomes final too. The app shows both separately.
          </p>
          <h3 id="restarts">Restarts</h3>
          <p>QMS Testnet can be restarted. Accounts and history from before a restart are gone.</p>
        </Section>

        <Section id="account">
          <p>
            Each account is a small proxy that points to one fixed implementation. It cannot be upgraded and QGuard has no
            admin key. A validator contract decides whether a signature is valid, and the account stores which validator and key are
            current. Replacing either raises the key epoch, and every older signature stops working.
          </p>
          <h3 id="roles">Who can do what</h3>
          <ul>
            <li>The key can send, replace itself, change guardians, freeze the account and cancel a recovery.</li>
            <li>Guardians can freeze or unfreeze, and replace the key after the delay. A single guardian can do none of these alone.</li>
            <li>The key cannot lift a freeze set by guardians.</li>
          </ul>
          <h3 id="contracts">Contracts</h3>
          {live ? (
            <>
              <ul>
                <li>Factory <code>{live.contracts.factory.address}</code></li>
                <li>Account implementation <code>{live.contracts.implementation.address}</code></li>
                <li>ECDSA validator <code>{live.contracts.ecdsaValidator.address}</code></li>
              </ul>
              <p>Instance ID <code>{live.instanceId}</code></p>
            </>
          ) : (
            <p>Not deployed to QMS Testnet yet. Addresses will be listed here once they are.</p>
          )}
        </Section>

        <Section id="migration">
          <p>
            Assets go straight from the wallet to the account, tokens first and native QMS last, so gas is still there. QGuard never holds
            them and needs no approval. A plan is valid for 24 hours.
          </p>
          <h3 id="states">Transfer states</h3>
          <Table
            label="Transfer states" head={["State", "Meaning"]}
            rows={[
              ["Awaiting signature", "Your wallet was asked to confirm"],
              ["Submitted", "Sent, not in a block yet"],
              ["Mined", "In a block that is not final yet"],
              ["Finalized", "The block is final, amounts are being checked"],
              ["Verified", "The expected amount arrived at the destination"],
              ["Failed", "The transfer reverted. Only gas was spent"],
              ["Unknown", "The outcome could not be read. It is checked again before anything is resent"],
            ]}
          />
          <h3 id="report">The report</h3>
          <p>It lists each asset, its transaction, the finalized block and anything that could not be checked. You can download it as JSON or Markdown.</p>
        </Section>

        <Section id="authentication">
          <p>Today the only validator is ECDSA. The account is not quantum-resistant.</p>
          <h3 id="signing">Sign a call</h3>
          <p>
            Calls are authorized with EIP-712 typed data and sent by any wallet, which pays the gas. Pass the signature
            to <code>executeSigned</code>. Batches, key changes, guardians and freezing each use their own message type, so one
            can never be used as another.
          </p>
          <CodeBlock title="Signed call" code={signedCall} />
          <h3 id="rotation">Replace the key</h3>
          <p>The current key approves the change and the new key signs a proof that you hold it. The address and its assets stay where they are.</p>
        </Section>

        <Section id="security">
          <h3 id="freeze">Freeze</h3>
          <p>A frozen account cannot send. Freezing stops the account, not other contracts it already approved.</p>
          <h3 id="recovery">Recovery</h3>
          <ol>
            <li>A guardian proposes a new key.</li>
            <li>Enough guardians approve it, which starts the delay.</li>
            <li>After the delay, anyone can finalize it until it expires.</li>
          </ol>
          <p>
            The current key can cancel a recovery at any time, and guardians can vote to cancel. If a thief has the current key, they can keep
            cancelling recoveries. Guardians should freeze first and quickly: until enough of them have voted, the key can still send, replace
            the guardians or void their votes. A freeze stops all of that, but not the cancellations.
          </p>
        </Section>

        <Section id="recovery-v2">
          <p>
            A new account contract, written and tested by this project. It is an unaudited prototype
            {recoveryDeployment ? " and runs on this network for tests." : " and is not deployed on QMS Testnet."} Accounts of version 1 stay as they are.
          </p>
          <h3 id="v2-parties">Three parties</h3>
          <p>In version 1, a stolen owner key can cancel every recovery. Version 2 adds a veto key, and no party can change the account&apos;s protection alone.</p>
          <Table label="Who has to agree" head={["Action", "Parties"]} rows={[
            ["Recover a lost owner key", "Guardians at the threshold and the veto key, then the recovery delay"],
            ["Refuse a recovery", "The veto key, or guardians at the threshold"],
            ["Change guardians or veto key", "The owner key, and either the veto key or guardians at the threshold"],
            ["Send assets, replace the owner key", "The owner key, unless the account is frozen"],
          ]} />
          <p>
            If both keys are lost, nobody can recover the account. You can allow guardians to do it alone, after 90 days without use unless you
            choose otherwise. This is off by default and cannot be changed after the account is created.
          </p>
          <h3 id="v2-limits">What it does not do</h3>
          <ul>
            <li>It protects against one stolen or hostile party, not against two that work together.</li>
            <li>New guardians or a new veto key count as soon as the second party agrees. There is no waiting time.</li>
            <li>Two keys on one device, or from one seed phrase, are one key to a thief.</li>
            <li>All keys use ECDSA, so version 2 is not quantum-resistant either.</li>
          </ul>
          <h3 id="v2-move">Moving there</h3>
          <p>
            Accounts cannot be upgraded. Assets move from the old account to a new address in signed batches. A batch moves completely or not
            at all, and can run only once. The move is complete when every batch is final and every amount arrived.
          </p>
        </Section>

        <Section id="integration">
          <h3 id="api">HTTP API</h3>
          <p>
            Read-only and rate limited. It never receives a key or a signature, and stores nothing. Amounts are whole
            numbers in base units, sent as strings.
          </p>
          <Table label="Endpoints" head={["Endpoint", "Returns"]} rows={endpoints} />
          <h3 id="plan-api">Request a plan</h3>
          <CodeBlock title="Plan request" code={planRequest} />
          <h3 id="errors">Errors</h3>
          <Table label="Errors" head={["Status", "Meaning"]} rows={errors} />
          <h3 id="source">Source code and SDK</h3>
          <p>
            Contracts, app, tests and evidence are in the <Out href={site.githubUrl}>QGuard repository on GitHub</Out>. It also holds a
            TypeScript SDK with examples, which is not published on npm yet.
          </p>
        </Section>

        <Section id="limits">
          <ul>
            {LIMITATIONS.map((limit) => <li key={limit}>{limit}</li>)}
            <li>NFTs, staking positions, liquidity, debt and contract roles are not moved.</li>
            <li>Tokens that charge a fee on transfer or change balances on their own are refused.</li>
          </ul>
        </Section>
      </article>
      <OnThisPage toc={toc} />
    </div>
  );
}
