# Security review of Recovery V2, V0.4

State on 2026-12-24, branch `v0.4`. **Written by the author of the code. Recovery V2 is NOT AUDITED, is a prototype, and is not deployed.** Where this page says "fixed", it means in the prototype, shown by a test on a local EVM.

The contracts on QMS Testnet were not changed. Their open findings are in the [list of findings](audit/recovery-v2/findings.md).

## Method

1. The [OWASP SCSVS](https://scs.owasp.org/SCSVS/) controls and the [OWASP SCSTG](https://scs.owasp.org/SCSTG/) tests as published on 2026-12-24 were read one by one and compared with the code. Those pages are marked as last updated on August 19, 2026.
2. For each topic in the [table below](#topics) an attack was written before looking at the existing tests. They are in [AdversarialV2.t.sol](../contracts/test/prototype/AdversarialV2.t.sol), 19 tests. The [first run](../evidence/v0.4/adversarial-before.txt), before any fix, is kept: 13 passed, 6 failed. Four of the failures were F-8 and F-9. One showed that an account without the path for lost keys still paid for its clock; it no longer does. The last was a mistake in the test: it asked for the same gas within 5%, but the crowded account was *cheaper*, because its storage had been read before. The test now asks that it is not dearer.
3. Each rule was then removed or weakened to see whether a test notices ([mutations](audit/recovery-v2/test-results.md#mutations)).
4. The app and the SDK were read for the same questions, because they decide what people sign.

OWASP does not certify anything, and this page does not claim conformity with a level.

## New findings

| ID | Severity | Problem | Prototype | Deployed contracts |
|---|---|---|---|---|
| [F-8](audit/recovery-v2/findings.md#f-8) | Medium | With the path for lost keys on, guardians alone could take an account whose owner used it every day | Fixed, tested | Not affected: the path does not exist there |
| [F-9](audit/recovery-v2/findings.md#f-9) | Low | A confirmation that came too late was recorded, with a time at which nothing could happen | Fixed, tested | Not affected |

**F-8 in short.** The clock for "both keys are lost" was only stopped by a special message, `signOfLife`. An owner who sent payments every day but did not know about that message counted as lost. Guardians could agree, lift the freeze again so that nothing looked wrong, wait, and take the account. Now every message signed by the owner key, and a refusal by the veto key, counts too.

The path is off by default since V0.4. An account without it was never affected.

## Topics

| Topic | Result | Evidence |
|---|---|---|
| Authorization, privilege escalation | No way found for one party to do another's part | `test_matrix_*`, 1,836 combinations; `test_exhaustive_*` |
| Signature replay | Each signature works once | `test_noOwnerSignatureWorksOnAnotherChainOrTwice` |
| Cross-chain replay | Refused for all six kinds of owner message tried | Same test, with another chain ID |
| Nonce management | One counter, used up before the call. A policy change has none on purpose and is bound to the policy version | `test_policyChangeCannotBeHijacked`, [F-6](audit/recovery-v2/findings.md#f-6) |
| Reentrancy | Every function that changes state is locked. A called contract that is itself a guardian or the veto key got nowhere with 11 functions | `test_noFunctionCanBeEnteredFromACall` |
| Race condition | A veto and an execution in the same block: the first decides, the second is refused | `test_raceBetweenVetoAndExecution` |
| Front-running | Creating an account first creates exactly the same account. A copied policy change can neither be altered nor sent by a stranger | `test_creatingAnAccountFirstChangesNothing`, `test_policyChangeCannotBeHijacked` |
| Guardian collusion | Needs the veto key. Alone only on the optional path | F-8, `test_exhaustive_guardians` |
| Malicious owner key | Cannot change the other two parties or stop a recovery | `test_exhaustive_ownerKey` |
| Malicious veto key | Can refuse recoveries until owner and guardians replace it | `test_exhaustive_vetoKey` |
| Guardian threshold | A majority, and less than all, for every size from 3 to 7 | `test_noTwoSeparateQuorums` |
| Recovery cancellation | Veto key, or guardians at the threshold. Not the owner key | `test_ownerKeyHasNoSayInARecovery` |
| Freeze, unfreeze | The owner key cannot lift a guardian freeze. A new owner can, after a recovery | `test_nothingTheOwnerKeyDoesLiftsAGuardianFreeze` |
| Configuration change during a recovery | Voids it | `test_executingOneRecoveryVoidsTheOthers`, state machine |
| Expired signatures | Refused one second after the deadline | `AccountV2.t.sol` |
| Stale recovery requests | Refused after any change of key or policy | `testFuzz_theVetoKeyDecidesBetweenTwoRecoveries` |
| Denial of service | 300 proposals by one guardian do not make a recovery dearer | `test_manyProposalsDoNotMakeARecoveryDearer` |
| Gas exhaustion | A thief who installs a key of 32,000 bytes pays more than three times what removing it costs | `test_aHugeKeyConfigurationDoesNotStopRecovery` |
| Timestamp boundaries | One second before and after each limit | `test_delayBoundaries`, `test_lossPathToTheSecond`, `test_F9_…` |
| Several keys lost at once | Owner and veto key lost: guardians alone if the path is on, otherwise locked. See [two parties](audit/recovery-v2/threat-model.md#two-parties) | `test_lostOwnerAndVetoKeysAreRecoveredByGuardiansAlone`, `test_limit_withoutTheLossPath…` |
| Inactivity and its abuse | F-8 | `test_F8_*` |
| Wrong initialization, duplicate keys | Refused. Nobody can initialize twice, not even the factory | `test_wrongOwnerConfigurationsAreRefused`, `test_noAddressActsForTwoParties` |

## Four questions in detail

**Can somebody reset the inactivity clock without permission, or fake a sign of life?** Tried: guardians, a stranger, the owner's address without a signature, a signature by another key, a signature for another message with the right nonce, and the same signature twice. All refused, and the clock did not move (`test_aSignOfLifeCannotBeForged`). A thief who holds the owner key *can* show life. That keeps guardians from acting alone, but not from recovering with the veto key.

**Can a confirmation by the veto key make guardians wait longer?** No. It is the only action of the two keys that is not a sign of life, for this reason (`testFuzz_confirmingNeverPostpones`).

**Two recoveries at the same time?** Each needs its own confirmation. What the veto key says about one does not count for the other, in either order, and executing one voids the other (`testFuzz_theVetoKeyDecidesBetweenTwoRecoveries`).

**Can two opposing groups of guardians both reach the threshold?** No. The contract accepts nine combinations of size and threshold. For each, every way to split the guardians in two was tried (`test_noTwoSeparateQuorums`).

## Slither: `uninitialized-state`, High

Slither 0.11.6 reports `RecoveryModuleV2._proposals` as never initialized but used. **Assessment: false positive.**

- *Argument.* `_proposals` is a mapping. A mapping cannot be assigned as a whole, so there is nothing to initialize. `proposeRecovery` writes an entry through a storage pointer, `RecoveryProposal storage proposal = _proposals[proposalId]`, and Slither does not count that as a write to the variable. The real danger behind this warning is an entry that was never written and is used as if it were valid. `_requireLive` refuses it first, because `expiry` is zero and `proposeRecovery` never stores a zero.
- *Test.* `test_slither_proposalsAreWrittenAndUnknownOnesRefused` records the storage slots that `proposeRecovery` writes, and shows that `recoveryProposal` reads the same ones and that they are no longer zero. Then it calls all five functions that take an ID with one that was never proposed: `UnknownProposal` each time, also ten years later.
- *Mutation.* `v2: a proposal that was never made is accepted` removes the check. It is new in the list and its result is in the next full run. Even without it, `_requireLive` would refuse such an ID as expired.

The warning is not silenced in the code. An auditor should see it.

## OWASP SCSVS

The numbers follow the control pages. Three groups have a name in the address that differs from their content, so the content is named here.

| Group | Applies | Result |
|---|---|---|
| S1 Architecture, ARCH | Yes | Small modules, no proxy that can change, [threat model](audit/recovery-v2/threat-model.md). **Not met:** upgrade mechanism, because an account can deliberately never be upgraded, and input by independent security experts |
| S2 Code, CODE | Yes | Fixed compiler, documented functions, unit, integration, fuzz and invariant tests. **Not met:** review of each change by a second person |
| S3 Economics and logic, GOV | Logic only | No token, fee or reward. Reentrancy and order of state changes: see above |
| S4 Access control, AUTH | Yes | Matrix of every function. `msg.sender` only, never `tx.origin`. No decentralized identity, no Merkle trees |
| S5 Communication, COMM | External calls only | Calls to an address without code are refused, errors are passed on, no `delegatecall`. No oracle, no bridge |
| S6 Cryptography, CRYPTO | Yes | OpenZeppelin `ECDSA` refuses malleable signatures and the zero address. EIP-712 with chain, account and version. No randomness |
| S7 Arithmetic, ORACLE | Yes | Checked arithmetic. One `unchecked` block adds 1 to the nonce, which cannot overflow in practice. Casts to `uint64` only for times, which are bounded |
| S8 Denial of service, BLOCK | Yes | Loops are bounded by seven guardians, or by a batch its signer chose |
| S9 State and events, BRIDGE | Yes | Every change of key, policy, freeze or recovery has an event. Nothing in storage is secret. No decentralized storage |
| S10 Gas, DEFI | Partly | [Measured](audit/recovery-v2/contract-size.md). No layer 2 |
| S11 Components, COMP | Tokens only | The account holds tokens and issues none. **Known gap:** it cannot receive an ERC-721 token sent with `safeTransferFrom`. No vault, staking, pool or hook |

| SCSTG test | Covered by |
|---|---|
| 0001 multi-signature | `test_noTwoSeparateQuorums`, state machine |
| 0002 identity verification | `test_noAddressActsForTwoParties`, `test_wrongOwnerConfigurationsAreRefused` |
| 0003, 0004 least privilege, critical functions | `AuthorizationV2.t.sol` |
| 0005 timed permissions | Boundary tests above, `test_anotherValidatorWaitsTwoDaysAndKeepsItsCode` |
| 0006 Merkle trees | Does not apply |
| 0007 modularity | By reading |
| 0008, 0014 loops and gas | `GasV2.t.sol`, the two exhaustion tests |
| 0009 state | State machine, `test_slither_…` |
| 0010 compiler | Solidity 0.8.30, fixed |
| 0011 contract interactions | `test_noFunctionCanBeEnteredFromACall`, `AccountV2.t.sol` |
| 0012 tokens | SDK tests with tokens that keep a fee or return false |
| 0013 signatures | `test_noOwnerSignatureWorksOnAnotherChainOrTwice`, `AccountV2.t.sol` |
| 0015 business logic | `Findings.t.sol`, `SingleCompromiseV2.t.sol` |
| 0016 arithmetic | Fuzz tests with 20,000 runs |

## In the app and the SDK

| Question | Answer |
|---|---|
| Can the app show a recovery as finished when it is not? | The state is computed from the chain on every read. "Done" needs finality |
| Can a person sign a policy change without seeing it? | A change is shown only if its content gives the hash that is on chain. Otherwise only the hash is shown, with a warning |
| Can a version 2 page act on a version 1 account? | No. The version is taken from the account's code and compared with the manifests |
| Can a mistyped veto key lock an account? | A new veto key has to sign a random challenge first |
| Can the app tell whether two keys come from one seed phrase? | **No.** It says so |

## What remains

- **Two of three parties.** Nothing holds against two compromised parties. That is the design.
- **No delay for policy changes.** Whoever holds two parties replaces the third at once. A delay would also give a thief time, so the owner of the project has to decide, see [decisions](recovery-security.md#decisions).
- **With the path for lost keys on,** an owner who does nothing at all for its whole duration can lose the account to colluding guardians.
- **The delays are fixed** when the account is created.
- **`recoveryExecutableAt` also returns a time for a proposal that is closed, expired or stale.** Such a proposal cannot run. The SDK works out the real state. Anyone who reads the contract directly has to check `closed`, `expiry`, epoch and version too.
- **Whoever sends a signed call chooses its gas.** If the target hides its own failure, the signature is used up without the work being done.
- **A hostile guardian can fill the list of requests.** It costs them gas and stops nothing, but people have to look through it.
- **A thief spends until the guardians freeze.**

## Not done

Formal verification, a second fuzzer on Recovery V2, a review by anybody who did not write the code, a run on QMS Testnet, and real wallets.
