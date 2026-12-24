# Scope for an independent audit

**No independent audit has been done.** This page is for whoever does one. It says what to look at, what the project already checked, and what it knows to be weak.

## In scope

Solidity 0.8.30, EVM version Prague, 10,000 optimizer runs. Lines without comments and blanks:

| File | Lines | Role |
|---|---:|---|
| [QGuardAccount.sol](../contracts/src/QGuardAccount.sol) | 243 | Account: signed calls, key replacement, ERC-1271 |
| [modules/RecoveryModule.sol](../contracts/src/modules/RecoveryModule.sol) | 116 | Guardian recovery with a delay |
| [modules/PolicyModule.sol](../contracts/src/modules/PolicyModule.sol) | 76 | Guardians and freeze votes |
| [modules/AccountStorage.sol](../contracts/src/modules/AccountStorage.sol) | 72 | State, authorization, validator approval |
| [AccountFactory.sol](../contracts/src/AccountFactory.sol) | 31 | Deploys accounts as ERC-1167 clones |
| [validators/ECDSAValidator.sol](../contracts/src/validators/ECDSAValidator.sol) | 21 | Checks the key's signature |
| Interfaces | 63 | |

These are the files at the deployment commit `a9ec96ff2a22c2aaeb844823c4d6d1c331fc6f1f`. They have not changed since. If the [recovery change](recovery-security.md) is adopted first, audit [Recovery V2](audit/recovery-v2/README.md) instead. It has its own scope, threat model, findings and test vectors.

Second priority, about 1,200 lines of TypeScript in [packages/sdk/src](../packages/sdk/src): `migration.ts`, `rpc.ts`, `finality.ts`, `deployment.ts` and `operations.ts` decide whether something may be signed, sent again or called final.

Out of scope: `TestToken.sol`, the landing page, and [research/pq](../research/pq).

## Deployed contracts

QMS Testnet, chain 19480, genesis `0xd6cc3645464c52b28689279443579352b41211474f0ed14b1fb9115b341cc8dc`. Sources are verified on QMSScan. Code hashes are in [deployments/19480.json](../deployments/19480.json).

| Contract | Address |
|---|---|
| AccountFactory | `0x555453979B356cD64E98365cA3D80C95B2E48fD1` |
| QGuardAccount, implementation | `0xd77644d83AA7d93b75Ecb26aa851a9e72DfA40fd` |
| ECDSAValidator | `0x428dDF2A39D229fe4d630328F00C08327003F3Bf` |

No contract has an owner, an administrator or an upgrade path.

## Dependencies

| Dependency | Version | Used for |
|---|---|---|
| OpenZeppelin Contracts | 5.6.1, `5fd1781b1454fd1ef8e722282f86f9293cacf256` | `Clones`, `ECDSA`, `EIP712`, reentrancy guard |
| forge-std | 1.18.0, `429be6ed31a005436cf769b5919680a53d3cefac` | Tests only |
| viem | 2.58.15 | SDK and app |
| wagmi, Next.js, React | 3.7.12, 16.5.3, 19.3.1 | App |

`package-lock.json` fixes all others.

## Rules that must hold

1. Assets leave only through a call signed by the current key, for this account, chain, deployment, nonce and key epoch, before its deadline.
2. The key changes only when the current key signs and the new key proves itself, or when enough guardians approve and the delay passes.
3. Each key change voids all earlier signatures, proposals and validator approvals.
4. The current key can cancel any recovery until it is executed.
5. A frozen account sends nothing. The key cannot lift a guardian freeze.
6. An account always has 3 to 7 different guardians and a threshold of at least 2 that they can reach.
7. A validator other than the built-in one needs the key's approval of its exact code, and two days.
8. Nobody can initialize an account twice, or the implementation at all.

## Assumptions

- ECDSA over secp256k1 and Keccak-256 are secure. The account is not quantum-resistant.
- `block.timestamp` is right to within minutes. Delays are at least ten minutes.
- Fewer guardians than the threshold are hostile, or the owner reacts within the delay.
- The built-in validator is stateless and cannot change.
- The app and SDK do not trust a single answer about who may sign, but reads come from RPC endpoints and could be false.

## Known weaknesses

They are accepted for the testnet and described in the [threat model](threat-model.md#what-remains). The most serious one: a stolen key can block recovery for ever. All of them with tests: [findings](audit/recovery-v2/findings.md). The others with tests are named `test_limit_…` in [Limits.t.sol](../contracts/test/unit/Limits.t.sol).

## What the project checked itself

Results with commit, tools and output: [evidence/security](../evidence/security).

| Check | Covers |
|---|---|
| Foundry tests, fuzzing, invariants | All contracts |
| Echidna 2.4.0 | The same invariants with a second fuzzer. Each run also has to find a planted bug in a copy. |
| Slither 0.11.6 | Contracts |
| Semgrep 1.190.0 | Contracts, TypeScript, Python, CI |
| Gitleaks 8.30.1 | The whole Git history |
| OSV-Scanner 2.8.1, `npm audit` | Dependencies |
| Mutation tests | Contracts, recovery prototype, SDK |

### Slither results

No high finding. Each remaining one was read:

| Finding | Where | Assessment |
|---|---|---|
| `unused-return`, medium | `ECDSAValidator.isValidSignature` | The third value only describes the error. The error itself is checked. |
| `calls-loop`, low | `QGuardAccount._call` | A signed batch. One failing call reverts the whole batch, as intended. |
| `reentrancy-events`, low | `AccountFactory.createAccount` | The call goes to the account just made, which calls nobody. Only an event follows. |
| `timestamp`, low, four times | Deadlines, delays, expiry | Intended. See the assumption above. |
| `assembly`, `low-level-calls`, informational | `QGuardAccount._call` | The account has to call any address, and passes on the target's error. |

Slither could not analyze the three functions of OpenZeppelin's `ReentrancyGuardTransient`, which use transient storage. What it says about reentrancy is therefore incomplete. The tests cover reentrancy with contracts that try it.

## Questions worth an auditor's time

- Can a relayer make a signed call fail inside its target and still use up the nonce? The project thinks so, see `test_limit_relayerChoosesTheGas`. Is a gas field in the signed message worth it?
- Are the ballots for freezing, approving and cancelling separated from each other in every state?
- Can a proposal, a key rotation and a guardian change in the same block leave a state that no rule describes?
- Can the clone's storage be reached through any path other than the listed functions?
- Is `KeyPossession` enough to stop somebody else's key from being installed?

## How to reproduce

```bash
git clone --recurse-submodules <repository> && cd QGuard
scripts/reproduce.sh --e2e
python3 scripts/mutation-check.py
python3 scripts/mutation-sdk.py
```

Node 24 and Foundry 1.8.4 are needed, but no key. [scripts/security-scan.sh](../scripts/security-scan.sh) runs the scanners if they are installed.
