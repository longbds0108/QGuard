# Recovery V2: material for an independent audit

**No independent audit has been done.** Everything here was written and tested by the project itself. Recovery V2 is a prototype. It is not deployed, no account uses it, and the contracts on QMS Testnet are unchanged and keep their [open findings](findings.md).

| Document | Content |
|---|---|
| [Authorization matrix](authorization-matrix.md) | Who may do what: deployed contracts, V0.2 draft, Recovery V2 |
| [Threat model](threat-model.md) | One party compromised, two parties, denial of service, races, downgrade |
| [Findings](findings.md) | Seven findings with a test that shows each one, and what was done |
| [Assumptions and limitations](assumptions-and-limitations.md) | What has to be true, and what the design does not do |
| [Contract size](contract-size.md) | Where the bytes go, compiler settings, gas before and after |
| [Test results](test-results.md) | Fuzzing, state machine, exhaustive search, mutations, Slither, and how to repeat them |
| [Test vectors](test-vectors.json) | One signed message of each of the nine types, with hashes and signatures |
| [From version 1 to version 2](migration.md) | How assets move to a new account |

## Scope

[contracts/prototypes/recovery-v2](../../../contracts/prototypes/recovery-v2), 644 lines without comments and blanks. Solidity 0.8.30, EVM version Prague, 10,000 optimizer runs, legacy pipeline.

| File | Role |
|---|---|
| `QGuardAccountV2.sol` | Signed calls, key rotation, policy change by two parties, ERC-1271 |
| `RecoveryModuleV2.sol` | Proposals, confirmation, veto, delays, sign of life |
| `PolicyModuleV2.sol` | Guardians, veto key, freeze votes, separation of the parties |
| `AccountStorageV2.sol` | State, owner authorization, validator approval |
| `AccountFactoryV2.sol` | Deploys accounts as ERC-1167 clones |
| `IQGuardAccountV2.sol` | Shared types and events |

It also uses [`ECDSAValidator.sol`](../../../contracts/src/validators/ECDSAValidator.sol), which is the deployed one, and OpenZeppelin Contracts 5.6.1. The folder `recovery-v2-draft` is the older design from V0.2. It is kept only as a baseline and is not in scope.

## Architecture

An account has three parties:

| Party | What it is | How it acts |
|---|---|---|
| Owner key | An ECDSA key, checked by a validator contract | Signs messages. Anyone may send them. |
| Veto key | An address: a second wallet, a hardware key or a contract | Sends its own transactions |
| Guardians | 3 to 7 addresses. The threshold is a majority and less than all | Each sends its own transactions |

The rule behind everything else: **replacing one party takes the active agreement of the other two. Silence is never agreement**, with one exception that an owner can turn off when creating the account.

| Replaced | By | How |
|---|---|---|
| Owner key | Guardians and veto key | `proposeRecovery`, `approveRecovery`, `confirmRecovery`, then `executeRecovery` after `recoveryDelay` |
| Guardians | Owner key and veto key | `approvePolicyChange`, sent by the veto key. Applies at once. |
| Veto key | Owner key and guardians | `approvePolicyChange`, sent by each guardian. Applies at the threshold. |

The owner key can also replace itself with `rotateValidator`. That changes who holds the owner's part, not the other two.

**The exception: both keys lost.** If neither the owner key nor the veto key shows a sign of life for `lossRecoveryDelay`, 30 to 180 days, guardians alone can install a new key. Without this, two lost keys lock the account. With `lossRecoveryDelay = 0`, guardians can never act alone.

### States of a recovery

```mermaid
stateDiagram-v2
  [*] --> Open: a guardian proposes
  Open --> Approved: guardians reach the threshold, account freezes
  Approved --> Agreed: veto key confirms
  Agreed --> Executed: after recoveryDelay
  Approved --> Executed: after lossRecoveryDelay without a sign of life
  Open --> Closed
  Approved --> Closed
  Agreed --> Closed
  Executed --> [*]
  Closed --> [*]
```

The veto key may also confirm before the threshold. A proposal closes when the veto key refuses it, when guardians withdraw it at the threshold, when it expires, or when the key or the policy changes.

### States of a freeze

| State | Set by | Lifted by | Stops |
|---|---|---|---|
| None | | | |
| Owner | Owner key | Owner key, or guardians at the threshold | Calls and ERC-1271 |
| Guardians | Guardians at the threshold | Guardians at the threshold, or owner and veto key by replacing them, or an executed recovery | Also rotation and validator approval |

A policy change, a sign of life, a confirmation and a veto work in every state. Otherwise one party could use a freeze to keep the others from replacing it.

## Questions worth an auditor's time

- Is there a sequence in which one party alone changes `guardianSetVersion`, `vetoKey` or `validator`? The [exhaustive search](test-results.md#exhaustive-search) stops at five steps.
- `approvePolicyChange` has no nonce on purpose, see [F-6](findings.md#f-6). Can an unused signed change do harm later? It ends with its deadline, a rotation, a recovery or any other policy change.
- `_requireSeparateOwner` can read the key only for the built-in validator. What should another validator have to expose?
- Can the ballots for freezing, unfreezing, approving, withdrawing and policy changes be confused with each other in `_votes`?
- Are 30 days enough for `lossRecoveryDelay`, and is a sign of life by either key the right test for "not lost"?
- Slither cannot read OpenZeppelin's `ReentrancyGuardTransient`. Reentrancy needs a manual look.

## Not ready yet

- The decisions in [recovery-security.md](../../recovery-security.md#decisions-needed) belong to the owner of the project. An audit should start after them, on a fixed commit.
- The app has no screens for version 2 accounts. Showing a proposal, a sign of life that is due, and a policy change clearly is part of the security.
- Nothing ran on QMS Testnet.
