# Test results

Written and run by the project itself, on a local EVM. This is not an audit.

Output of the long checks, with commit and tools in the first lines: [recovery-v2-check.txt](../../../evidence/security/recovery-v2-check.txt). Repeat them with Foundry 1.8.4 and Python 3, in about eight minutes on an Apple M1:

```bash
scripts/recovery-check.sh result.txt
```

| Check | Amount | Result |
|---|---|---|
| Tests of the prototype | 88 | 88 pass |
| Randomized tests | 8 tests, 20,000 runs each | Pass |
| State machine | 100,000 random calls, 500 sequences of 200 | No difference |
| Exhaustive search | 48,396 states | No way out for one compromised party |
| Authorization matrix | 1,836 combinations | As in the [table](authorization-matrix.md) |
| Mutations | 108 | 108 caught |
| Slither 0.11.6 | 102 detectors | 11 results, all read, see below |

## Which test does what

| File in [contracts/test/prototype](../../../contracts/test/prototype) | Content |
|---|---|
| `Findings.t.sol` | Shows each [finding](findings.md) on the code that has it, and the fixes of F-5 and F-6 |
| `RecoveryV2.t.sol` | One, two or three parties compromised or lost; time limits; votes; policy signatures |
| `AuthorizationV2.t.sol` | Every function with every kind of sender and signature |
| `StateMachineV2.t.sol` | Comparison with a second, simpler implementation of the rules |
| `SingleCompromiseV2.t.sol` | Exhaustive search |
| `AccountV2.t.sol` | Rules shared with the deployed account: calls, batches, replay, reentrancy, validators |
| `GasV2.t.sol` | Gas, compared with [recorded numbers](../../../contracts/snapshots/RecoveryV2.json) |

## State machine

The model keeps plain lists of votes and proposals, without hashes or rounds. Owner, thief, veto key, guardians and outsiders act in random order while time passes. Before each action the model says whether it must work. After it, the complete state is compared. A missing rule shows up like a rule too many.

At the end of every sequence each pair of parties has to be able to replace the third. A separate test makes sure that all 14 kinds of outcome really occur, so that the random actors do not only produce refusals.

## Exhaustive search

Not random: every order of everything one compromised party can do, five steps deep, from three starting points: nothing going on, an honest recovery half way, a guardian freeze. After **every** step, the other two parties must still be in place and must be able to replace the compromised one.

| Compromised | States |
|---|---:|
| Owner key | 34,668 |
| Veto key | 2,510 |
| All guardians | 5,626 |
| All guardians, account without the path for lost keys | 5,592 |

A search that finds nothing may be blind. So one test gives it an attack that exists, guardians after 30 silent days, and it has to find it.

**Limit:** an attack that needs six or more steps, or a step that is not in the list, is not found by this.

## Mutations

[mutation-check.py](../../../scripts/mutation-check.py) removes or weakens one rule at a time and expects a failing test. In the first run, 18 of the mutations were not noticed: rules the prototype shares with the deployed account. Tests were added, and all 108 are caught now. One further mutation was dropped because it changes nothing: with a threshold that is a majority and below the number of guardians, "at least three guardians" already follows.

## Slither

| Result | Where | Assessment |
|---|---|---|
| `uninitialized-state`, high | `RecoveryModuleV2._proposals` | False positive. It is a mapping. `proposeRecovery` writes to it through a storage reference, which Slither does not follow. |
| `calls-loop`, low | `_call` | A signed batch. One failing call reverts all. |
| `reentrancy-events`, low | Both factories | The call goes to the account just made, which calls nobody |
| `timestamp`, low, five times | Deadlines and delays | Intended |
| `assembly`, `low-level-calls`, informational | `_call` | The account has to call any address and passes on its error |

Slither cannot read three functions of OpenZeppelin's `ReentrancyGuardTransient`, so what it says about reentrancy is incomplete. `test_aCallCannotEnterTheAccountAgain` covers it with a contract that tries.

## Not done

- Formal verification
- A second fuzzer. Echidna runs on the deployed contracts only.
- Anything by somebody who did not write the code
- Any run on QMS Testnet
