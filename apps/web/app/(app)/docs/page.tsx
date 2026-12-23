import type { Metadata } from "next";
import Link from "next/link";
import { deployment, isLive } from "@/lib/qguard/deployment";
import { LIMITATIONS } from "@/lib/qguard/report";
import { site } from "@/lib/site";

export const metadata: Metadata = { title: "Docs | QGuard" };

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

export default function Docs() {
  const live = isLive(deployment) ? deployment : null;
  return (
    <article className="prose">
      <h1 className="app-title">Docs</h1>
      <p>
        QGuard moves assets from a regular wallet to a smart account whose key can be replaced. It runs on QMS Testnet
        only. It has not been audited, so do not use it with anything of value.
      </p>

      <h2 id="start">Get started</h2>
      <ol>
        <li>Add QMS Testnet to your wallet: chain ID {site.qms.chainId}, RPC <code>{site.qms.rpcUrl}</code>.</li>
        <li>Get test QMS from the <Out href={site.qms.faucet}>faucet</Out>.</li>
        <li><Link href="/app/scanner" className="text-link">Scan</Link> the wallet you want to move away from.</li>
        <li><Link href="/app/account" className="text-link">Create an account</Link> with a new key and at least three guardians.</li>
        <li><Link href="/app/migration" className="text-link">Plan the migration</Link> and confirm each transfer in your wallet.</li>
        <li>Wait for finality, then download the report.</li>
      </ol>

      <h2 id="account">How the account works</h2>
      <p>
        Each account is a small proxy that points to one fixed implementation. It cannot be upgraded and QGuard has no
        admin key. A validator contract decides whether a signature is valid, and the account stores which validator and key are
        current. Replacing either raises the key epoch, and every older signature stops working.
      </p>
      <ul>
        <li>The key can send, replace itself, change guardians, freeze the account and cancel a recovery.</li>
        <li>Guardians can freeze or unfreeze, and replace the key after the delay. A single guardian can do none of these alone.</li>
        <li>The key cannot lift a freeze set by guardians.</li>
        <li>Today the only validator is ECDSA. The account is not quantum-resistant.</li>
      </ul>

      <h2 id="signing">Sign a call</h2>
      <p>
        Calls are authorized with EIP-712 typed data and sent by any wallet, which pays the gas. Pass the signature to
        <code> executeSigned</code>. Batches, key changes, guardians and freezing each use their own message type, so one
        can never be used as another.
      </p>
      <pre tabIndex={0} aria-label="Signed call format"><code>{signedCall}</code></pre>

      <h2 id="contracts">Contracts</h2>
      {live ? (
        <>
          <ul>
            <li>Factory <code className="break-all">{live.contracts.factory.address}</code></li>
            <li>Account implementation <code className="break-all">{live.contracts.implementation.address}</code></li>
            <li>ECDSA validator <code className="break-all">{live.contracts.ecdsaValidator.address}</code></li>
          </ul>
          <p>Instance ID <code className="break-all">{live.instanceId}</code></p>
        </>
      ) : (
        <p>Not deployed to QMS Testnet yet. Addresses will be listed here once they are.</p>
      )}
      <p>Genesis hash <code className="break-all">{deployment.genesisHash}</code></p>

      <h2 id="api">API</h2>
      <p>
        Read-only and rate limited. It never receives a key or a signature, and stores nothing. Amounts are whole
        numbers in base units, sent as strings.
      </p>
      <ul>
        {endpoints.map(([path, text]) => <li key={path}><code>{path}</code><br />{text}</li>)}
      </ul>
      <pre tabIndex={0} aria-label="Plan request example"><code>{planRequest}</code></pre>
      <p>A TypeScript SDK is planned. For the network itself, read the <Out href={site.qms.docs}>QMS developer docs</Out>.</p>

      <h2 id="limits">Limits</h2>
      <ul>
        {LIMITATIONS.map((limit) => <li key={limit}>{limit}</li>)}
        <li>NFTs, staking positions, liquidity, debt and contract roles are not moved.</li>
        <li>Tokens that charge a fee on transfer or change balances on their own are refused.</li>
        <li>Freezing stops the account, not other contracts it already approved.</li>
        <li>If a thief has the current key, they can keep cancelling recoveries. Guardians should freeze first, though the freeze does not stop those cancellations.</li>
        <li>QMS Testnet can be restarted. Accounts and history from before a restart are gone.</li>
      </ul>
    </article>
  );
}
