# Guardian recovery: weaknesses and proposed fix

Status on 2026-12-24, V0.4: **the deployed contracts still have one High and two Medium weaknesses.** The fix is a prototype in [contracts/prototypes/recovery-v2](../contracts/prototypes/recovery-v2), with pages in the [app](recovery-v2-integration.md). It is not deployed, and nobody independent has reviewed it.

This page explains the choice. The details are in the [material for an audit](audit/recovery-v2/README.md).

| Finding | Deployed contracts | V0.2 draft | Recovery V2 |
|---|---|---|---|
| **High.** A stolen owner key blocks recovery for ever | Open | Solved | Solved |
| **High.** A stolen owner key takes over guardians and veto key after 48 hours | Can replace the guardians at once | **Had this problem** | Solved |
| **High.** Guardians alone take the account if the veto key does not look | By design | **Had this problem** | Solved. An owner can allow it after 30 days or more of silence; off by default |
| **Medium.** The owner key hinders the guardians' freeze and replaces all guardians | Open | Solved in part | Solved |
| **Medium.** Two of four guardians undo what the other two decide | Open for such settings | **Had this problem** | Solved |

"Solved" holds while one of the three parties is compromised. Nothing holds against two.

## The problem

A thief with a copy of the owner key and the real owner look the same to the contract. On the deployed contracts that key can:

1. toggle the freeze, which voids guardian votes that are still waiting
2. replace all guardians at once
3. rotate the key, which voids open recoveries
4. cancel every recovery, even while guardians hold the account frozen

Points 1 to 3 end as soon as enough guardians have frozen the account. Point 4 never ends: the assets are safe but locked for good.

## Why owner and guardians alone cannot solve it

With two parties, one of them has the last word on a recovery.

- If it is the owner key, whoever steals that key blocks recovery for ever.
- If it is the guardians, enough of them together take any account.

Delays change how long this takes, not who wins. An account needs a third party that is neither the owner key nor a guardian: a **veto key**.

## What was wrong with the V0.2 draft

The draft had the third party, but let time stand in for it:

- The owner key could change guardians and veto key by waiting 48 hours. The veto key had to object to stop it.
- Guardians could recover alone after the delay. The veto key had to refuse to stop it.

Both rules read silence as agreement. A key that is kept safely is silent. So a thief needed one key and two days in which nobody looked, and the draft called that solved "with a two-day window". It was not.

The reason for the rules was a lost veto key: without them, nobody can replace it alone. But a contract cannot tell a lost key from a quiet one. Whatever helps the owner in the first case helps the thief in the second.

## The design: two of three, both acting

**Replacing one party takes the active agreement of the other two.**

| To replace | Needed | Time |
|---|---|---|
| Owner key | Guardians at the threshold **and** the veto key confirms | `recoveryDelay` |
| Guardians | Owner key **and** veto key | At once |
| Veto key | Owner key **and** guardians at the threshold | At once |

| Further rule | Why |
|---|---|
| Reaching the threshold for a recovery freezes the account, and supporting one is a vote to freeze | The old key cannot act during the delay, and cannot keep guardians from getting there |
| Policy changes work during any freeze, and use no nonce | Hostile guardians or a copied key cannot keep the others from repairing the account |
| The threshold is a majority and less than all | No two quorums at once; one lost guardian does not end recovery |
| Owner key, veto key and guardians are different addresses | One theft must not count twice |
| Freeze votes end after 7 days | An old vote does not count years later |

**One exception, chosen when the account is created.** If both keys are lost, guardians alone can recover after `lossRecoveryDelay`, 30 to 180 days, in which neither key did anything. With `lossRecoveryDelay = 0` there is no exception.

### What was considered and rejected

| Option | Why not |
|---|---|
| Keep the 48 hours, make them 7 or 30 days | A thief waits. It moves the problem. |
| Keep them, and let guardians object too | Better, but silence still decides |
| Let the owner key replace a lost veto key alone | Is the finding itself |
| Drop the exception for two lost keys | Right for some owners, a locked account for others. So it can be turned off. |
| Nobody can cancel once the threshold is reached | Guardians take any account |
| A fourth party | Every further key is one more to lose. Two of three is the smallest set in which no party decides alone. |

## The price

- **A lost veto key needs the guardians.** The owner cannot replace it alone any more.
- **A recovery needs the veto key.** If it is lost and a thief has rotated the owner key, the account is locked. The draft would have recovered here, for the same reason that it let guardians in alone.
- **A second key is a burden.** Some owners will keep it badly.
- A thief who acts before the guardians freeze can still take everything.
- Colluding guardians can pause the account until owner and veto key act together.
- The shortest recovery delay is 10 minutes, chosen for the testnet.

All situations with one and two compromised parties: [threat model](audit/recovery-v2/threat-model.md). Gas and size: [contract size](audit/recovery-v2/contract-size.md). Tests: [results](audit/recovery-v2/test-results.md).

## Existing accounts

Accounts cannot be upgraded, by design. Adopting this means a new factory, new addresses, and moving the assets: [from version 1 to version 2](migration-v1-v2.md). Existing accounts keep today's rules.

What owners of deployed accounts can do today: use three guardians with a threshold of two, keep the owner key out of the guardian set, and agree with the guardians that they freeze first and quickly.

## Decisions

Made by the owner of the project on 2026-12-24:

| Question | Decision |
|---|---|
| Adopt this design? | Yes, as the next architecture. **Not deployed yet**: that needs an approval of its own |
| Is a separate veto key mandatory? | Yes |
| May the owner key alone change the security settings? | No |
| Guardians alone, when both keys are lost | **Off by default.** A person can turn it on when creating the account, with 90 days suggested |
| Recovery delay | 10 minutes on the testnet. 48 hours is suggested for a mainnet, which is not planned |

Still open:

1. **Deployment on QMS Testnet**, with the [remaining risks](security-review-v0.4.md#what-remains). See [readiness](deployment-readiness.md).
2. **Guardians alone can be chosen only when the account is created.** Turning it on or off later needs a new function in the contract, which two parties would have to call. That changes the code to audit, so it should be decided before an audit.
3. **No delay for a policy change by two parties.** A delay would give the third party time to notice, but also keep an owner from quickly removing hostile guardians.
4. **An independent audit**, and its budget.
