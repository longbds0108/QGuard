# Guardian recovery: weaknesses and proposed fix

Status on 2026-12-24: **the deployed contracts still have both weaknesses.** The fix exists only as a separate prototype in [contracts/prototypes/recovery-v2](../contracts/prototypes/recovery-v2), with tests. It is not deployed and nobody independent has reviewed it. Adopting it is the owner's decision.

| Finding | Deployed contracts | Prototype |
|---|---|---|
| **High.** A stolen owner key can block recovery forever | Open | Solved, as long as only the owner key is stolen |
| **Medium.** A stolen owner key can hinder the guardians' freeze and replace all guardians at once | Open | Solved, with a two-day window in which somebody has to look |

## The problem

A thief with a copy of the owner key and the real owner look the same to the contract. On the deployed contracts that key can:

1. toggle the freeze, which voids guardian votes that are still waiting
2. replace all guardians at once
3. rotate the key, which voids open recoveries
4. cancel every recovery, even while guardians hold the account frozen

Points 1 to 3 end as soon as enough guardians have frozen the account. Point 4 never ends: the assets are safe but locked for good.

## Why owner and guardians alone cannot solve it

With two parties, one of them has the last word on a recovery.

- If it is the owner key, whoever steals that key blocks recovery forever.
- If it is the guardians, enough of them together take any account.

Delays, limits and extra rounds change how long this takes, not who wins. An account needs a third party that is neither the owner key nor a guardian.

## The six options

Each option is judged alone, with the owner's veto kept unless the option changes it.

| Option | Stolen owner key | Guardians collude | Denial of service | Veto key lost | Verdict |
|---|---|---|---|---|---|
| **Mandatory independent veto key**, the owner key has no veto | Cannot block a recovery | The veto key stops the takeover | A stolen veto key could block recovery, so it must be replaceable | Nobody can stop colluding guardians until it is replaced | **Use** |
| **Guardian change timelock** | Cannot swap the guardians at once, but still vetoes | Hostile guardians are warned as well | None by itself | No effect | **Use**, not enough alone |
| **Recovery quorum lock**: nobody can cancel once the threshold is reached | Cannot block a recovery | **They take any account** | None | No effect | Reject |
| **Delayed owner veto** | Blocks forever if the veto wins in the end | Take the account if the recovery wins in the end | Every round costs time | No effect | Reject: it only postpones the question of the last word |
| **Emergency freeze by guardian threshold** | Cannot spend after the freeze, but still vetoes | Can hold the account frozen | Hostile guardians can pause the account | No effect | **Use**, with a way out for the owner |
| **Protected recovery state**: a scheduled recovery freezes the account | Cannot spend, rotate or change policy during the delay, but still vetoes | No new power: the same guardians can freeze by vote | As above | No effect | **Use**, not enough alone |

## The chosen design: two of three

The account has three separate parties: the **owner key**, the **veto key** and the **guardians** at their threshold. Any two of them can replace the third, and none can take or hold the account alone.

| Rule | Why |
|---|---|
| Every account has a veto key. It differs from the owner key, the guardians and the account | Without it the account is back to two parties |
| Only the veto key can veto a recovery | The owner key could be the stolen one |
| A recovery that reaches the threshold freezes the account | The old key cannot act during the delay |
| Supporting a recovery is also a vote to freeze, and the owner key cannot void such votes | A thief who keeps rotating the key cannot stop the guardians |
| New guardians or a new veto key wait 2 days. A guardian freeze drops the change | Guardians have time to react to a thief |
| The veto key can object to such a change. Then time alone no longer applies it, but guardian votes still do | One watchful party stops a thief, and a stolen veto key cannot keep itself in place |
| Owner key and veto key together replace the guardians at once, also during a freeze | Hostile or lost guardians cannot hold the account |
| The threshold is lower than the number of guardians | One lost or unwilling guardian does not end recovery |
| Votes to freeze expire after 7 days | An old vote does not count years later |

The veto key sends its own transactions. It uses no owner nonce, so a thief cannot delay it.

### One party fails

| What happened | Who acts | Result |
|---|---|---|
| Owner key stolen | Guardians | Recovery succeeds after exactly one delay, whatever the thief does |
| Owner key lost | Guardians | Recovery succeeds after one delay |
| Guardians collude | Veto key vetoes, then owner and veto key replace them | The guardians neither take nor hold the account |
| Guardians lost | Owner and veto key | Replaced at once |
| Veto key stolen | Owner key and guardians | Replaced against its objection |
| Veto key lost | Owner key alone after 2 days, or with the guardians at once | Replaced |

### Two parties fail

No rule protects an account from this. Two of three is the point where the attacker looks like the rightful side.

| What happened | Result |
|---|---|
| Owner key **and** veto key stolen | The thief replaces the guardians and takes the assets |
| Owner key lost **and** veto key stolen | Recovery can be blocked forever; the assets stay locked |
| Guardians collude **and** the veto key is lost, stolen or unwatched | The guardians take the account after the delay |
| Owner key **and** veto key lost | Still recoverable, because the guardians are honest and nobody vetoes |

