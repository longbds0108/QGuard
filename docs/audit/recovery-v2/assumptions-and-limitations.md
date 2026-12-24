# Assumptions and limitations

## Assumptions

1. ECDSA over secp256k1 and Keccak-256 are secure. **The account is not quantum-resistant**, whichever validator it uses.
2. At most one of the three parties is compromised at a time, and the other two act.
3. The keys are independent in reality, not only different addresses.
4. `block.timestamp` is right to within minutes. The shortest delay is ten minutes.
5. QMS includes a transaction of an honest party before the relevant delay is over.
6. A validator that an owner approves is stateless and cannot change. The account compares the hash of its code when the key is installed, not at every signature. A proxy keeps its code hash while its logic changes.
7. The built-in `ECDSAValidator` and OpenZeppelin 5.6.1 work as documented.

## Limitations

**By design**

- Two compromised parties win, or lock the account. See the [table](threat-model.md#two-parties).
- With `lossRecoveryDelay` above zero, guardians alone can take an account in which neither key does anything for that long. It is zero unless the owner chooses otherwise. Whoever reads "no party may act alone" strictly has to set it to zero, and accepts that two lost keys then lock the account.
- `recoveryDelay` and `lossRecoveryDelay` are fixed when the account is created.
- A thief can spend until the guardians freeze. There is no spending limit.
- Accounts cannot be upgraded. Version 2 means a new address.
- A guardian freeze does not cancel ERC-20 allowances that the account gave earlier.
- Whoever sends a signed call chooses its gas, as in the deployed account.
- Recovery does not ask the new key for a proof that somebody holds it.

**Not solved yet**

- **The shortest recovery delay is ten minutes**, chosen for a testnet. For real value, 48 hours is the suggestion.
- **No lowest accepted scheme.** Recovery can put an ECDSA key in place of a stronger one.
- The key inside another validator's configuration cannot be compared with guardians and veto key.
- A signed policy change cannot be withdrawn alone. It ends with its deadline, a rotation or another change. The SDK signs for one hour unless told otherwise.
- A confirmation is refused if the delay would end after the proposal expires. The guardians have to propose again.
- `recoveryExecutableAt` returns a time also for a proposal that is closed, expired or stale. The SDK works out the real state.
- An ERC-721 token sent with `safeTransferFrom` is refused, because the account does not implement `onERC721Received`.
- Not an ERC-4337 or ERC-7579 account.

**Not tested**

- Anything on QMS Testnet
- Real wallets as veto key, or a contract wallet as guardian
- Behaviour of people: whether owners keep a second key safely, and whether guardians react
