# Evidence

Files without a version come from the MVP and are kept as they were. Those marked V0.2, V0.3 or V0.4 name their commit, time and tools in the first lines.

What was run, where, and how to check it. Transactions and test results here come from real runs. Nothing is audited.

| File | What it holds | Where it ran |
|---|---|---|
| [deployments.json](deployments.json) | Contract addresses, transactions, code hashes, source verification | QMS Testnet |
| [migration-case-01.json](migration-case-01.json) | QTA, QTB and QMS moved from a wallet to a smart account | QMS Testnet |
| [rotation-case-01.json](rotation-case-01.json) | Key replaced; the old key refused for every operation | QMS Testnet |
| [recovery-case-01.json](recovery-case-01.json) | Freeze, guardian approvals, a real 10-minute delay, new key | QMS Testnet |
| [transactions.json](transactions.json) | Every demo transaction with gas and fee | QMS Testnet |
| [finality-observations.csv](finality-observations.csv) | Seconds from sending to mined and to finalized | QMS Testnet |
| [run-02/](run-02/) | The same demo a second time, after the fixes in [the review](../docs/review.md) | QMS Testnet |
| [run-03/](run-03/) | V0.2: the same demo a third time, with the scripts on the SDK | QMS Testnet |
| [network-benchmark.json](network-benchmark.json) | Read latency, finality lag and block times | QMS Testnet |
| [preflight.txt](preflight.txt) | Network checks made before building | QMS Testnet |
| [test-results.txt](test-results.txt) | Contract, unit and browser test output | Local chain |
| [test-results-v0.2.txt](test-results-v0.2.txt) | V0.2: the same for contracts, app, SDK, three browser engines and contract mutations | Local chain |
| [test-results-v0.3.txt](test-results-v0.3.txt) | V0.3: every check of the project again | Local chain |
| [gas-snapshot.txt](gas-snapshot.txt) | Gas per operation | Local EVM |
| [benchmark/](benchmark/) | V0.2: reads, the SDK, parallel reads and broken connections, one file per run | QMS Testnet |
| [block-history.json](block-history.json) | V0.2: time between blocks for every hour of a week, from block headers | QMS Testnet |
| [sdk/](sdk/) | V0.2: tests of the built package. V0.3: the packed SDK in an empty project, and one move from version 1 to version 2 | Local chain, QMS Testnet for reads |
| [rpc/](rpc/) | V0.2: tests with endpoints that fail | Local chain |
| [compatibility/](compatibility/) | V0.2: browser tests in three engines with a stand-in wallet | Local chain |
| [deployment/](deployment/) | V0.2: every page and API of the live site before and after the push, and of the new build | Live site, local build, both reading QMS Testnet |
| [security/](security/) | V0.3: [Recovery V2](security/recovery-v2-check.txt) and [contract size](security/contract-size.json). V0.2: the older recovery draft (`recovery-prototype-check.txt`, `slither-recovery-prototype.txt`), scanners, mutation tests | Local |
| [pq-research/](pq-research/) | Post-quantum signatures: speed on this computer, checks by QMS nodes in read-only calls, and the prototype's tests (all V0.3), and a search for precompiles (V0.2) | Local computer, local EVM, QMS Testnet for calls |
| [v0.4/](v0.4/) | V0.4: see the [table below](#v04) | |
| [limitations.md](limitations.md) | What this evidence does not show | |
| [local/](local/) | The same demo on a local chain, for comparison | Local chain |

### V0.4

Nothing in this folder is a transaction on QMS Testnet.

| File | What it holds | Where it ran |
|---|---|---|
| [adversarial-before.txt](v0.4/adversarial-before.txt) | The new attack tests **before** the fixes of F-8 and F-9: 13 passed, 6 failed | Local EVM |
| [mutation-v2-first.txt](v0.4/mutation-v2-first.txt) | First mutation run of Recovery V2 in V0.4: 115 of 116 caught, one could not be applied | Local EVM |
| [rehearsal-fork.json](v0.4/rehearsal-fork.json) | Deployment of version 2, move from version 1, freeze and recovery | A copy of QMS Testnet on one computer |
| [browser-v0.3-new-logo.txt](v0.4/browser-v0.3-new-logo.txt) | Browser tests of V0.3 with the new logo | Local chain |
| [pq-precompiles.json](v0.4/pq-precompiles.json) | Search for post-quantum precompiles | QMS Testnet, read-only calls |

## Check it yourself

```bash
npx tsx scripts/verify-migration.mts evidence/migration-case-01.json
```

This needs no key. It reads QMS Testnet again and prints PASS, FAIL or UNKNOWN for each transfer. `scripts/reproduce.sh` runs the local tests and then this check.

Refusals, such as "the old key is refused", come from `eth_call`. They were not broadcast, so they have no transaction.

## Source verification

All five contracts are verified on QMSScan with a full match, compiler 0.8.30:
[factory](https://testnet.qmsscan.io/address/0x555453979B356cD64E98365cA3D80C95B2E48fD1),
[account implementation](https://testnet.qmsscan.io/address/0xd77644d83AA7d93b75Ecb26aa851a9e72DfA40fd),
[ECDSA validator](https://testnet.qmsscan.io/address/0x428dDF2A39D229fe4d630328F00C08327003F3Bf),
[QTA](https://testnet.qmsscan.io/address/0x3171851c45E39AFff06fB5aA796C6244a4cF335e),
[QTB](https://testnet.qmsscan.io/address/0x07D020f9bFAf17a71F6fbD4bb90a23D4ebDeD1A6).

## Test cases

IDs come from the project's test plan. Contract tests carry the ID in their name.

| Area | IDs | Checked by |
|---|---|---|
| Account creation | ACC-01 to ACC-03 | `Account.t.sol` |
| Signatures | AUTH-01 to AUTH-08 | `Account.t.sol`, fuzz tests |
| Recovery | REC-01 to REC-08 | `Recovery.t.sol`, testnet demo |
| Freeze | FRZ-01 to FRZ-03 | `Recovery.t.sol` |
| Migration | MIG-01 to MIG-06 | `chain.test.ts`, fuzz test for MIG-02 |
| Remaining approvals | MIG-07 | Scanner test in `chain.test.ts`, testnet demo |
| Finality | FIN-01 to FIN-04 | `logic.test.ts` |
| Interface | UI-01 to UI-03 | `app.spec.ts`, `logic.test.ts`, `chain.test.ts` |
| Network | QMS-01 to 03, 05 to 15 | `logic.test.ts`, `chain.test.ts`, `regression.test.ts`, contract tests |

Not covered by a dedicated test:

| ID | State |
|---|---|
| QMS-04 blob transactions | QGuard never sends them. Not tested |
| QMS-16 own node | QGuard runs no node, so reports always say `RPC_OBSERVED` |
