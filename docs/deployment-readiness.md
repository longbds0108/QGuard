# Deployment of Recovery V2 on QMS Testnet: readiness

State on 2026-12-24, branch `v0.4`. **Prepared, not deployed.** Deploying needs the approval of the project's owner for one exact commit. There is no plan for a mainnet, and nothing here is for real assets.

| Part | State |
|---|---|
| Deployment script, with a dry run | Ready. Dry run against QMS Testnet: **PASSED** |
| Rehearsal on a copy of QMS Testnet | **PASSED**, 16 of 16 checks ([record](../evidence/v0.4/rehearsal-fork.json)) |
| Source verification script | Ready, **NOT TESTED** on QMSScan for version 2 |
| Deployment itself | **BLOCKED**: waits for approval |
| Smoke test after deployment | Ready. Same steps as the rehearsal |
| Independent audit | **NOT AUDITED** |

## What gets deployed

| Contract | Size | Limit |
|---|---:|---:|
| `AccountFactoryV2`, creation code. Creates the implementation too | 24,471 bytes | 49,152 |
| `QGuardAccountV2`, runtime code | 20,971 bytes | 24,576 |

One transaction. It uses the ECDSA validator that version 1 deployed, after comparing its code. solc 0.8.30, Prague, 10,000 runs, legacy pipeline, the same as version 1. QMS runs Osaka, which includes Prague.

Neither contract has an owner. **They cannot be changed, paused or removed afterwards.** A mistake means a new deployment and another move.

## Cost

Measured in the rehearsal:

| | Gas |
|---|---:|
| Deployment | 5,079,321 of 36,000,000 in a block |
| Create an account | 430,887 |
| Move three assets in one batch | 159,267 |
| A whole recovery: propose, approve, confirm, execute | 611,841 |

At the fee of that moment, the deployment costs at most 0.00051 test QMS.

## Rehearsal

```bash
npx tsx scripts/rehearse-v2.mts fork
```

Copies QMS Testnet to this computer with the real version 1 contracts and test tokens, deploys version 2 there and goes through everything: create both accounts, move three assets, refuse what one party tries alone, replace a guardian, freeze, recover, and install the new key. Nothing is sent to QMS Testnet.

## Procedure

**Before**

1. The owner approves scope, commit and [remaining risks](security-review-v0.4.md#what-remains) in writing.
2. The tree is clean, on that commit, and CI is green.
3. The deployer is a keystore made for testing, with test QMS from the faucet.
4. `scripts/preflight.sh`: network, genesis and RPC.
5. The rehearsal again, on the same day.

**Deploy**

```bash
scripts/deploy-v2.sh testnet <keystore>
QGUARD_V2_APPROVED_COMMIT=<commit> scripts/deploy-v2.sh testnet <keystore> --broadcast
```

The first line is a dry run. The second refuses another commit, a changed tree, another chain or genesis, a validator with other code, and a second deployment. It writes `deployments/19480-v2.json` with addresses, code hashes, instance ID and transaction.

**After**

```bash
npx tsx scripts/rehearse-v2.mts check
scripts/verify-contracts.sh v2
npx tsx scripts/rehearse-v2.mts smoke
QGUARD_V2_APPROVED_COMMIT=<commit> npx tsx scripts/rehearse-v2.mts testnet <keystore>
```

| Command | Sends | Shows |
|---|---|---|
| `check` | Nothing | The code on chain is the code of this commit |
| `verify-contracts.sh v2` | Source code to QMSScan | Anyone can read the source |
| `smoke` | Nothing, runs on a copy | The deployed contracts work |
| `testnet` | Test transactions. Takes more than ten minutes, because it waits out the recovery delay | The same on QMS Testnet, with a real delay and finality |

The manifest has to be committed before `testnet`, because that needs a clean tree. That new commit needs its own approval, which can be given together with the first.

**The site**

1. Build a preview with the content of `deployments/19480-v2.json` in `NEXT_PUBLIC_RECOVERY_MANIFEST` and go through the [real wallet plan](real-wallet-testing.md).
2. Only then set it for the public site.

## Rollback

Contracts cannot be taken back. The site can:

1. Remove `NEXT_PUBLIC_RECOVERY_MANIFEST` and build again, or promote the previous deployment on Vercel.
2. The version 2 pages then explain what they are and offer nothing to sign. Version 1 is untouched.
3. Accounts that exist keep working through the SDK, and their owners can move assets out. **Say so publicly, with the reason.**

The state after a rollback is a test of its own, "without version 2" in [v2.spec.ts](../apps/web/e2e/v2.spec.ts), on a real build without the variable.

## Version 1 and version 2 side by side

| Check | Result | Evidence |
|---|---|---|
| Version 1 addresses, code and manifest unchanged | **PASSED** | [deployments/19480.json](../deployments/19480.json), unchanged since `a9ec96f` |
| Another instance ID and signing domain, so no signature works on both | **PASSED** | Rehearsal, `test_signaturesBelongToOneAccount` |
| The app and SDK never use the ABI of the other version | **PASSED** | `versions.test.ts`, `recovery.test.ts` |
| Version 1 pages work with and without version 2 | **PASSED** locally | Browser tests |
| Assets move from 1 to 2 | **PASSED** on a copy | Rehearsal |
| Assets move back from 2 to 1 | Possible with a signed call. No wizard | – |
| Plans saved by the V0.3 site stay readable | Same storage format, only added fields | App tests |

## What a testnet deployment risks

- Weaknesses that nobody found yet. The code has no independent review.
- People might take a deployment for approval. Pages and README have to keep saying "experimental" and "not audited".
- A restart of QMS Testnet removes everything. The app notices the other genesis and stops sending.
