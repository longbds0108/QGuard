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
| Paying twice after a lost hash | Lookup by nonce before a resend | MIG-04, MIG-05 |
| Tokens that keep a fee | Transfer is simulated and refused | MIG-06 |

## What remains

- **A stolen key can veto recovery.** The current key may always cancel. Guardians can freeze the account to stop spending, but a thief can keep cancelling. Letting guardians override the key would let them take the account instead.
- **Guardians at the threshold can take the account** if nobody cancels within the delay. The delay is the owner's time to react.
- **Recovery does not ask the new key for a proof.** Guardians must check the address with the owner.
- **Freezing does not cancel allowances** the account already gave to other contracts.
- **The old wallet stays exposed.** Its key still controls anything left there.
- **Guardians and the key use ECDSA**, so a quantum attacker who can break ECDSA breaks all of it.
- **The app trusts its RPC** for reads. Reports say `RPC_OBSERVED` for that reason.
- **The website could be replaced.** Wallets show what is signed; compare it with the app.
- **No independent audit.**
