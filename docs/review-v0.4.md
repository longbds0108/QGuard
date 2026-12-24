# Review of V0.4

State on 2026-12-24, branch `v0.4`. **This is the project's own review, not an independent audit.** It continues the [review of V0.3](review-v0.3.md).

No contract was deployed, no transaction was sent to QMS Testnet, and the SDK was not published. The contracts on QMS Testnet and their addresses are unchanged.

## What changed

| Area | Result | State |
|---|---|---|
| Recovery V2, review | [Compared with OWASP SCSVS and SCSTG](security-review-v0.4.md), 19 new attack tests, two new findings | Fixed in the prototype. NOT AUDITED |
| Recovery V2, app | [Six pages](recovery-v2-integration.md): security, creation, keys and guardians, recovery, freeze, move | EXPERIMENTAL. Sending is off on the public site |
| Move from version 1 | [Wizard of twelve steps](migration-v1-v2.md) that survives a reload and a silent wallet | EXPERIMENTAL |
| SDK | [Client for version 2 accounts](sdk-integration.md#version-2-client), 0.4.0-alpha.0. Version 1 methods are unchanged | Alpha, not published |
| Deployment | [Scripts, rehearsal, rollback](deployment-readiness.md) | Ready. BLOCKED until approved |
| Audit | [Scope with a frozen commit](audit-scope.md) | Ready to hand over |
| Post-quantum | [Support by QMS checked again](post-quantum-research.md#checked-again-for-v04) | No change. Research only |
| Builder Program | [Readiness](builders-program-readiness.md), [roadmap](roadmap-90-days.md) | Team and users are missing |

## New problems

| ID | Severity | Problem | State |
|---|---|---|---|
| [F-8](audit/recovery-v2/findings.md#f-8) | Medium | In the prototype, guardians alone could take an account in daily use, if the path for lost keys was on | Fixed in the prototype |
| [F-9](audit/recovery-v2/findings.md#f-9) | Low | In the prototype, a confirmation that came too late was recorded | Fixed in the prototype |
| – | Low | In the new move page, a reload after a second plan showed the first, overtaken plan as not complete | Fixed before release, with a browser test |

Neither F-8 nor F-9 is in a deployed contract.

## Open

| Severity | Problem | Where |
|---|---|---|
| High | A stolen owner key blocks recovery for ever | Deployed contracts |
| Medium | A stolen owner key voids freeze votes and replaces guardians before they reach the threshold | Deployed contracts |
| Medium | Two of four guardians undo what the other two decide | Deployed contracts, only with a threshold of half the guardians |
| Low | The owner key may also be a guardian | Deployed contracts. The app warns. |
| Low | Guardians could take an account with a post-quantum key back to ECDSA | Deployed contracts and prototype. No such account exists. |
| Low | Two of the three RPC endpoints have the same operator | QMS publishes no other one |

They end only when owners can move to Recovery V2. What stays in Recovery V2 itself: [list](security-review-v0.4.md#what-remains).

## Tests

**The full run is not finished.** This page gets the final table when it is. Until then:

| Check | State on 2026-12-24 |
|---|---|
| Tests of the prototype, on commit `5db8320` | PASSED, 107 of 107. Fuzz tests with 20,000 runs each, state machine and exhaustive search PASSED too |
| Contract, app and SDK tests together, on the last commit | NOT TESTED as one run yet. Each part passed while it was built |
| Mutations of Recovery V2 and of the SDK | Running |
| Browser tests of the new pages | PASSED in Chromium, before the last small text changes. Firefox and WebKit: NOT TESTED yet |
| Older browser tests with the new pages in the app | NOT TESTED yet |
| Rehearsal on a copy of QMS Testnet | PASSED, [16 of 16 checks](../evidence/v0.4/rehearsal-fork.json) |
| Secrets, `npm audit`, OSV-Scanner | PASSED, nothing found |

## What was not tested

| | State |
|---|---|
| Recovery V2 on QMS Testnet | NOT TESTED. Only on a [copy](deployment-readiness.md#rehearsal) |
| Real wallets, Safari, real phones | NOT TESTED, see the [plan](real-wallet-testing.md) |
| Source verification of version 2 on QMSScan | NOT TESTED |
| Independent review | NOT AUDITED |
