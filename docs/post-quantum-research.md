# Post-quantum validator research

State on 2026-12-23. Nothing described here is deployed, and QGuard accounts still use ECDSA.

## Result

| Question | Answer |
|---|---|
| Can a QMS Testnet account use a post-quantum key natively? | **BLOCKED.** QMS says there is no way to upgrade an account on this testnet. |
| Does QMS have a precompile that checks post-quantum signatures? | **BLOCKED.** None is documented, and none answered at the candidate addresses. The white paper names one as a possible direction. |
| Can a contract on QMS check a real ML-DSA or SLH-DSA signature? | **Yes, tested.** QMS nodes accepted valid signatures and refused broken ones, in read-only calls. |
| Does the QGuard account accept such a validator without changes? | **Yes, tested locally** with the unmodified account contract. |
| Would the account then be quantum-resistant? | **No.** Guardians still use ECDSA and can replace the key. See [what is missing](#what-is-missing). |

Post-quantum finality is a different thing. QMS finalizers sign blocks with ML-DSA-44 and Ed25519 together. That protects which blocks are final, not who may spend from an account.

## What QMS offers

- The documentation says: "Accounts use standard Ethereum signatures. The post-quantum account options [...] are not part of the current release; there is no way to upgrade an account to post-quantum signatures on QMS Testnet." ([EVM compatibility](https://docs.qms.finance/for-developers/evm-compatibility/))
- The white paper, section 6.3, describes the way QGuard takes: "A smart account whose code requires a PQ signature on every transaction is effectively a PQ-secure wallet, even if the execution layer offers only non-PQ signatures for transactions." It adds that such a check costs much more in a contract than a native one.
- The same section says QMS plans to freeze accounts that were not upgraded, once wallets, bridges and exchanges support post-quantum accounts. No date is given.
- Section 10.2 lists a precompile for post-quantum signatures among possible directions, without an address, format or date.
- Addresses `0x12` to `0x17`, `0x101` and `0x102` hold no code and return nothing. Drafts for Ethereum propose some of them: [EIP-8051](https://eips.ethereum.org/EIPS/eip-8051) and [EIP-8355](https://eips.ethereum.org/EIPS/eip-8355) for ML-DSA, [EIP-8052](https://eips.ethereum.org/EIPS/eip-8052) for Falcon.
- The EVM is at the Osaka level, tested with the `CLZ` instruction. A block holds 36 million gas; one transaction at most 16.8 million (EIP-7825).
- ERC-4337 EntryPoint v0.7 has code on QMS Testnet; v0.6, v0.8 and v0.9 do not. No official validator interface or ERC-7579 module for QMS was found.

## Which schemes

| | ML-DSA-44 | SLH-DSA-SHA2-128s |
|---|---|---|
| Standard | [FIPS 204](https://csrc.nist.gov/pubs/fips/204/final) | [FIPS 205](https://csrc.nist.gov/pubs/fips/205/final) |
| Rests on | Lattice problems | Only on the hash function |
| NIST category | 2 | 1 |
| Public key | 1,312 bytes | 32 bytes |
| Signature | 2,420 bytes | 7,856 bytes |
| Signing time, one run on an Apple M1 with OpenSSL | under 1 ms | 220 ms |

Both are finished NIST standards. ML-DSA-44 is what the QMS finalizers use.

## The prototype

[`research/pq`](../research/pq) is a separate Foundry project. Nothing in `contracts/` depends on it.

`HybridValidator` implements the account's existing `IValidator` interface. It accepts a signature only if an ECDSA key **and** a post-quantum key both made it. There is no branch that accepts one alone. The signature checks come from three MIT libraries by SKALE, copied unchanged at fixed commits ([list](../research/pq/README.md)). QGuard wrote no cryptography. The libraries are unaudited.

### Tests

25 tests ([output](../evidence/pq-research/tests.txt)), with keys and signatures from OpenSSL, a separate implementation:

- NIST's own cases for both schemes, 29 in total, give the expected result
- The account moves from ECDSA to the hybrid key and spends with it
- Refused: ECDSA alone, post-quantum alone, either half empty, either half from another key, halves swapped, any changed bit that was tried, wrong length, random bytes. None reverts.
- The hybrid key cannot be installed without a proof from both halves
- A post-quantum signature made for another purpose or another account key is refused
- Whoever breaks only ECDSA cannot take the account back to ECDSA with the key

### On QMS nodes

[`scripts/on-qms.mts`](../research/pq/scripts/on-qms.mts) sends the contracts along with a read-only call, so QMS nodes run them without a deployment. Five calls per case, none failed. Raw data: [on-qms.json](../evidence/pq-research/on-qms.json).

| Case | ML-DSA-44 | SLH-DSA-SHA2-128s |
|---|---:|---:|
| Both signatures valid: accepted | 5.77 million gas | 1.88 to 2.09 million gas |
| One bit of the post-quantum half changed: refused | 5.77 million gas | 1.92 to 1.97 million gas |
| ECDSA only: refused | 3,565 gas | 3,565 gas |
| ECDSA half of another key: refused | 11,921 gas | 12,454 gas |
| Time for the whole call, median of five | 136 ms | 117 ms |

The gas of SLH-DSA depends on the signature, so nine runs are given as a range. The time is mostly the network; the node's own time is not visible.

### Cost of whole transactions

Local EVM, calldata included, one signature each. Another SLH-DSA signature moved its numbers by up to 3%:

| Transaction | ECDSA today | Hybrid ML-DSA-44 | Hybrid SLH-DSA-SHA2-128s |
|---|---:|---:|---:|
| Native transfer from the account | 81,830 | 5,892,958 | 2,187,858 |
| The same with a prepared key | | 2,799,050 | not needed |
| Preparing the key, once | | 7,811,579 | |
| Installing the key | 73,446 | 5,930,928 | 2,310,630 |

All of them fit into one transaction. On this EVM the hash-based scheme is the cheaper one, because SHA-256 has a precompile and ML-DSA needs SHAKE, which has none.

## Design questions

**Adapter.** The account already asks an external contract through `IValidator`. A post-quantum scheme needs a new validator, not a new account.

**Hybrid.** Both halves must be valid. If ML-DSA or its young Solidity code turns out to be broken, ECDSA still protects the account, and the other way round. The post-quantum key signs a message that names this validator, the algorithm and the ECDSA key, so neither half can be reused elsewhere.

**Scheme registry.** Rejected. A list that somebody can change would let that person weaken every account. In the prototype, one contract is one fixed pair of schemes, and the account's owner approves its exact code.

**Versions and agility.** Another algorithm, parameter set or precompile is another contract with another `algorithmId`. An account moves to it by replacing its key, and keeps its address.

**Rotation.** Works with the current contract, with a two-day wait for a new validator.

## What is missing

These keep a hybrid account from being quantum-resistant. The first two are properties of the deployed contract and are shown by tests named `test_limit_`.

1. **Guardians can undo it.** Guardians are ordinary ECDSA wallets, and recovery may always install an ECDSA key. Whoever can break ECDSA could act as enough guardians and take the account after the delay. A fix needs guardians that are contracts with post-quantum keys, and a rule that recovery cannot install a weaker scheme. The white paper's sentence above says "on every transaction"; recovery is the exception that breaks it here.
2. **The way back is easier than the way forward.** An approval of a validator ends with each key change, and only the built-in ECDSA validator needs none. Replacing a lost hybrid key with another hybrid key takes two more days; replacing it with an ECDSA key takes none. Approvals would have to survive a change within the same scheme, and an account would need a lowest accepted scheme that only a long delay can lower.
3. **Wallets cannot sign.** No browser wallet named by QMS offers ML-DSA or SLH-DSA signatures. Keeping such a key in a web page would be worse than ECDSA in a hardware wallet.
4. **The network fee.** Whoever sends the transaction signs it with ECDSA. That cannot move the account's assets, but it can be blocked or imitated once ECDSA is broken.
5. **No audit** of the validator or of the libraries under it.

## Recommendation

Do not deploy it now. Points 1 and 2 need a new account version, and point 3 needs wallets. When the account contract is next replaced, for example together with the [recovery change](recovery-security.md), add a lowest accepted scheme and approvals that last within a scheme. Look again when QMS publishes a precompile or a wallet offers one of these schemes.
