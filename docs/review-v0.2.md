# Review of V0.2

State on 2026-12-24, branch `v0.2`. **This is the project's own review, not an independent audit.** It continues the [review of the MVP](review.md).

The contracts on QMS Testnet were not changed or deployed again. Addresses in [deployments/19480.json](../deployments/19480.json) stay the same.

## What changed

| Area | Result | State |
|---|---|---|
| Guardian recovery | [Second design](recovery-security.md): six options compared, and a prototype in which a stolen owner key cannot block recovery | Waits for a decision |
| SDK | [`qguard-sdk` 0.2.0](sdk-integration.md), used by the app and the scripts, with a standalone example. The [packed SDK](../evidence/sdk/package.txt) works in an empty project | Ready, not published |
| RPC | [Three endpoints](rpc-resilience.md) with checks. Sending stops if they fail or disagree. | Done |
| Browsers | Tested in the engines of Chrome, Firefox and Safari, with wallet sessions that break off | Done |
| Real wallets | [Checklist](wallet-compatibility.md#checklist-for-real-wallets) for MetaMask, Rabby, Safari and phones | **Not run.** Needs a person. |
| WalletConnect | [Studied](wallet-compatibility.md#walletconnect) | **Blocked.** Needs an account and a license decision. |
| Post-quantum accounts | [Research](post-quantum-research.md) a prototype that QMS nodes ran in read-only calls, and where its gas goes | **Native support blocked** by QMS. Prototype is research only, never used in a QMS transaction. |
| Security tools | Slither, Echidna, Semgrep, Gitleaks, OSV-Scanner. [Results](../evidence/security). Slither shows the same kinds of notes for the [recovery prototype](../evidence/security/slither-recovery-prototype.txt) as for the deployed contracts. | Done |
| Benchmark | [Third testnet demo, reads through the SDK, broken connections](benchmark.md), pace of blocks for every hour of a week | Response times: one day only |
| Audit | [Scope](independent-audit-scope.md) | Ready. No audit was done. |

## Problems found

The rating is the project's own: high can cost a user assets, medium misleads a user about assets or safety, low is everything else. None is critical.

### Open

| Severity | Problem | Why it is open |
|---|---|---|
| High | A stolen owner key can block recovery for ever. The assets stay frozen instead of being lost. | Part of the deployed contracts. Solved in the prototype, **still open in the deployed contracts**. The fix needs an independent review, a new deployment and the owner's approval. |
| Medium | A stolen key can void waiting freeze votes and replace guardians before they reach the threshold | Same |
| Low | Guardians could take an account with a post-quantum key back to ECDSA | No such account exists. Part of the next contract version. |
| Low | Two of the three RPC endpoints have the same operator | QMS publishes no other one |

### Fixed

| Severity | Problem | Since | Fix | Test |
|---|---|---|---|---|
| Low | In Firefox, a button could look ready after a reload although sending was off. The next step still refused. | MVP | Firefox no longer restores the old state | `app.spec.ts`, `sessions.spec.ts` |
| Low | In Safari's engine, the keyboard focus was lost after closing a dialog | MVP | A clicked button gets the focus | `app.spec.ts` |
| Low | When a node named a new block a moment before it had its state, the app declared the network down | MVP | Asked again | `rpc.test.ts` |
| Low | On a slow connection, pressing "Connect wallet" or "Open menu" before the app had started did nothing | MVP | Both wait until the app is ready. Found because a browser test failed now and then on GitHub. | `app.spec.ts` |
| Low | On a slow connection, an address typed before the app had started stayed on screen, but its button stayed off until something else was typed | MVP | The field takes over the text it finds. Found by the first CI run of `v0.2` on Linux. | `app.spec.ts` |
| Low | The SDK's migration example ended without a result if a transfer it had sent was in no block yet. It did not send twice. | V0.2, before release | It waits up to ten minutes. Also found by CI. | `sdk.test.ts` |
| Low | CI used actions by a name whose content can change | MVP | Fixed to commits | Semgrep |
| Low | A transfer opened again was not recognized in a resumed plan if the first attempt had landed. The check before sending still stopped a second transfer. | V0.2, before release | The first attempt is adopted | `sdk.test.ts` |
| Low | Retry pauses could be up to 25% shorter than before | V0.2, before release | The random part only adds | `regression.test.ts` |

### Rules that no test guarded

New mutations removed rules from the contracts one at a time. Six of them failed no test. The contracts were right, but a later change could have broken them unnoticed. [Rules.t.sol](../contracts/test/unit/Rules.t.sol) now covers them: a validator approval ends when its code changes, it is only for the signed code, recovery checks the validator again when it runs, an account cannot be its own guardian, a signer has the length of an address, and a factory needs a real validator.

The same was then done to the SDK for the first time, with 39 mutations. Nine removed rules failed no unit test, and the code was right in all nine cases:

| Rule | Now covered by |
|---|---|
| An endpoint that shows another final block is refused | `rpc.test.ts` |
| An endpoint is left alone for as long as it asked | `rpc.test.ts` |
| Source and destination differ | `chain.test.ts` |
| The destination is checked again right before sending | `chain.test.ts` |
| A transfer is verified only if it is the planned transaction, succeeded, was announced by the token, and arrived in full (four rules) | `verification.test.ts` |
| The wallet is on the same genesis as the app. A browser test covered this, but no test of the SDK did. | `sdk.test.ts` |

## Deployment check

Branch `v0.2` is on GitHub and is not merged. The live site was opened before and after the push.

| Check | Result |
|---|---|
| Live site, 10 pages in two sizes and 7 API checks | 27 of 27 [before](../evidence/deployment/production-before-push.json) and [after](../evidence/deployment/production-after-push.json); same deployment |
| Build of `58d14be` run on our computer against QMS Testnet | [27 of 27](../evidence/deployment/v0.2-local-build.json) |
| Vercel preview | Built without an error. It asks for a Vercel login, so **its pages were not opened** |
| Contract addresses and code | Unchanged since the deployment commit `a9ec96f`; the app compares the code hashes on every network check |

## Tests before and after

Before is the MVP at `1ad62e6`, after is `58d14be` ([output](../evidence/test-results-v0.2.txt)). Every command ended without an error. The contract mutations ran on `551891e`; no contract changed after it. The same tests passed on GitHub on Linux ([run](https://github.com/longbds0108/QGuard/actions/runs/51418886457)).

| Check | Before | After |
|---|---:|---:|
| Contract tests | 63 of 63 | 111 of 111, 42 of them for the recovery prototype |
| App and scanner tests | 59 of 59 | 66 of 66 |
| SDK tests, on the built package | none | 37 of 37 |
| Browser tests | 17 of 17, one engine | 100 of 100, three engines. 2 more are skipped: Firefox cannot act as a phone. |
| Contract mutations caught | 37 of 37 | [101 of 101](../evidence/security/mutation-contracts.txt), 41 of them for the recovery prototype |
| SDK mutations caught | none | [39 of 39](../evidence/security/mutation-sdk.txt) |
| Demo on a local chain | passed | passed |
| Demo on QMS Testnet | 2 runs, 38 transactions | 3 runs, 57 transactions, 0 failed |
| Vulnerable dependencies | 0 | 0 |

No earlier test was removed.

The number of tests says little by itself. What matters is which rules fail a test when they are removed, and what has not been tried.

## Failed runs on the way

Recorded because a list of passes would hide them.

- The full check of commit `8858477` failed in the browser tests, first because two chains used one port, then because of the block that had no state yet (see above).
- The full check of commit `c51dde7` failed in one of 59 app tests, because of the shorter retry pauses.
- The first run in Firefox and in WebKit failed one test each. Both were real problems in the app.
- The first Echidna runs were worthless. One did not find the contract. The next one passed, but it had called only the invariants and never the account. After the settings were fixed, it found six of six planted bugs, and every scan now has to find one.
- One scan ended without Semgrep, because a rule name was wrong. The scan script now fails if a scanner did not run.

## Not covered

- Real wallets, Safari itself, and real phones
- A real outage or restart of QMS Testnet. Outages were made on the measuring computer only.
- Results from another place or connection
- An independent audit of anything
