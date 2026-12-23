# Guardian recovery: weaknesses and proposed fix

Status: **proposal**. The contracts on QMS Testnet are unchanged. The design is built and tested only as a separate copy in [contracts/prototypes/recovery-v2](../contracts/prototypes/recovery-v2). It has not been audited.

## The problem

A thief with a copy of the owner key and the real owner look the same to the contract. Today that key can:

1. toggle the freeze, which voids guardian votes that are still waiting
2. replace all guardians at once
3. rotate the key, which voids open recoveries
4. cancel every recovery, even while guardians hold the account frozen

Points 1 to 3 end as soon as enough guardians have frozen the account. Point 4 never ends: the assets are safe but locked for good.

Removing the owner's veto would fix point 4 and create something worse. Guardians who work together could then take any account by waiting out the delay.

## Proposed design

| Rule | What it changes |
|---|---|
| **Separate veto key** (optional) | An account can name another address, ideally a hardware wallet kept offline, that holds the veto instead of the owner key. A stolen owner key can then no longer block recovery, and the owner can still stop hostile guardians |
| **Policy changes wait 2 days** | New guardians or a new veto key take effect after a delay. A guardian freeze drops the change |
| **The owner key cannot void freeze votes** | Its own freeze and unfreeze no longer reset votes to freeze |
| **Votes expire after 7 days** | An old vote no longer counts |
| **A recovery that reaches the threshold freezes the account** | The key cannot spend, rotate or change policy during the delay |

Without a veto key, the owner key keeps its veto exactly as today. Nobody loses it by default.

The veto key sends its own transaction. It uses no owner nonce, so a thief cannot delay a veto by using up nonces.

## The eight situations

| Situation | Today | Proposed | Test in `RecoveryV2.t.sol` |
|---|---|---|---|
| 1. Owner key stolen | Thief can hinder the freeze, then block recovery forever | Thief cannot stop a freeze. With a veto key, recovery succeeds. Without one, still blocked | `testFuzz_ownerKeyCannotStopAGuardianFreeze`, `test_stolenKeyCannotStopRecovery`, `test_limit_withoutAVetoKeyTheThiefCanStillBlock` |
| 2. One guardian compromised | Can do nothing alone | Same. Replacing them takes 2 days | `test_oneGuardianAloneChangesNothing` |
| 3. Guardians at the threshold collude | Can freeze and start a recovery | Same, and they can also stop the owner from replacing them | `test_limit_colludingGuardiansCanHoldTheAccount` |
| 4. Owner objects to a hostile recovery | Owner key vetoes | Veto key, or owner key if none is set | `test_vetoKeyStopsColludingGuardians`, `test_ownerKeepsTheVetoIfNoOtherKeyIsSet` |
| 5. Guardians changed during a recovery | Voids the recovery at once | A scheduled recovery drops the change | `test_recoveryDropsAWaitingPolicyChange` |
| 6. Key rotated during a recovery | Voids the recovery | Not possible once the threshold is reached. Before that it still voids the proposal | `test_reachingTheThresholdFreezes`, `test_rotationBeforeTheThresholdVoidsTheProposal` |
| 7. Recovery while frozen | Works | Same. The new key lifts the freeze | `test_stolenKeyCannotStopRecovery` |
| 8. Owner and guardians act at the same time | The key can win by voiding votes | Votes survive every owner action | `testFuzz_ownerKeyCannotStopAGuardianFreeze`, `test_ownerFreezeKeepsGuardianVotes` |

Invariants run random sequences of a thief, three guardians and a veto key against these rules.

## Options compared

| Option | Security | Getting an account back | Denial of service | Decision |
|---|---|---|---|---|
| Delay for guardian changes, including removals | Guardians have time to react to a thief | Better | Hostile guardians have time to react too | Use |
| Protect a scheduled recovery by freezing | Closes the rotation and policy routes | Better | None new: the same guardians can freeze by vote | Use |
| Votes the owner key cannot void, with expiry | Closes the race | Better | None | Use |
| Guardian set versions | Already in place | – | – | Keep |
| Separate veto key | Tells owner and thief apart | Much better | Losing it removes the veto until it is replaced | Use, optional |
| Remove the owner veto | Guardians can take any account | Best | – | Reject |
| Limit the number of vetoes | Same as removing it, only slower | Better | – | Reject |
| All guardians together override a veto | Unanimous guardians can take the account | Better | – | Reject |
| One guardian can freeze for a short time | A thief usually spends at once, so it rarely helps | – | Any one guardian can pause the account | Reject |

## Cost

Gas on a local EVM, measured the same way as in the [benchmark](benchmark.md).

| Operation | Today | Proposed |
|---|---:|---:|
| Create account | 399,294 | 423,920 |
| Native transfer | 81,830 | 81,852 |
| Owner freeze | 77,353 | 77,343 |
| Rotate key | 73,446 | 73,480 |
| Propose recovery | 246,383 | 246,350 |
| Approve and schedule | 76,824 | 113,027, including the freeze |
| Execute recovery | 68,587 | 85,457 |
| Schedule and apply new guardians | not measured | 214,417 and 123,167 |
| Veto by the veto key | – | 42,558 |

The account code is about 22.8 KB of the 24.6 KB limit, so there is little room for more features.

## Existing accounts

Accounts cannot be upgraded, by design. Adopting this means a new factory with new addresses. Existing accounts keep working under today's rules, and an owner who wants the new rules creates a new account and moves assets to it.

## What remains even then

- A thief who acts before the guardians can take everything. No recovery rule changes that.
- Without a separate veto key, a thief can still block recovery forever.
- If the owner key and the veto key are both stolen, recovery can be blocked forever. If both are lost, colluding guardians meet no veto.
- Colluding guardians can hold the account frozen, and get 2 days to do it before an owner can replace them. An owner who distrusts the guardians should move the assets out first.
- After a false alarm, guardians must vote to unfreeze.
- Guardians must watch the account. A delay helps only if somebody notices.

## Decision needed

1. Adopt this design in the official contracts? It needs a new deployment and new account addresses.
2. Should the app strongly recommend a separate veto key, or only offer it?
3. Is 2 days right for policy changes?
