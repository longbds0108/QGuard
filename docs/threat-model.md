# Threat model

**Protected:** assets in the account, control of its key, the guardian set, and the accuracy of plans and reports.

**Considered:** callers without permission, an old or stolen key, a relayer that changes data, colluding guardians, false RPC data, non-standard tokens, and a testnet restart.

| Risk | Defence | Test |
|---|---|---|
| Old key still works | Epoch in every signature | AUTH-06, AUTH-07, `invariant_epochMovesOncePerKeyChange` |
| Replay on another chain, account or deployment | EIP-712 domain, nonce, deadline, `instanceId` | AUTH-02, AUTH-03, AUTH-04, QMS-14 |
| Relayer changes the call | The whole call is signed | AUTH-05 |
| Factory or deployer takes over | No privileged path after creation | ACC-02, ACC-03 |
| Reentrancy | Guard on every function that changes an account after creation. The factory and `initialize` have none: an account is initialized once, by the factory | AUTH-08 |
| Guardian abuse | Threshold, delay, expiry, cancel | REC-01 to REC-08 |
| Freeze bypass | Checked on every send path; no self-calls | FRZ-01 to FRZ-03 |
| Mistyped new key | Proof signed by the new key | `test_rotationNeedsProofFromTheNewKey` |
| Wrong or restarted network | Chain ID, genesis hash and code hash checked before writes | QMS-01, end-to-end test |
| RPC failure read as an empty account | Failed reads are unknown | UI-02, QMS-02, end-to-end test |
| Paying twice after a lost hash | The transfer is searched for from the suggested nonce onwards, because a wallet may choose another one. It is offered again only when nothing is pending, and checked once more before it is sent | MIG-04, MIG-05, `regression.test.ts`, end-to-end test |
| Assets sent to an account nobody can use | A destination must be an initialized QGuard clone | `test_limit_cloneMadeOutsideTheFactoryIsUnusable`, `regression.test.ts` |
| Tokens that keep a fee | Transfer is simulated and refused | MIG-06 |

## What remains

- **A stolen key can veto recovery.** The current key may always cancel. Guardians can freeze the account to stop spending, but a thief can keep cancelling. Letting guardians override the key would let them take the account instead. [A proposed fix](recovery-security.md) is built and tested as a prototype, not deployed.
- **A stolen key can hinder a freeze until enough guardians have voted.** It can freeze and unfreeze the account, which voids waiting votes, or replace the guardians. Once guardians have frozen the account, it can do neither. Guardians should agree first and vote close together. Tests: `test_limit_keyHolderCanVoidPendingFreezeVotes`, `test_limit_keyHolderCanReplaceGuardiansBeforeTheyFreeze`.
- **A freeze vote does not expire** until the round ends, so an old vote still counts. Test: `test_limit_freezeVotesDoNotExpire`.
- **Whoever sends a signed call chooses its gas.** If the target contract hides its own failures, the signature can be used up without the work being done. Plain transfers are not affected. Test: `test_limit_relayerChoosesTheGas`.
- **One guardian can open proposals again and again.** They need the other guardians to go anywhere, but the key holder has to look at them.
- **The contract does not stop the key from also being a guardian.** The app warns about it.
- **Guardians at the threshold can take the account** if nobody cancels within the delay. The delay is the owner's time to react.
- **Recovery does not ask the new key for a proof.** Guardians must check the address with the owner.
- **Freezing does not cancel allowances** the account already gave to other contracts.
- **The old wallet stays exposed.** Its key still controls anything left there.
- **Guardians and the key use ECDSA**, so a quantum attacker who can break ECDSA breaks all of it.
- **The app trusts its RPC** for reads. Reports say `RPC_OBSERVED` for that reason.
- **The website could be replaced.** Wallets show what is signed; compare it with the app.
- **No independent audit.** [The project's own review](review.md) is not one.
