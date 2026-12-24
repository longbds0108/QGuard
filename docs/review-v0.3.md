# Review of V0.3

State on 2026-12-24, branch `v0.3`. **This is the project's own review, not an independent audit.** It continues the [review of V0.2](review-v0.2.md).

No contract was deployed and the SDK was not published. The contracts on QMS Testnet, their addresses and the look of the app are unchanged, apart from a new logo and favicon.

## What changed

| Area | Result | State |
|---|---|---|
| Recovery | [Third design](recovery-security.md). The V0.2 draft let one stolen key take over after 48 hours. Now two parties always have to act. | Prototype. Waits for an audit and a decision |
| Contract size | [16.2% free](audit/recovery-v2/contract-size.md) instead of 0.6%, with the same compiler settings | Done |
| Verification | [State machine, exhaustive search, authorization matrix, mutations](audit/recovery-v2/test-results.md) | Done |
| Post-quantum | [ML-DSA-44, SLH-DSA-SHA2-128s and ECDSA](post-quantum-research.md#both-schemes-under-the-same-conditions) under the same conditions | Research only |
| SDK | [Account versions](sdk-integration.md#account-versions), 0.3.0-alpha.0. The API of 0.2.0 is unchanged | Not published |
| Moving to version 2 | [Strategy](audit/recovery-v2/migration.md), and an implementation tried on a local chain | Not usable before a deployment |
| Audit | [Material](audit/recovery-v2/README.md) | Ready to hand over. **No audit was done.** |

## Open

| Severity | Problem | Where |
|---|---|---|
| High | A stolen owner key blocks recovery for ever | Deployed contracts |
| Medium | A stolen owner key voids freeze votes and replaces guardians before they reach the threshold | Deployed contracts |
| Medium | Two of four guardians undo what the other two decide. New finding. | Deployed contracts, only with a threshold of half the guardians |
| Low | The owner key may also be a guardian | Deployed contracts. The app warns. |
| Low | Guardians could take an account with a post-quantum key back to ECDSA | Deployed contracts and prototype. No such account exists. |
| Low | Two of the three RPC endpoints have the same operator | QMS publishes no other one |

They are solved in the prototype as far as the [findings](audit/recovery-v2/findings.md) say. **For accounts that exist today, they are open.**

## Correction to V0.2

The V0.2 review called the High finding solved in the prototype. That was true for blocking a recovery, but the same stolen key could change guardians and veto key by waiting 48 hours. The page about it named the window, and rated it too low. It is now [F-3](audit/recovery-v2/findings.md#f-3), High.

## Found on the way

| Problem | Fix |
|---|---|
| 18 rules of the prototype could be removed without a failing test | Tests added. The code was right. |
| In the SDK, one new rule could be removed without a failing test: a move does not count if less arrived than planned | Test added. The code was right. |
| The new function that resumes a move asked for the events of 1,000 blocks at a time. The public endpoint of QMS allows 100, so it would always have answered "unknown" there. Local tests did not show it. | It finds the block by the account's nonce. Tested with an endpoint that has the same limit, and read-only on QMS. |

## Tests

Before is V0.2 at `58d14be`, after is `de36ddc` ([output](../evidence/test-results-v0.3.txt)). Every command ended without an error. One SDK test was added afterwards; the SDK tests were run again and all pass.

| Check | Before | After |
|---|---:|---:|
| Contract tests | 111 of 111 | 199 of 199. The 111 are among them. |
| App and scanner tests | 66 of 66 | 66 of 66 |
| SDK tests, on the built package | 37 of 37 | 52 of 52. The 37 are among them, unchanged. |
| Browser tests, three engines | 100 of 100, 2 skipped | 100 of 100, 2 skipped |
| **Together** | **314** | **417** |
| Contract mutations caught | 101 of 101 | 168 of 168, 108 of them for Recovery V2 |
| SDK mutations caught | 39 of 39 | [52 of 54, then 54 of 54](../evidence/security/mutation-sdk.txt), 15 of them for account versions and moving |
| Tests of the post-quantum prototype | 25 | [35](../evidence/pq-research/tests.txt) |
| [Packed SDK](../evidence/sdk/package.txt) in an empty project | passed | passed, with two versions of viem and TypeScript, Node 20 and 24, three browsers |
| Demo on a local chain | passed | passed |
| Vulnerable dependencies | 0 | 0 |

The scanners ran again on the whole project ([output](../evidence/security/scan.txt)). Slither has 9 results on the deployed contracts, all [known and read](independent-audit-scope.md#slither-results). Gitleaks took a public address in the test vectors for a key; it is on the list of exceptions now, and a second run found nothing. Echidna broke no rule, and found the bug planted in a copy.

The long runs of Recovery V2 come on top: [results](audit/recovery-v2/test-results.md).

No earlier test was removed. The 42 tests of the V0.2 draft moved with it to `prototype-draft`, and only names changed in them.

## Not covered

- An independent audit of anything
- Recovery V2 on QMS Testnet, or with real wallets
- Screens for version 2 accounts. The app does not know them.
- A post-quantum transaction on QMS Testnet
- Real wallets, Safari itself and real phones, as in V0.2
