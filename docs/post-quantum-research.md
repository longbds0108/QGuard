# Post-quantum validator research

State on 2026-12-24. The measurements are from V0.3; what QMS supports was checked again for V0.4 ([what changed](#checked-again-for-v04)). Nothing described here is deployed, no post-quantum validator is active, and QGuard accounts still use ECDSA.

## Result

| Question | Answer |
|---|---|
| Can a QMS Testnet account use a post-quantum key natively? | **BLOCKED.** QMS says there is no way to upgrade an account on this testnet. |
| Does QMS have a precompile that checks post-quantum signatures? | **BLOCKED.** None is documented, and none exists at the 33 addresses checked. The white paper names one as a possible direction. |
| Can a contract on QMS check a real ML-DSA or SLH-DSA signature? | **Yes, tested.** QMS nodes accepted valid signatures and refused broken ones, in read-only calls. |
| Does the QGuard account accept such a validator without changes? | **Yes, tested locally** with the unmodified account contract and with the [Recovery V2 prototype](audit/recovery-v2/README.md). |
| Has a post-quantum signature been checked in a real QMS transaction? | **No.** See [simulation and transaction](#simulation-and-transaction). |
| Can the check become cheaper? | **Yes**, see [what would make it cheaper](#what-would-make-it-cheaper). The large step needs a precompile. |
| Would the account then be quantum-resistant? | **No.** Guardians still use ECDSA and can replace the key. See [what is missing](#what-is-missing). |

Post-quantum finality is a different thing. QMS finalizers sign blocks with ML-DSA-44 and Ed25519 together. That protects which blocks are final, not who may spend from an account.

## Checked again for V0.4

| Source, read on 2026-12-24 | Says | Compared with V0.3 |
|---|---|---|
| [EVM compatibility](https://docs.qms.finance/for-developers/evm-compatibility/) | No way to upgrade an account to post-quantum signatures on QMS Testnet. The chain runs Osaka from genesis | No change |
| [How QMS works](https://docs.qms.finance/overview/how-qms-works-at-a-glance/) | Finalizers sign with ML-DSA-44 and Ed25519 together | No change |
| [Releases](https://docs.qms.finance/overview/releases/) | QMS v1 is live. QMS v2 is about the useful-work marketplace, not about accounts | No date for post-quantum accounts |
| QMS nodes, 33 addresses asked by read-only call at block 206,503 | [Nothing answers](../evidence/v0.4/pq-precompiles.json) | No change |
| EIP-8051, EIP-8052, EIP-8355 | All three have the status Draft | No change |

What each number on this page rests on:

| Level | State |
|---|---|
| Local benchmark | Done |
| `eth_call` on QMS nodes | Done, read-only |
| Transaction on QMS Testnet | **None** |
| Support in the QMS protocol for accounts | **None** |
| Independently audited implementation for the EVM | **None found** |

The research validator is not part of the app, the SDK or any deployment. No page offers it, and `describeValidator` never calls a validator with the status `research` supported.

**Recovery V2 and post-quantum keys.** The version of V0.4 changes nothing about [what is missing](#what-is-missing): guardians and veto key are ordinary addresses, and together they may install an ECDSA key in place of a hybrid one.

## What QMS offers

- The documentation says: "Accounts use standard Ethereum signatures. The post-quantum account options [...] are not part of the current release; there is no way to upgrade an account to post-quantum signatures on QMS Testnet." ([EVM compatibility](https://docs.qms.finance/for-developers/evm-compatibility/))
- The white paper, section 6.3, describes the way QGuard takes: "A smart account whose code requires a PQ signature on every transaction is effectively a PQ-secure wallet, even if the execution layer offers only non-PQ signatures for transactions." It adds that such a check costs much more in a contract than a native one.
- The same section says QMS plans to freeze accounts that were not upgraded, once wallets, bridges and exchanges support post-quantum accounts. No date is given.
- Section 10.2 lists a precompile for post-quantum signatures among possible directions, without an address, format or date.
- No precompile exists at `0x12` to `0x2f` and `0x101` to `0x103` ([data](../evidence/pq-research/precompiles.json)). Calling each of them costs what an empty address costs, while SHA-256 and P-256, the controls, stood out at once. `0x101` to `0x103` are the addresses that receive the block fees. The range includes the addresses that these Ethereum drafts propose:

| Draft | Covers | Address | Price |
|---|---|---|---:|
| [EIP-8355](https://eips.ethereum.org/EIPS/eip-8355) | ML-DSA-44, 65, 87 | `0x12` to `0x14` | 6,500, 9,000, 13,500 gas, plus 6 per word |
| [EIP-8051](https://eips.ethereum.org/EIPS/eip-8051) | ML-DSA-65, 87. Not 44 | `0x25`, `0x26` | 17,000, 27,000 gas |
| [EIP-8052](https://eips.ethereum.org/EIPS/eip-8052) | Falcon-512 | Not fixed | 3,000 gas |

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

Both are finished NIST standards. ML-DSA-44 is what the QMS finalizers use.

## Both schemes under the same conditions

One 32-byte message, keys and signatures from OpenSSL, the same compiler settings, one call to the verifier contract. ECDSA is there for comparison.

### On this computer

Apple M1, one thread, OpenSSL 3.5.7 through Node 24.18 ([script](../research/pq/scripts/speed.mjs), [data](../evidence/pq-research/local-speed.json)). Median in milliseconds:

| | ECDSA secp256k1 | ML-DSA-44 | SLH-DSA-SHA2-128s |
|---|---:|---:|---:|
| Make a key | 0.226 | 0.069 | 27.5 |
| Sign | 0.225 | 0.282 | 209 |
| Verify | 0.203 | 0.074 | 0.200 |
| Public key, bytes | 64, or a 20-byte address | 1,312 | 32 |
| Signature, bytes | 65 on chain | 2,420 | 7,856 |

A second implementation, [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum) 0.8.1, accepted OpenSSL's signatures and the other way round: 20 each way for ML-DSA-44, 3 for SLH-DSA. Both refused every signature with one bit changed.

### In a local EVM

[Test](../research/pq/test/Compare.t.sol), [numbers](../research/pq/snapshots/compare.json). The verifiers are the ones by SKALE. SLH-DSA costs a few percent more or less with each signature.

| Gas | ECDSA | ML-DSA-44 | SLH-DSA-SHA2-128s |
|---|---:|---:|---:|
| Verify a valid signature | 5,565 | 5,758,316 | 1,984,368 |
| Refuse: first byte changed | 7,924 for one byte | 5,758,311 | 1,995,437 |
| Refuse: middle byte changed | | 5,758,517 | 1,953,676 |
| Refuse: last byte changed | | 29,337 | 1,985,972 |
| Refuse: another message | | 5,758,648 | 1,943,325 |
| Refuse: another key | | 5,758,731 | 2,092,126 |
| Refuse: one byte short | | 6,462 | 13,262 |
| Refuse: empty | | 5,504 | 6,869 |
| Signature as calldata | 1,040 | 38,492 | 125,264 |
| … at the floor price of EIP-7623 | 2,600 | 96,230 | 313,160 |
| Store the public key as contract code, once | not needed | 370,157 | 92,854 |
| Store it in storage slots, once, calculated | | 906,100 | 22,100 |
| Whole transfer with ECDSA **and** this scheme, Recovery V2 | 82,182 with ECDSA only | 5,894,663 | 1,959,324 |

- A wrong signature of the right length costs about as much as a valid one. The account pays nothing for it: whoever sends it pays.
- The floor price of EIP-7623 does not apply today, because the check costs more than the data. It is the least a transaction can cost however cheap the check becomes: 334,160 gas with an SLH-DSA signature, 117,230 with ML-DSA-44.
- An account that uses SLH-DSA is cheaper on this EVM although its signature is three times as long, because SHA-256 has a precompile and SHAKE does not.

## Public implementations

Read, not all measured. **Only the first four rows were run by us.**

| Implementation | What it is | Figures | Audit |
|---|---|---|---|
| [OpenSSL](https://docs.openssl.org/3.5/man7/EVP_PKEY-ML-DSA/) 3.5 | C, both schemes | Table above | No statement checked by us |
| [noble-post-quantum](https://github.com/paulmillr/noble-post-quantum) 0.8.1 | JavaScript, both schemes | Used as a cross-check only | "Not been independently audited yet", and no promise of constant time |
| [SKALE mldsa-solidity](https://github.com/skalenetwork/mldsa-solidity) | Solidity, FIPS 204 | 5.76 million gas; 2.62 million with a prepared key | None found |
| [SKALE slhdsa-solidity](https://github.com/skalenetwork/slhdsa-solidity) | Solidity, FIPS 205 | 1.95 to 2.09 million gas | None found |
| [ZKNOX ETHDILITHIUM](https://github.com/ZKNoxHQ/ETHDILITHIUM) | Solidity, ML-DSA, one variant after NIST and one changed for the EVM | Reported: 465,544 gas on its newest branch, 805,695 for a whole transaction. The page does not say which variant that is | "Experimental work, not audited" |
| [Fireblocks evm-ml-dsa-verifier](https://github.com/fireblocks-labs/evm-ml-dsa-verifier) | Solidity, FIPS 204 with SHAKE-256, ML-DSA-44 only | Reported: 1,226,311 gas, and about 4.11 million once per key | "Research code. It has not been audited" |

A [paper from December 2026](https://arxiv.org/abs/2611.08108) ran two older ZKNOX branches again and got 8,128,360 and 1,192,929 gas for the NIST variant. No other finished Solidity verifier for SLH-DSA was found; the same paper estimates that 0.83 million gas is a lower limit.

These numbers were made with different compilers, branches and definitions of "one verification". They are not a ranking. All of them say the same thing: **nothing audited exists for the EVM.**

## The prototype

[`research/pq`](../research/pq) is a separate Foundry project. Nothing in `contracts/` depends on it.

`HybridValidator` implements the account's existing `IValidator` interface. It accepts a signature only if an ECDSA key **and** a post-quantum key both made it. There is no branch that accepts one alone. The signature checks come from three MIT libraries by SKALE, copied unchanged at fixed commits ([list](../research/pq/README.md)). QGuard wrote no cryptography. The libraries are unaudited.

### Tests

35 tests ([output](../evidence/pq-research/tests.txt)), with keys and signatures from OpenSSL, a separate implementation:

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
| Both signatures valid: accepted | 5.77 million gas | 1.88 to 2.09 million gas, 1.93 in the last run |
| One bit of the post-quantum half changed: refused | 5.77 million gas | 1.92 to 1.97 million gas |
| ECDSA only: refused | 3,565 gas | 3,565 gas |
| ECDSA half of another key: refused | 11,921 gas | 12,454 gas |
| Time for the whole call, median of five, last run | 122 ms | 108 ms |

The gas of SLH-DSA depends on the signature, so ten runs are given as a range. The last one was on 2026-12-24. The time is mostly the network; the node's own time is not visible.

### Cost of whole transactions

Local EVM, calldata included, one signature each. Another SLH-DSA signature moved its numbers by up to 3%:

| Transaction | ECDSA today | Hybrid ML-DSA-44 | Hybrid SLH-DSA-SHA2-128s |
|---|---:|---:|---:|
| Native transfer from the account | 81,830 | 5,892,958 | 2,187,858 |
| The same with a prepared key | | 2,799,050 | not needed |
| Preparing the key, once | | 7,811,579 | |
| Installing the key | 73,446 | 5,930,928 | 2,310,630 |

All of them fit into one transaction. On this EVM the hash-based scheme is the cheaper one, because SHA-256 has a precompile and ML-DSA needs SHAKE, which has none.

### Simulation and transaction

The numbers on this page come from three different sources. None of them is a post-quantum transaction on QMS Testnet, and none has been sent.

| | This computer, no chain | Local EVM | `eth_call` on QMS nodes | Transaction on QMS Testnet |
|---|---|---|---|---|
| Done for post-quantum signatures | Yes | Yes | Yes | **No** |
| Measures | Time to make keys, sign and verify | Gas, with calldata and base cost | Gas of the check, answer time | – |
| Shows that QMS nodes run the check correctly | No | No | Yes | – |
| Changes state, pays a fee, becomes final | No | Only locally | No | – |
| What is needed | Nothing | Nothing | Nothing | Deploying an unaudited validator |

At the 0.1 gwei per gas that the testnet demos paid, a transfer would cost about 0.0006 QMS with ML-DSA-44 and 0.0002 QMS with SLH-DSA. That is a calculation. How well such a large transaction gets into a block has not been measured.

## What would make it cheaper

### Where the gas goes now

Measured on the libraries used here, local EVM ([test](../research/pq/test/Breakdown.t.sol), [numbers](../research/pq/snapshots/breakdown.json)).

| ML-DSA-44 | Gas |
|---|---:|
| Verify from the 1,312-byte key | 5,770,079 |
| Verify from a prepared key | 2,622,967 |
| of which 9 Keccak permutations at 89,216 | about 803,000 |
| of which 5 NTTs at 89,999 and 4 inverse at 104,652 | about 869,000 |

The counts of 9 and 5 + 4 follow from FIPS 204 for a short message; the prices are measured. The rest is unpacking, multiplying and reading the key.

| SLH-DSA-SHA2-128s | Gas |
|---|---:|
| Verify, one signature | 1,954,112 |
| SHA-256 calls in it | 2,130 |
| Average per call | 917 |
| The same hash in a bare loop | 294 |

So about two thirds of the SLH-DSA cost is Solidity code around the hash, not the hash. The bare loop puts a floor of roughly 630,000 gas under any SHA-256 version, before calldata.

### Options

| Option | Effect | Price | Status |
|---|---|---|---|
| Prepare the ML-DSA key once | 5.89 to 2.80 million per transfer | 7.8 million once per key; pays off after 3 transfers | Measured |
| A tighter SLH-DSA verifier | At most about 3 times cheaper | New low-level code that needs its own audit | Estimated from the floor above |
| A tighter ML-DSA verifier | [Fireblocks](https://www.fireblocks.com/blog/post-quantum-signatures-ethereum-cheaper-gas) reports 1.23 million for a verification with a prepared key, ZKNOX 0.47 million | 4.11 million once per key at Fireblocks. Both are research code, not audited | **Their numbers, not verified by us** |
| Keccak instead of SHA-256 or SHAKE | The same hash costs 119 gas instead of 294 | No longer the NIST standard, so standard tools and hardware cannot sign | Rejected |
| Smaller SLH-DSA sets, draft [SP 800-230](https://csrc.nist.gov/pubs/sp/800/230/ipd) | [Reported](https://ethresear.ch/t/sphincs-minus-efficient-stateless-post-quantum-signature-verification-on-the-evm/25165) 142,000 gas and 3,856 bytes for SHA2-128-24 | A key may sign 2^24 times at most, and one signature takes about a billion hashes. NIST calls it not approved for general use | Not verified by us; wait for the final version |
| A precompile as in [EIP-8355](https://eips.ethereum.org/EIPS/eip-8355), or [EIP-8538](https://eips.ethereum.org/EIPS/eip-8538) for SLH-DSA. Both are drafts, and both claim address `0x14` | ML-DSA-44: about 7,000 gas for the check, some 130,000 for a transfer. SLH-DSA: 230,000 and some 440,000 | A change to the QMS protocol | Calculated from the drafts |

**Conclusion.** Better contract code can lower the cost to around one million gas, and perhaps to 0.8 million if the newest reports hold, some ten times an ECDSA transfer. Only a precompile makes it ordinary. Speed is not what blocks a deployment, though: the points under [what is missing](#what-is-missing) are.

## Design questions

**Adapter.** The account already asks an external contract through `IValidator`. A post-quantum scheme needs a new validator, not a new account.

**Hybrid.** Both halves must be valid. If ML-DSA or its young Solidity code turns out to be broken, ECDSA still protects the account, and the other way round. The post-quantum key signs a message that names this validator, the algorithm and the ECDSA key, so neither half can be reused elsewhere.

**Scheme registry.** Rejected. A list that somebody can change would let that person weaken every account. In the prototype, one contract is one fixed pair of schemes, and the account's owner approves its exact code.

**Versions and agility.** Another algorithm, parameter set or precompile is another contract with another `algorithmId`. An account moves to it by replacing its key, and keeps its address.

**Rotation.** Works with the current contract, with a two-day wait for a new validator.

## What is missing

These keep a hybrid account from being quantum-resistant. The first two are properties of the deployed contract **and of the Recovery V2 prototype**, and are shown by tests named `test_limit_`.

1. **Guardians can undo it.** Guardians are ordinary ECDSA wallets, and recovery may always install an ECDSA key. Whoever can break ECDSA could act as enough guardians and take the account after the delay. A fix needs guardians that are contracts with post-quantum keys, and a rule that recovery cannot install a weaker scheme. The white paper's sentence above says "on every transaction"; recovery is the exception that breaks it here.
2. **The way back is easier than the way forward.** An approval of a validator ends with each key change, and only the built-in ECDSA validator needs none. Replacing a lost hybrid key with another hybrid key takes two more days; replacing it with an ECDSA key takes none. Approvals would have to survive a change within the same scheme, and an account would need a lowest accepted scheme that only a long delay can lower.
3. **Wallets cannot sign.** No browser wallet named by QMS offers ML-DSA or SLH-DSA signatures. Keeping such a key in a web page would be worse than ECDSA in a hardware wallet.
4. **The network fee.** Whoever sends the transaction signs it with ECDSA. That cannot move the account's assets, but it can be blocked or imitated once ECDSA is broken.
5. **No audit** of the validator or of the libraries under it.

## Recommendation

**Do not deploy it now, and do not protect assets with it.** Nothing audited exists for the EVM, points 1 and 2 need another account version, and point 3 needs wallets.

Recovery V2 deliberately leaves out a lowest accepted scheme. It would add a rule that can lock an account for good, for a validator that does not exist yet. The place for it is known: `proposeRecovery` and `rotateValidator` would refuse a validator below the account's level, and only two parties together could lower it.

If work goes on, **SLH-DSA-SHA2-128s is the better first candidate** on this EVM: a third of the gas, a 32-byte key, no preparation, and security that rests on a hash function alone. ML-DSA-44 becomes better as soon as QMS has a precompile for it. Look again when that happens, when a verifier is audited, or when a wallet offers one of these schemes.
