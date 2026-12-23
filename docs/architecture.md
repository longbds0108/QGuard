# Architecture

```text
wallet (EOA) ──signs──> app ──reads──> QMS Testnet RPC, QMSScan
     │
     └──direct transfers──> QGuardAccount (EIP-1167 clone)
                                 │ asks
                                 └──> validator (ECDSA today)
AccountFactory ──creates──> QGuardAccount
```

QGuard never holds assets. A migration is a set of ordinary transfers from the wallet to the account, and the wallet confirms each one.

## Contracts

| Contract | Role |
|---|---|
| [AccountFactory](../contracts/src/AccountFactory.sol) | Creates and initializes an account in one transaction. Has no power afterwards. |
| [QGuardAccount](../contracts/src/QGuardAccount.sol) | Holds assets, checks signatures, sends calls. Includes the freeze and recovery modules. |
| [ECDSAValidator](../contracts/src/validators/ECDSAValidator.sol) | Decides whether a signature belongs to the configured key. |

**Authorization.** Each operation is EIP-712 typed data with a nonce, key epoch, deadline and `instanceId`. Anyone may send it and pay the gas, but nobody can alter it. Each operation has its own message type, so a signed transfer can never act as a configuration change. The account refuses calls to itself.

**Key epoch.** Replacing the key raises the epoch. Every earlier signature and open recovery proposal then stops working. The new key must also sign a proof that it is held, so a typing mistake cannot lock the account.

**instanceId.** A random value fixed per deployment and part of every signature. If QMS Testnet restarts and the same addresses are reused, old signatures stay invalid.

**Recovery.** Guardians (3 to 7, threshold at least 2) propose a key. At the threshold a delay starts, and after it anyone can finalize. The current key can cancel at any time, and guardians can cancel by vote. The delay is 10 minutes to 30 days, fixed at creation; the app suggests 24 hours.

**Freeze.** Two levels. The key can freeze and lift its own freeze. Guardians can freeze by vote, and the key cannot lift that.

**New validators.** The key can approve another validator contract, which becomes usable after two days. That is the path for a post-quantum validator once QMS publishes a scheme. None exists today.

## App and SDK

[`packages/sdk`](../packages/sdk) holds the logic and has no user interface in it. The app, the scripts and outside developers use the same source. See [SDK integration](sdk-integration.md).

| Module | Role |
|---|---|
| `deployment` | Checks chain ID, genesis hash and contract code before any write |
| `scanner` | Account type, balances, approvals, key exposure, with a coverage entry for each |
| `migration` | Builds a plan at one block, prepares each step, resumes and verifies |
| `rpc` | Reads from several endpoints and checks them against each other. See [RPC resilience](rpc-resilience.md). |
| `finality` | Tells mined, finalized, reverted, reorganized and unknown apart |
| `report` | JSON and Markdown report |
| `operations` | Builds unsigned messages and transactions, and checks who signed |
| `client` | The public methods of the SDK over the modules above |

`apps/web/lib/qguard` keeps what only the site needs: its configuration, browser storage and the server's request limits.

A read that fails is shown as unknown, never as zero. A transfer whose hash was lost is searched for on chain, also under a nonce the wallet chose, before anything is sent a second time.

The API checks the chain ID, genesis hash and code before it answers from the deployment manifest, and returns 503 after a testnet restart.

Plans, account addresses and transaction hashes stay in the browser. The HTTP API is read-only and stores nothing.

## Differences from the specification

| Specification | Built | Why |
|---|---|---|
| Separate recovery and policy contracts possible | Both are inherited by the account | Fewer cross-contract permissions |
| One recovery proposal | Several can be open | One hostile guardian cannot block the others |
| `Demo.s.sol` | `scripts/demo.mts` | Uses the same code as the app |
| `GET /api/migrations/:id` and `/report` | In the browser | Nothing about users is stored on a server |
| Indexer | Not built | P1 in the specification |
