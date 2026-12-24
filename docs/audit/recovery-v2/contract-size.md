# Contract size

Measured by [scripts/contract-size.py](../../../scripts/contract-size.py) with solc 0.8.30, EVM version Prague. All numbers: [contract-size.json](../../../evidence/security/contract-size.json). Gas is from a local EVM.

## Result

| Account contract | Runtime | Free below 24,576 | Creation code | Factory creation code, limit 49,152 |
|---|---:|---:|---:|---:|
| Deployed | 19,805 | 4,771 (19.4%) | 20,952 | 23,351 |
| V0.2 draft | 24,428 | 148 (0.6%) | 25,582 | 28,024 |
| **Recovery V2** | **20,598** | **3,978 (16.2%)** | **21,717** | **24,098** |

The goal was 10% of free room. It is met with the same compiler settings as the deployed contracts.

## Where the bytes were

| Part | V0.2 draft | Recovery V2 |
|---|---:|---:|
| ABI coding, function table, compiler helpers | 7,058 | 6,303 |
| All other code | 17,370 | 14,295 |

The largest functions of Recovery V2 are `rotateValidator` (877), `_setPolicy` (854), `executeBatchSigned` (799), `proposeRecovery` (628) and `initialize` (566).

## What was changed

| Step | Saves |
|---|---:|
| Five functions for changing the policy became one: schedule, apply, object, approve and reset | Most of it, not measured alone |
| The last four fields that all owner messages share are encoded in one place | Not measured alone |
| Type hashes have no getter. They follow from the message types in the source. | 620 |
| Limits and reason codes have no getter | 483 |

**No check was removed to save space.** The policy functions went away because of findings [F-3](findings.md#f-3) and [F-6](findings.md#f-6), not for their size. New checks were added: the confirmation, the majority rule and the separation of the parties. A mutation test removes each rule and expects a failing test ([results](test-results.md#mutations)).

## Compiler settings

| Runs | Pipeline | Recovery V2 | V0.2 draft | Create account | Transfer | Rotate key | Execute recovery |
|---:|---|---:|---:|---:|---:|---:|---:|
| 1 | Legacy | 17,655 | 20,671 | 451,380 | 82,634 | 81,504 | 90,113 |
| 200 | Legacy | 17,912 | 21,027 | 451,100 | 82,304 | 81,223 | 89,598 |
| 1,000 | Legacy | 19,121 | 22,307 | 450,880 | 82,261 | 81,021 | 89,461 |
| **10,000** | **Legacy** | **20,598** | **24,428** | **450,477** | **82,182** | **80,861** | **89,407** |
| 1,000,000 | Legacy | 22,031 | 25,726 | 449,819 | 82,077 | 80,577 | 89,295 |
| 200 | Via IR | 14,862 | 17,524 | 448,634 | 81,734 | 80,298 | 88,372 |
| 10,000 | Via IR | 17,695 | 20,716 | 447,977 | 81,377 | 79,596 | 88,076 |

**The setting stays at 10,000 runs, legacy.** The IR pipeline gives smaller and cheaper code, but it is another code generator than the one behind the deployed contracts and all earlier results. Gas differs by about 1%. If a later feature needs room, 200 runs free another 2,686 bytes for 122 gas per transfer. An auditor should be told before such a change, because they review one exact bytecode.

## Splitting the contract

| Option | Effect | Decision |
|---|---|---|
| External library for the policy | The account would run library code by `delegatecall` | Rejected. The account has no `delegatecall` today, and that is a rule worth keeping. |
| Recovery module as its own contract | Smaller account | Rejected. The module would need the right to change the key, so its address becomes a fourth party. |
| ERC-7579 modules | Freely added parts | Rejected for now. A module that can be installed can also be installed by a thief. |
| One contract from four source files, as now | One code hash to check | **Kept** |

## Gas before and after

| Operation | Deployed | V0.2 draft | Recovery V2 |
|---|---:|---:|---:|
| Create account | 399,294 | 425,343 | 450,477 |
| Native transfer | 81,830 | 81,859 | 82,182 |
| Owner freeze | 77,353 | 77,381 | 77,738 |
| Rotate key | 73,446 | 76,140 | 80,861 |
| Propose recovery | 246,383 | 324,066 | 328,021 |
| Last approval, schedules and freezes | 76,824, does not freeze | 147,068 | 149,650 |
| Confirm by the veto key | – | – | 51,302 |
| Execute recovery | 68,587 | 85,432 | 89,407 |
| Veto by the veto key | – | 42,442 | 42,393 |
| New guardians, by owner and veto key | – | 162,456 | 166,157 |
| New policy by guardians, first and last vote | – | – | 102,532 and 178,815 |
| New policy after waiting | – | 238,415 and 129,523 | Not possible any more |
| Sign of life by the owner key | – | – | 75,795 |

An everyday transfer costs 0.4% more than today. Rotation costs 10% more, because the new key is compared with veto key and guardians. A whole recovery with two guardians costs 618,380 gas instead of 391,794.
