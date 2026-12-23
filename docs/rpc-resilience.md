# RPC resilience

The app and the SDK read QMS Testnet from three endpoints. If the main one fails, reading goes on. Sending waits until it is back.

## Endpoints

Each was asked on 2026-12-23 for its chain ID, genesis, heads and state at old blocks.

| | Endpoint | Run by | Answers |
|---|---|---|---|
| Main | `https://rpc.testnet.qms.finance` | dRPC, for QMS | Everything the app needs |
| Backup | `https://qms-testnet.drpc.org` | dRPC | Everything the app needs |
| Backup, limited | `https://testnet.qmsscan.io/api/eth-rpc` | QMSScan | State, history and logs. Not finality, not gas estimates. |

Only the first is named in the QMS documentation. The first two belong to one operator, so they can fail together. In that case only QMSScan is left, and nothing can be shown as final.

## Rules

1. **The main endpoint answers whenever it can.** A backup steps in when it does not answer, limits requests, or lags behind.
2. **A backup proves itself first.** It must show the same chain ID, the same genesis, the same hash for the last final block already seen, and a head that is at most 6 blocks behind and 3 minutes old. This is repeated every 30 seconds while it is used.
3. **A main endpoint on another network is not hidden.** If its genesis differs, the app says so and stops sending, even if a backup looks right.
4. **Finality never goes back.** A final head up to 6 blocks lower than one already seen is ignored. A larger gap counts as a stale endpoint, unless the genesis shows a testnet restart.
5. **Disagreement stops sending.** Once a minute, and before a write if the last comparison is older, the endpoints are compared at the highest block they all call final. Different hashes mean that none can be believed.
6. **Nothing is ever sent.** The connection refuses every method that signs or sends. A transaction goes out once, through the wallet.
7. **Waiting transactions are looked up on the main endpoint only.** Another node may not know a transaction that is still waiting. Taking that for "never sent" could lead to a second transfer.

Rule 7 is why sending waits while the main endpoint is down. Wallets normally use that endpoint too, so they could not send then either.

## Limits per request

| | Value |
|---|---|
| Timeout | 8 seconds per endpoint |
| Rounds | 4 over all endpoints that can answer |
| Wait between rounds | 0.4, 0.8 and 1.6 seconds, each up to 50% longer at random |
| Endpoint left alone | At once after a timeout, a `Retry-After` header or a failed check. Otherwise after 4 failures in a row over at least 2 seconds. |
| For how long | 10 seconds, doubled each time up to 2 minutes. A `Retry-After` header is followed up to 1 minute. |
| Coming back | One request tries it. The others keep using the backup until that one succeeds. |

An answer that is an error, such as a reverted call, is not a failed endpoint and is not asked again elsewhere. The same read asked twice at the same moment is sent once.

## If a transaction was sent but the answer got lost

The plan is saved before the wallet is asked, so the transfer is known to be open. The app then looks for it on chain, from the nonce it suggested onwards. It offers a second transfer only if nothing is pending, the first was asked for more than 2 minutes ago, and a person confirms. This did not change in V0.2.

## Tests

`packages/sdk/test/rpc.test.ts` runs a real local chain behind endpoints that fail on request. A browser test in `apps/web/e2e/app.spec.ts` switches off the main endpoint while the app is open.

| Situation | Expected |
|---|---|
| Main offline | A backup answers; the main one is used again when it is back |
| Backup offline | No delay, sending stays on |
| All offline, then back | Reads fail as unreachable, then work again |
| HTTP 429 with `Retry-After` | Not asked again before that time |
| Timeout | Paid once, not by every read |
| Node names a new block before it has its state | Asked again; the network does not count as down |
| Endpoint keeps failing | Asked less and less, one request at a time |
| Another hash for a final block | Backup refused, sending off |
| Stale or frozen final head, stopped endpoint, lagging backup | Not used |
| Wrong genesis | Backup refused; on the main endpoint reported |
| Transaction sent, answer lost | Found on chain, sent once |
| Transaction replaced in the wallet | Reported as replaced |
| Main endpoint fails between two transfers | Reading goes on, the next transfer waits, the plan finishes with exactly two transactions |

## What remains

- Two of three endpoints share an operator. A second independent endpoint with finality would remove that dependency; QMS does not publish one.
- Agreement between endpoints is not a proof. If all of them were wrong in the same way, the app would not notice. Reports still say `RPC_OBSERVED`.
- A faulty backup can switch sending off by disagreeing. That is on purpose: stopping is safer than guessing.
- The wallet uses its own endpoint. The app checks its genesis before each signature and transaction, not its heads.
- A clock that is wrong by more than 3 minutes makes the app refuse backups.
- Real outages were not observed. The tests simulate them.
