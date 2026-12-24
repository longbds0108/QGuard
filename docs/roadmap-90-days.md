# 90-day roadmap

Starts on the day the owner of the project approves it. Written on 2026-12-24. **A plan, not a promise.** Each line has a result that somebody else can check.

## Days 1 to 30: people and a testnet deployment

| Goal | Done when | Depends on |
|---|---|---|
| Real wallets | [Parts A to C](real-wallet-testing.md) are filled in with date, versions and transactions | A person with the devices |
| Five user tests | The [table](builders-program-readiness.md#user-testing) has five rows, and what stopped people is an issue | People outside the project |
| Recovery V2 on QMS Testnet, experimental | `rehearse-v2.mts check` and `testnet` pass, the source is verified, part D is filled in | **Owner's approval** |
| Demo video | Public, and says prototype and ECDSA | The owner |

## Days 31 to 60: other builders

| Goal | Done when | Depends on |
|---|---|---|
| SDK as an alpha on npm | An empty project installs it from npm and reads an account | **Owner's approval** |
| One trial integration | Another project's public code uses the SDK | A partner. None yet |
| Notice of recovery requests | An owner learns of a request without opening the app | Design. A service must not learn who owns what |
| Audit offers | Two written offers for the [scope](audit-scope.md) | Budget. None yet |

## Days 61 to 90: hardening

| Goal | Done when | Depends on |
|---|---|---|
| Independent review of Recovery V2 | The report is public, and each finding is closed or explained | Budget and an auditor |
| Second fuzzer and formal checks of the [rules](audit-scope.md#rules-of-recovery-v2-that-must-hold) | The output is in `evidence/` | – |
| Validator interface agreed with QMS | A written answer to the [questions](builders-program-readiness.md#questions-for-the-qms-team) | The QMS team |

## Not in these 90 days

- A mainnet deployment, or real assets
- A post-quantum validator in the product. It starts when QMS names a scheme with test vectors, and a verifier or precompile that was reviewed
- WalletConnect
- NFTs, staking and other positions in the move

## If something slips

The order stays: people first, then the audit, then features. Without a budget for an audit, Recovery V2 stays experimental on the testnet, and says so.
