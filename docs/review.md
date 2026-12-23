# Review of 23 December 2026

A review of the contracts, app, API and scripts against the MVP specification. **This is the project's own review, not an independent audit.**

Starting point: commit `0f476ee`. Fixes: commit `10021b1` and later. The contracts were not changed, so the addresses in [deployments/19480.json](../deployments/19480.json) stay the same.

## Contracts

No way around the signature, guardian or freeze rules was found. The deployed bytecode matches the compiled source, and every address in the manifest was read again from QMS Testnet. Five limits of the design are now covered by tests or described in the [threat model](threat-model.md).

## Bugs fixed

No critical bug was found. Severity is the project's own rating: high can cost a user assets, medium misleads a user about assets or safety, low is everything else.

### High

| Bug | Cause | Fix | Test |
|---|---|---|---|
| A real transfer could be shown as replaced and offered again, so a user could pay twice | The app assumed the wallet used the nonce it suggested | Later nonces are searched too. A transfer is offered again only when nothing is pending, and checked once more before sending | `regression.test.ts`, browser test |
| Assets could be moved to an account nobody can use | Only the bytecode of the destination was checked, not that it was initialized | The destination must have a key | `regression.test.ts` |

### Medium

| Bug | Cause | Fix | Test |
|---|---|---|---|
| After an unclear wallet error, the send button came back | Every error was treated as "nothing was sent" | The dialog says the outcome is unknown and can only be closed | Browser test |
| A reverted transfer was offered again before the revert was final | Status was taken from the first receipt | Waits for the finalized block | `regression.test.ts` |
| "Nothing is pending" could be confirmed while the network was unreadable | The button did not depend on a successful read | Shown only after the network confirms it | `logic.test.ts`, `regression.test.ts` |
| A signature could be requested on a different network with the same chain ID | The genesis hash was checked before sending, not before signing | Checked before both | Browser test |
| The API kept answering from the old deployment after a testnet restart | The manifest was trusted without reading the network | Returns 503 | `api.test.ts` |
| A QMSScan error was read as "no approvals" | QMSScan reports errors with HTTP 200 and an empty result | Treated as an error | `regression.test.ts` |
| New approvals were missing while coverage said complete | QMSScan can be behind the chain | The last 90 blocks are also read from the RPC, and any gap is stated | `regression.test.ts` |
| Assets showed 0 for a token that could not be listed | A missing entry was taken as zero | Shows "Unknown" | `logic.test.ts` |
| The migration review did not say whose key controls the destination | Missing from the design | Shows the key, with a warning if the wallet has not shared it | Browser test |

### Low

| Bug | Fix | Test |
|---|---|---|
| A hash no node knows was shown as pending | New state "Not found" | `logic.test.ts`, `regression.test.ts`, `api.test.ts` |
| A failed allowance read did not lower coverage | It does now | `regression.test.ts` |
| A verified transfer lost its status while the RPC was down | Keeps it | `regression.test.ts` |
| A token transfer could not be verified if the account sent the same token in that block | Transfers in the block are netted | `regression.test.ts` |
| A failed amount check stayed on "checking" | The outcome is stored | `logic.test.ts` |
| An RPC failure was blamed on the token | Reported as a network problem | `api.test.ts` for the API. The Assets form has no test |
| Changes were lost when browser storage was full, and damaged entries crashed the app | Kept in memory; damaged fields are replaced | `regression.test.ts` |
| A token name could add links to a Markdown report | Escaped | `regression.test.ts` |
| A dead RPC took more than a minute to be reported | About 35 seconds | `regression.test.ts` covers the time limit |
| Wrong wording for a repeated guardian vote | Corrected | `regression.test.ts` |
| Overview suggested creating an account when the existing one could not be read | Only suggested when none is selected | None |

## Test coverage added

- **Contracts:** 50 to 63 tests. New: limits, guardian set rules, nonce, epoch and deadline bounds, uneven block times, more invariant actions. `scripts/mutation-check.py` breaks the contracts in 37 ways, and the tests notice all of them.
- **App and API:** 30 to 59 tests, including a faulty RPC that times out, limits requests and returns errors.
- **Browser:** 12 to 17 tests, including a wallet that never answers, a failed transaction, a testnet restart and a rate-limited RPC.

Output of the last full run: [test-results.txt](../evidence/test-results.txt).

## Not covered

- Real wallets. Browser tests use a test wallet in Chromium.
- A real restart of QMS Testnet. It was simulated on a local chain.
- An independent audit.
