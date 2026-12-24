# Threat model of Recovery V2

**Protected:** the assets in an account, control over its key, and the owner's ability to get that control back.

**Attacker:** holds one or more of the three parties for as long as they want, can send transactions between any two steps of the honest side, and can pay for them. Cannot break ECDSA or Keccak-256, and cannot stop QMS from including transactions for ever.

**Goal:** one compromised party can neither replace nor disable the other two, and the other two can always replace it.

## One party compromised

| Party | What the attacker can do | What ends it | Tests |
|---|---|---|---|
| **Owner key stolen** | Spend, until guardians freeze. Rotate the key. Freeze. Nothing about guardians or veto key. | Quorum freezes. Quorum and veto key install a new key after one delay, whatever the thief does. | `testFuzz_stolenOwnerKeyCannotBlockRecovery`, `test_exhaustive_ownerKey` |
| **Veto key stolen** | Refuse every recovery. Delay the path for lost keys. Apply a change only if the owner signed it. | Owner and quorum replace it at once. It has no say in that. | `testFuzz_stolenVetoKeyCannotKeepItself`, `test_exhaustive_vetoKey`, `test_vetoKeyAloneCannotRecover` |
| **Quorum of guardians hostile** | Freeze the account. Propose. | Owner and veto key replace them at once, which also turns the freeze into one the owner can lift | `testFuzz_hostileGuardiansCanNeitherTakeNorHoldTheAccount`, `test_exhaustive_guardians` |
| **Fewer guardians than the threshold hostile** | Open proposals that go nowhere | Nothing needed | `test_oneGuardianAloneChangesNothing`, `test_F5_fixed_aMinorityUndoesNothing` |

**The thief may spend before the freeze.** No recovery rule changes that: `test_limit_thiefCanSpendBeforeTheFreeze`.

## One party lost

| Lost | Way back | Time |
|---|---|---|
| Owner key | Quorum and veto key | `recoveryDelay` |
| Veto key | Owner and quorum | At once |
| Quorum | Owner and veto key | At once |

## Two parties

An account cannot tell two compromised parties from two honest ones. This is the limit of any two-of-three design, not a finding.

| Situation | Result | Test |
|---|---|---|
| Owner and veto key **stolen** | The thief controls the account | `test_limit_stolenOwnerAndVetoKeysTogetherWin` |
| Quorum hostile and veto key **stolen** | They take the account after the delay | `test_limit_guardiansAndVetoKeyTogetherTakeTheAccount` |
| Owner key **stolen**, quorum hostile | They replace the veto key and control the account | Follows from the policy change by owner and quorum |
| Owner and veto key **lost** | Quorum recovers after 30 to 180 days. With that path turned off: locked | `test_lostOwnerAndVetoKeysAreRecoveredByGuardiansAlone`, `test_limit_withoutTheLossPathTwoLostKeysLockTheAccount` |
| Owner key **lost**, veto key **stolen** | Locked: the veto key refuses every recovery and keeps showing life | `test_limit_stolenVetoKeyBlocksRecoveryOfALostOwnerKey` |
| Owner key **copied**, veto key **lost** | The owner still has the key: owner and quorum name a new veto key | `test_copiedOwnerKeyAndLostVetoKeyAreRepaired` |
| Owner key stolen **and rotated**, veto key **lost** | Locked while the thief keeps showing life. The V0.2 draft would have recovered here. | `test_limit_rotatedOwnerKeyAndLostVetoKeyLockTheAccount` |
| Quorum **lost**, one key lost or stolen | Locked, or controlled by nobody new | Follows from the matrix |

The two "locked" rows are the price of F-3 and F-4. Rules that recover without the veto key also let guardians take over without it.

## By kind of attack

