# Findings and remediation

Found by the project itself. High can cost an owner the assets or lock them for good. Medium removes a protection somebody relies on. Low needs a second mistake.

| ID | Severity | Where | Problem | Recovery V2 | Deployed contracts |
|---|---|---|---|---|---|
| [F-1](#f-1) | High | Deployed | A stolen owner key cancels every recovery, for ever | Solved | **Open** |
| [F-2](#f-2) | Medium | Deployed | The owner key voids freeze votes and replaces all guardians at once | Solved | **Open** |
| [F-3](#f-3) | High | V0.2 draft | A stolen owner key takes over guardians and veto key after 48 hours | Solved | Not affected: F-2 is worse |
| [F-4](#f-4) | High | V0.2 draft | Guardians alone take the account after the delay if the veto key does not look | Solved, one exception | By design: guardians at the threshold are trusted |
| [F-5](#f-5) | Medium | Deployed, draft | Two of four guardians undo what the other two decide | Solved | **Open** for such settings |
| [F-6](#f-6) | Medium | V0.2 draft | A copied owner key keeps the rightful owner from changing the policy | Solved | – |
| [F-7](#f-7) | Low | Deployed, draft | The owner key may also be a guardian | Solved | **Open**, the app warns |
| [F-8](#f-8) | Medium | V0.3 prototype | With the path for lost keys on, guardians alone take an account that is in daily use | Solved in V0.4 | Not affected |
| [F-9](#f-9) | Low | V0.3 prototype | A confirmation that comes too late is recorded | Solved in V0.4 | Not affected |

"Solved" means: in the prototype, in the project's own tests, while only one party is compromised. The deployed contracts cannot be changed. **Their High and Medium findings stay open until owners can move to a new version.**

Each finding has a test in [Findings.t.sol](../../../contracts/test/prototype/Findings.t.sol). Those named `deployed` or `draft` pass because the weakness is there. F-8 and F-9 are in [AdversarialV2.t.sol](../../../contracts/test/prototype/AdversarialV2.t.sol).

## F-1

**A stolen owner key cancels every recovery.** `cancelRecovery` needs only the owner's signature and works in a guardian freeze. The contract cannot tell the thief from the owner, so the assets stay locked.

- **Shown by:** `test_F1_deployed_stolenOwnerKeyBlocksRecoveryForever`
- **Fix:** the owner key has no say in a recovery. The veto key and the guardians have.
- **Regression:** `testFuzz_stolenOwnerKeyCannotBlockRecovery`, `test_ownerKeyHasNoSayInARecovery`, `test_exhaustive_ownerKey`

## F-2

**The owner key disarms the guardians.** Before they reach the threshold, it can toggle the freeze to void their votes, or replace all of them.

- **Shown by:** `test_F2_deployed_ownerKeyReplacesGuardiansAtOnce`
- **Fix:** votes to freeze have a round of their own that the owner key does not move. Guardians change only with a second party.
- **Regression:** `test_ownerFreezeKeepsGuardianVotes`, `testFuzz_ownerKeyAloneNeverChangesThePolicy`, `test_rotatingForeverDoesNotStopGuardians`

## F-3

**The draft gave a stolen owner key everything after 48 hours.** The owner key scheduled new guardians and a new veto key, and `applyPolicyChange` let anyone apply them once two days had passed without an objection.

**Cause.** The delay turned silence into the second party's agreement. A veto key kept in a safe, which is where it belongs, is silent most of the time. The path existed so that an owner could replace a *lost* veto key without help. But "lost" and "not looking" are the same to a contract, so the path had to go.

- **Shown by:** `test_F3_draft_ownerKeyAloneTakesOverAfter48Hours`
- **Fix:** `schedulePolicyChange`, `applyPolicyChange`, `objectToPolicyChange` and `resetGuardians` are gone. `approvePolicyChange` is the only path and always needs a second party that acts.
- **Price:** an owner who lost the veto key needs the guardians to replace it.
- **Regression:** `testFuzz_ownerKeyAloneNeverChangesThePolicy`, `test_exhaustive_ownerKey`

## F-4

**The draft let guardians act alone.** A recovery ran after the delay unless the veto key objected. With the shortest delay, that is ten minutes to notice.

- **Shown by:** `test_F4_draft_guardiansAloneTakeOverInTenMinutes`
- **Fix:** the veto key has to confirm. Doing nothing no longer lets a recovery through.
- **Exception:** the path for two lost keys, after 30 to 180 days without a sign of life. One sign of life from either key postpones it, for all proposals. An account created with `lossRecoveryDelay = 0` does not have it.
- **Regression:** `testFuzz_hostileGuardiansCanNeitherTakeNorHoldTheAccount`, `testFuzz_oneSignOfLifeStopsGuardiansAlone`, `test_exhaustive_guardians`, `test_exhaustive_guardiansWithoutTheLossPath`

## F-5

**Two quorums in one set.** With four guardians and a threshold of two, one pair freezes and the other unfreezes, or one proposes and the other withdraws. Two hostile guardians can so keep two honest ones from ever freezing a stolen account.

- **Shown by:** `test_F5_deployed_twoOfFourGuardiansUndoTheOtherTwo`, `test_F5_draft_twoOfFourGuardiansUndoTheOtherTwo`
- **Fix:** the threshold must be more than half of the guardians, and less than all.
- **For deployed accounts:** three guardians with a threshold of two do not have the problem. Owners of others can change their set today.
- **Regression:** `test_F5_fixed_aMinorityUndoesNothing`, `test_thresholdIsAMajorityAndNeverEverybody`

## F-6

**A copied owner key obstructs the rightful owner.** Policy changes used the account's nonce, and only one could wait at a time. A thief could use up the nonce, or put another change in place of the one that guardians were voting on.

- **Shown by:** `test_F6_draft_copiedOwnerKeyObstructsTheRightfulOwner`
- **Fix:** the signed change names the policy version it replaces instead of a nonce. Any number of changes can collect votes side by side.
- **Price:** a signed change stays usable until its deadline, a rotation, a recovery or another change. Owners should sign short deadlines.
- **Limit:** a thief who *rotates* the key becomes the only owner. Then guardians and veto key recover.
- **Regression:** `test_F6_fixed_copiedOwnerKeyCannotObstruct`, `test_copiedOwnerKeyAndLostVetoKeyAreRepaired`, `test_votesForDifferentChangesDoNotAddUp`

## F-7

**One address could hold two parts.** If the owner key is a guardian too, its theft also yields a vote.

- **Shown by:** `test_F7_draft_ownerKeyMayBeAGuardian`
- **Fix:** owner key, veto key and guardians have to be different addresses, checked at creation, rotation, recovery and policy change.
- **Limit:** only addresses can be compared. Two keys on one device look separate.
- **Regression:** `test_noAddressActsForTwoParties`

## F-8

**An owner who used the account every day could count as lost.** Only the message `signOfLife` moved the clock of `lossRecoveryDelay`. Payments, a freeze or a rotation did not. Guardians at the threshold could agree on a new key, lift the freeze again so that nothing looked wrong, and run the recovery after 30 to 180 days.

- **Needs:** the path for lost keys turned on, a hostile quorum, and an owner who does not look at open recoveries.
- **Shown by:** `test_F8_anOwnerWhoUsesTheAccountIsNotLost`, which failed before the fix ([output](../../../evidence/v0.4/adversarial-before.txt))
- **Fix:** every message that uses the owner's nonce is a sign of life, and so is a refusal by the veto key. A confirmation is not: it agrees with the guardians, and must not make them wait.
- **Price:** a transfer costs 87,365 gas instead of 82,182. An account without the path writes nothing extra.
- **Remains:** an owner who does nothing at all for the whole time. The path is off unless the owner turns it on.
- **Regression:** `test_F8_everyOwnerMessageIsASignOfLife`, `test_F8_refusingOneProposalPostponesTheOthers`, `testFuzz_confirmingNeverPostpones`, `test_aSignOfLifeCannotBeForged`

## F-9

**A confirmation could be recorded although the recovery could never run.** If less than `recoveryDelay` was left before the proposal expired, `confirmRecovery` succeeded and announced a time after the expiry. People would have waited for nothing.

- **Shown by:** `test_F9_aConfirmationThatComesTooLateIsRefused`, which failed before the fix
- **Fix:** it reverts with `InvalidExpiry`. The guardians propose again.

## Weaknesses in the tests

Eighteen rules of the prototype could at first be removed without a failing test, all of them rules it shares with the deployed account. [AccountV2.t.sol](../../../contracts/test/prototype/AccountV2.t.sol) was added for them. The code was right in every case.
