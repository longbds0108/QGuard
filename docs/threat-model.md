# Threat model

**Protected:** assets in the account, control of its key, the guardian set, and the accuracy of plans and reports.

**Considered:** callers without permission, an old or stolen key, a relayer that changes data, colluding guardians, false or missing RPC data, non-standard tokens, a testnet restart, a wallet that stops answering, changed dependencies, and developers who use the SDK in the wrong way.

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
| Tokens that keep a fee or report a failure | The transfer is simulated and refused | MIG-06, `chain.test.ts` |
| A token name that hides a link or script | Escaped in reports and in the app | `regression.test.ts` |
| Signature changed into a second valid form | The form with a high `s` is refused, and the nonce is used only once | AUTH-03, `Account.t.sol` |
| Weaker validator installed | Needs the key's approval of the exact code and two days. Guardians can still go back to the built-in one, see below | `Account.t.sol`, `Recovery.t.sol` |
| One endpoint lies about finality | Final blocks of several endpoints are compared once a minute. A difference stops sending | `rpc.test.ts` |
| A backup endpoint is on another chain or old | Checked before its first answer and every 30 seconds | `rpc.test.ts` |
| Transaction sent twice by switching endpoints | The read connection refuses every method that sends. Only the wallet sends | `rpc.test.ts` |
| Page or browser closed while the wallet is asked | The nonce is saved first, and the transfer is searched for in the next visit | `sessions.spec.ts` |
| Network changed in the wallet at the last moment | Chain ID and genesis are asked of the wallet right before it signs or sends | `sessions.spec.ts`, `app.spec.ts` |
| SDK used without its checks | Every write runs the network check and a simulation, and signatures are checked against the expected key. Errors have codes | `sdk.test.ts` |
| Secrets in the repository | None are needed. The history was scanned | Gitleaks |
| Changed dependency | Lockfile, no install scripts of our own, CI actions fixed to commits | `npm audit`, OSV-Scanner |

## What remains

- **High: a stolen key can veto recovery.** The current key may always cancel. Guardians can freeze the account to stop spending, but a thief can keep cancelling. Letting guardians override the key would let them take the account instead. [The proposed fix](recovery-security.md) adds a separate veto key, and replacing one of the three parties takes the other two. It is built into the app and SDK as an experimental feature, but not deployed, with a [threat model of its own](audit/recovery-v2/threat-model.md).
- **Medium: a stolen key can hinder a freeze until enough guardians have voted.** It can freeze and unfreeze the account, which voids waiting votes, or replace the guardians. Once guardians have frozen the account, it can do neither. Guardians should agree first and vote close together. Tests: `test_limit_keyHolderCanVoidPendingFreezeVotes`, `test_limit_keyHolderCanReplaceGuardiansBeforeTheyFreeze`.
- **Medium: two of four guardians can undo what the other two decide**, because the contract allows a threshold of half the guardians. Three guardians with a threshold of two do not have the problem. Test: `test_F5_deployed_twoOfFourGuardiansUndoTheOtherTwo`.
- **A freeze vote does not expire** until the round ends, so an old vote still counts. Test: `test_limit_freezeVotesDoNotExpire`.
- **Whoever sends a signed call chooses its gas.** If the target contract hides its own failures, the signature can be used up without the work being done. Plain transfers are not affected. Test: `test_limit_relayerChoosesTheGas`.
- **One guardian can open proposals again and again.** They need the other guardians to go anywhere, but the key holder has to look at them.
- **The contract does not stop the key from also being a guardian.** The app warns about it.
- **Guardians at the threshold can take the account** if nobody cancels within the delay. The delay is the owner's time to react.
- **Recovery does not ask the new key for a proof.** Guardians must check the address with the owner.
- **Freezing does not cancel allowances** the account already gave to other contracts.
- **The old wallet stays exposed.** Its key still controls anything left there.
- **Guardians and the key use ECDSA**, so a quantum attacker who can break ECDSA breaks all of it. A post-quantum validator alone would not change that: guardians could still put an ECDSA key back. See the [research](post-quantum-research.md#what-is-missing).
- **The app trusts its RPC endpoints** for reads. It compares their final blocks, but not every balance, and two of the three endpoints have the same operator. Reports say `RPC_OBSERVED` for that reason.
- **The website could be replaced.** Wallets show what is signed; compare it with the app.
- **No independent audit.** The project's own reviews ([MVP](review.md), [V0.2](review-v0.2.md), [V0.3](review-v0.3.md), [V0.4](review-v0.4.md)) are not one. The [scope for one](audit-scope.md) is ready.