| Attack | Defence | Test |
|---|---|---|
| **Guardian collusion** | They need the veto key. Alone only if the owner turned that path on, and only after 30 days or more in which neither key did anything | `test_limit_guardiansTakeTheAccountIfNobodyShowsLife`, `test_F8_anOwnerWhoUsesTheAccountIsNotLost`, `test_accountWithoutTheLossPathNeverLetsGuardiansActAlone` |
| **Recovery denial of service** by the owner key: rotating, freezing, using up nonces, showing life | Supporting a recovery is also a vote to freeze, and those votes survive everything the owner key does. After the freeze it cannot rotate. A sign of life does not affect a confirmed recovery. | `test_rotatingForeverDoesNotStopGuardians`, `test_supportingARecoveryIsAVoteToFreeze` |
| … by a guardian who opens many proposals | Proposals are independent; a call handles one | `test_oneGuardianAloneChangesNothing`, `test_manyProposalsDoNotMakeARecoveryDearer` |
| … by a key with a huge configuration that is dear to replace | Writing it costs more than three times what clearing it does | `test_aHugeKeyConfigurationDoesNotStopRecovery` |
| … by a guardian who does not take part | The threshold is less than all | `test_thresholdIsAMajorityAndNeverEverybody` |
| … by a hostile validator that reverts or burns gas | No recovery step asks the current validator | `testFuzz_aHostileValidatorCannotBlockRecovery` |
| **Malicious configuration change** | Two parties, and the signature covers every field and the version of the policy it replaces | `test_policySignatureCoversEveryField`, `test_policySignatureEndsWithTheKey` |
| … by a pending change that is applied later | Any applied change, rotation or recovery voids it | `test_votesForDifferentChangesDoNotAddUp`, `test_hostileGuardiansCannotUseTheChangeThatRemovesThem` |
| **Recovery cancellation** | Only the veto key, or a quorum. Not the owner key. | `test_ownerKeyHasNoSayInARecovery`, `test_vetoAfterConfirmingEndsTheProposal` |
| **Pending recovery manipulation**: another key slipped in, approvals reused | The ID covers the new key, policy version, epoch and expiry. Votes and confirmation belong to one ID. | `test_agreementDoesNotCarryOver`, `test_executingOneRecoveryVoidsTheOthers` |
| **Emergency freeze bypass** | Every path that spends or signs checks the freeze. The owner key cannot lift a guardian freeze. The account cannot call itself. | `test_nothingTheOwnerKeyDoesLiftsAGuardianFreeze`, `test_matrix_guardianFreeze`, `test_messagesAreValidForOneEpochAndNotWhileFrozen` |
| **Time**: old votes, repeated confirmation, boundaries | Freeze votes last 7 days. Confirming or approving again does not move the clock. Limits are tested one second before and after. | `test_oldVotesExpire`, `test_repeatingAnAgreementDoesNotMoveTheClock`, `test_delayBoundaries`, `test_expiryLimits` |
| **Authentication downgrade** to a weaker validator | Any validator but the built-in one needs the owner's approval of its exact code, and two days, in the same key epoch | `test_anotherValidatorWaitsTwoDaysAndKeepsItsCode`, `test_recoveryInstallsOnlyApprovedCode` |
| … from a post-quantum key back to ECDSA | **Not prevented.** Quorum and veto key may install an ECDSA key. | `test_limit_ecdsaPartiesUndoAHybridKey` in [research/pq](../../../research/pq/test/Compare.t.sol) |
| **Replay** on another account, chain, version or deployment | EIP-712 domain with version "2", `instanceId`, nonce, epoch, deadline | `test_signaturesBelongToOneAccount`, `test_domain` |
| **One person holds two parts** | Refused when it is the same address | `test_noAddressActsForTwoParties` |

## People

Rules in a contract cannot replace these:

- The veto key has to be kept apart from the owner key: other device, other seed phrase, other place.
- Someone has to notice a theft and tell the guardians. Until they freeze, the thief can spend.
- With the path for lost keys turned on, one of the two keys has to do something at least once per `lossRecoveryDelay`. Using the account is enough. For a savings account that nobody touches, somebody has to remember it.
- Guardians and the holder of the veto key have to check the new key's address with the owner, over a channel the thief does not control.