## The eight situations

| Situation | Deployed | Prototype | Test in `RecoveryV2.t.sol` |
|---|---|---|---|
| 1. Owner key stolen | Thief can hinder the freeze, then block recovery forever | Recovery succeeds after one delay | `testFuzz_stolenOwnerKeyCannotBlockRecovery`, `test_rotatingForeverDoesNotStopGuardians`, `test_ownerKeyHasNoVeto` |
| 2. One guardian compromised | Can do nothing alone | Same | `test_oneGuardianAloneChangesNothing` |
| 3. Guardians at the threshold collude | Can hold the account frozen | Owner and veto key replace them during the freeze | `testFuzz_hostileGuardiansCanNeitherTakeNorHoldTheAccount`, `test_aResetNeedsBothKeys` |
| 4. Owner objects to a hostile recovery | Owner key vetoes | Veto key vetoes | `test_vetoKeyStopsColludingGuardians` |
| 5. Guardians changed during a recovery | Voids the recovery at once | A scheduled recovery drops the change | `test_recoveryDropsAWaitingPolicyChange` |
| 6. Key rotated during a recovery | Voids the recovery | Not possible once the threshold is reached. Before that it voids the proposal, but not the votes to freeze | `test_reachingTheThresholdFreezes`, `test_rotationBeforeTheThresholdVoidsTheProposal` |
| 7. Recovery while frozen | Works | Same. The new key lifts the freeze | `test_lostOwnerAndVetoKeysAreRecovered` |
| 8. Owner and guardians act at the same time | The key can win by voiding votes | Votes survive every owner action | `test_ownerFreezeKeepsGuardianVotes`, `test_supportingARecoveryIsAVoteToFreeze` |

A stolen veto key is covered by `testFuzz_stolenVetoKeyCannotKeepItself`, `test_objectionStopsTheClockButNotTheGuardians` and `test_lostVetoKeyIsReplacedByTheOwnerAlone`. Tests named `test_limit_` show what the design does not prevent.

## How it was tested

- In three randomized tests the attacker acts before every honest step: a stolen owner key, a stolen veto key, and hostile guardians. Each ran 20,000 times.
- Four invariants ran over 60,000 random calls. After every sequence the honest guardians must still be able to recover the account.
- Removing or weakening a single rule must make a test fail. [scripts/mutation-check.py](../scripts/mutation-check.py) does this 41 times for the prototype.

Raw output: [recovery-prototype-check.txt](../evidence/security/recovery-prototype-check.txt). These tests were written by the same author as the code. They do not replace a review by somebody else.

## Cost

Gas on a local EVM, measured the same way as in the [benchmark](benchmark.md).

| Operation | Deployed | Prototype |
|---|---:|---:|
| Create account | 399,294 | 425,343 |
| Native transfer | 81,830 | 81,859 |
| Owner freeze | 77,353 | 77,381 |
| Rotate key | 73,446 | 76,140 |
| Propose recovery | 246,383 | 324,066, including a vote to freeze |
| Approve and schedule | 76,824 | 147,068, including the freeze |
| Execute recovery | 68,587 | 85,432 |
| Veto by the veto key | – | 42,442 |
| Schedule and apply new guardians | not measured | 238,415 and 129,523 |
| Owner and veto key replace the guardians | – | 162,456 |

**Size.** The account code is 24,428 bytes, 148 below the limit of 24,576. With the optimizer set to 200 runs instead of 10,000 it is 21,027 bytes, at a higher price per call. Any further feature needs that change or a split into two contracts.

## What remains even then

- A thief who acts before the guardians freeze can take everything. No recovery rule changes that.
- If nobody looks for 2 days, a thief with the owner key can replace the guardians and the veto key. The app has to show a waiting change clearly, and guardians and the holder of the veto key need to be told.
- The contract compares addresses only. An owner key and a veto key on one device, or from one seed phrase, look separate and are stolen together.
- A second key is a burden. Some owners will keep it badly, and the design is only as good as that key's storage.
- Colluding guardians can pause the account until the owner and the veto key act together.
- The shortest recovery delay is 10 minutes, chosen for the testnet. It is too short for real value, because the veto key must have time to act.

## Existing accounts

Accounts cannot be upgraded, by design. Adopting this means a new factory with new addresses. Existing accounts keep today's rules, and an owner who wants the new ones creates a new account and moves the assets.

## Decisions needed

1. Adopt this design in the official contracts? It needs an independent review, a new deployment and new account addresses.
2. Is a mandatory second key acceptable for users? Making it optional brings the High finding back for every account without one.
3. Is 2 days right for policy changes, and what should the shortest recovery delay be? 24 to 48 hours is the suggestion for real value.
4. Lower the optimizer setting, or accept 148 bytes of room?
