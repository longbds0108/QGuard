# SDK integration

**Alpha, 0.4.0-alpha.0.** Methods can change between versions. Not audited.

`qguard-sdk` is the logic of the QGuard app as a package. The app uses the same source, so there is no second copy that could behave differently. It lives in [packages/sdk](../packages/sdk) and is not published on npm.

It needs `viem` 2.58 or later as a peer dependency, and runs in browsers and Node 20 or later. Start with the [README](../packages/sdk/README.md).

| Example | Shows |
|---|---|
| [standalone](../packages/sdk/examples/standalone) | A project of its own that installs the package. Reads an account, and freezes it with a browser wallet. |
| [read-account.ts](../packages/sdk/examples/read-account.ts) | Network check, scan and account state |
| [verify-plan.ts](../packages/sdk/examples/verify-plan.ts) | Checks a saved migration and prints the report |
| [migrate.ts](../packages/sdk/examples/migrate.ts) | Moves assets, and continues after a crash without sending twice |

## Client

`createQGuardClient(options)` only reads. All options are optional:

| Option | Default |
|---|---|
| `rpcUrl` | The known QMS endpoints with failover, see [RPC resilience](rpc-resilience.md). A URL uses that endpoint alone; a list has the main one first. |
| `reader` | A viem public client. Without failover unless `createReader` made it. |
| `deployment` | The deployment on QMS Testnet, [deployments/19480.json](../deployments/19480.json) |
| `explorer` | QMSScan, used to find tokens and approvals |

| Group | Method | Returns |
|---|---|---|
| `network` | `checkCompatibility()` | Chain ID, genesis and contract code against the manifest, as a `status` |
| | `getHealth()` | Every endpoint with its state, and whether they agree about final blocks |
| | `verifyChainId()`, `verifyGenesis()` | `true` or `false` |
| `scanner` | `scanAccount(address, extraTokens?)` | Everything below in one read |
| | `getAssets`, `getKnownApprovals`, `detectKeyExposure` | One part, with the coverage where it matters |
| | `getScanCoverage(address)` | What could and could not be read |
| `account` | `getAccount(address)` | Key, epoch, nonce, guardians, freeze state |
| | `getNonce`, `getKeyEpoch`, `getValidator` | One part |
| | `predictAccountAddress(setup, salt)` | The address before it exists. Send nothing to it yet. |
| `migration` | `createMigrationPlan({ source, destination, assets })` | A plan made at one block. Valid for 24 hours. |
| | `simulateMigration(plan)`, `estimateMigrationFee(plan)` | Whether each transfer would work, and the highest fee |
| | `resumeMigration(plan)` | The plan brought up to date from the chain, and the `next` transfer |
| | `verifyMigration(plan)` | The same, with `verified` |
| | `exportMigrationReport(progress)` | The report as an object, JSON and Markdown |
| `finality` | `getFinalizedBlock()` | The finalized head |
| | `getTransactionStatus(hash)` | Pending, awaiting finality, final, reverted, unknown |
| | `waitForFinality(hash, options?)` | Waits until it is final. Check `state`: a reverted transaction can be final too. |
| | `verifyCanonicalReceipt(hash)` | Whether the receipt is in the finalized chain |

An empty list or a missing balance means nothing without the coverage. `null` is always "could not be read", never zero.

## Actions

`createQGuardActions(client)` prepares changes. Every method checks the network first and returns an unsigned `Operation`:

```ts
interface Operation {
  name: string;
  account: Address;
  signatures: { by: Address; typedData: unknown }[];
  toTransaction(signatures): { to, data, value };
}
```

| Method | Signatures needed | Who may send it |
|---|---|---|
| `createAccount(setup, salt?)` | The new key, as proof that it is held | Anyone |
| `executeSignedCall(account, { target, value, data })` | Current key | Anyone |
| `rotateValidator(account, newSigner)` | Current key, then new key | Anyone |
| `updateGuardians(account, { guardians, threshold })` | Current key | Anyone |
| `freezeAccount(account)`, `unfreezeAccount(account)` | Current key | Anyone |
| the same with `"guardian"` | None | A guardian. Counts as one vote. |
| `proposeRecovery(account, newSigner)`, `approveRecovery(account, id)` | None | A guardian |
| `cancelRecovery(account, id)` | Current key | Anyone |
| the same with `"guardian"` | None | A guardian. Counts as one vote. |
| `finalizeRecovery(account, id)` | None | Anyone, after the delay |

`prepareTransaction(operation, from, signatures)` checks who signed, simulates the call and adds gas, fees and nonce. `prepareTransfer(plan)` does the same for the next transfer of a plan.

`rotateValidator` changes the ECDSA key. Another validator contract cannot be chosen here, because none exists.

`proposeRecovery` cannot check that anyone holds the new key. Confirm the address with its owner first.

## Sending safely

The wallet sends, so the SDK cannot stop an application from sending twice. These rules do:

1. Save the plan with `askedStep` **before** asking the wallet, and with `sentStep` after it answers.
2. After any error, call `resumeMigration` with the saved plan. It looks for the transfer on chain, also under a nonce the wallet chose itself.
3. Treat only an error for which `provesNothingSent(explain(error))` is true as "not sent". A timeout or a lost connection proves nothing.
4. Offer a transfer again only when a step is `resendable`, and only after a person checked the wallet's own history.
5. Treat a step that is `unknown` and not `resendable` as still open. The transfer may wait for its block. Ask again later instead of ending the migration.
6. Call `requireWalletNetwork(wallet, deployment)` before asking for a signature. A wallet uses its own endpoint, which could be on another network with the same chain ID.

[migrate.ts](../packages/sdk/examples/migrate.ts) follows them. For the fourth it stops, because that needs a person.

## Account versions

| Version | State | ABI | Manifest |
|---|---|---|---|
| `"1"` | Deployed on QMS Testnet. Everything above works with it. | `accountAbi`, `factoryAbi` | `testnetDeployment`. A manifest without `accountVersion` is version 1. |
| `"2"` | **Prototype, unaudited, not deployed.** For local tests only. | `accountAbiV2`, `factoryAbiV2` | None is included |

**The SDK never picks an ABI from what an address claims.** `identifyAccount(reader, deployments, address)` reads the account's code, takes the implementation address out of it, and looks for a manifest that names this implementation. Then it compares chain, implementation code, instance ID and the version in the account's signing domain.

| `status` | Meaning |
|---|---|
| `recognized` | Fits a manifest you gave. `version` and `deployment` say which. |
| `not-an-account` | Another contract, or no code |
| `unknown-implementation` | Looks like an account, but no manifest knows its code. It is not read with another version's ABI. |
| `not-initialized` | Nobody can use it. Send nothing there. |
| `mismatch` | The manifest and the chain disagree |

`requireAccount(reader, deployments, address, version)` does the same and throws. `createQGuardClient` and `createQGuardActions` work with version 1 only, and answer `UNSUPPORTED_ACCOUNT_VERSION` for a version 2 manifest. A signature for one version means nothing to the other, because the version is part of the signed domain.

### Version 2 client

`createRecoveryClient({ deployment, legacy, rpcUrl, explorer })` needs the manifest of a version 2 deployment. None is included, because there is none on QMS Testnet.

| Method | Gives |
|---|---|
| `checkCompatibility`, `identify`, `getAccount` | Network check, version of an account, its state at one block |
| `getRecoveryPolicy`, `getGuardians`, `getFreezeVotes` | Who has to agree to what, and who voted |
| `getHistory` | Typed events, oldest first. `problem` names blocks that could not be searched. |
| `getRecoveryRequests` | Every recovery with its status: `collecting`, `needs-veto-key`, `waiting`, `ready`, `executed`, `cancelled`, `expired` or `stale` |
| `getPolicyChanges` | Changes of guardians or veto key that guardians voted on. The content is recovered from the first vote and shown only if it gives the hash on chain. |
| `buildAccount`, `buildRecoveryRequest`, `buildPolicyChange`, `buildFreeze`, `buildSignOfLife`, `buildKeyRotation` | Unsigned operations. `operation.signatures` says which key signs what. |
| `simulate` | Checks the signatures, runs the call, returns a transaction for your wallet |
| `waitForFinality` | The same as for version 1 |
| `planMove`, `resumeMove`, `buildMoveBatch`, `reportMove` | A move from version 1, from the plan to a report that says `VERIFIED` only if everything arrived |

What guardians and the veto key send themselves (`approveRecovery`, `confirmRecovery`, `vetoRecovery`, `executeRecovery`, `voteCancelRecovery`, `voteFreeze`) is in `recoveryOperations`. `RECOVERY_DEFAULTS` holds the values the project's owner decided: 10 minutes delay on the testnet, guardians alone off, 90 days when turned on. `setupProblems` and `policyProblems` name what the contract would refuse, before anybody signs.

**Moving from version 1 to 2:** `planAccountMove`, `nextBatch`, `batchOperation`, `resumeAccountMove`, `isMoveVerified`. The address changes. See the [strategy](migration-v1-v2.md).

**Post-quantum validators later.** A validator is not an account version. `describeValidator(reader, deployment, address, records)` compares the code of a validator with records you give it. Only the built-in ECDSA validator is `supported`. A record with the status `research` never is.

**Coming from 0.2.0 or 0.3.0:** nothing has to change for version 1. For version 2, `recoveryOperations.changePolicy` now needs a random challenge when the veto key changes, because the new key has to prove that somebody holds it.

## Errors

The methods above reject only with a `QGuardError`. Decide on `code`; the message is written for people and can change. The original error is in `cause`.

| Code | Meaning |
|---|---|
| `INVALID_INPUT` | An address or value cannot be used |
| `NOT_DEPLOYED`, `WRONG_CHAIN`, `GENESIS_MISMATCH`, `CODE_MISMATCH` | This is not the network or the contracts of the manifest. A testnet restart shows up as `GENESIS_MISMATCH`. |
| `RPC_UNREACHABLE`, `RATE_LIMITED` | The endpoint failed. Says nothing about the chain. |
| `RPC_READ_ONLY` | Only a backup endpoint answers. Reading works, nothing can be prepared for sending. |
| `RPC_CONFLICT` | Endpoints show different final blocks, so none is believed |
| `NOT_A_QGUARD_ACCOUNT`, `UNSUPPORTED_VALIDATOR` | The account is not one this SDK can work with |
| `UNSUPPORTED_ACCOUNT_VERSION` | The account, manifest or message belongs to another account version. New in 0.3 |
| `PLAN_REJECTED` | The plan expired, is blocked, or no longer fits the balance |
| `SIGNATURE_MISSING`, `WRONG_SIGNER` | Signatures do not match the operation |
| `REJECTED_BY_USER`, `INSUFFICIENT_FUNDS`, `UNSUPPORTED_TRANSACTION` | Refused before anything was sent |
| `CONTRACT_REJECTED` | The contract refused. `contractError` has the name of its error. |
| `TIMEOUT` | Not final yet. Never a reason to send again. |
| `UNKNOWN` | Anything else |

## Lower-level parts

The functions behind these methods are exported too, for example `scanAccount`, `buildPlan`, `reconcileStep`, `observeTx`, the ABIs (`accountAbi`, `factoryAbi`, `testTokenAbi`), and the namespaces `operations` and `typedData`. The app uses them directly. They may throw viem errors; `toQGuardError` converts those.

## Tests and publishing

```bash
npm test -w qguard-sdk
```

This builds the package and tests the build against the real contracts on a local chain: account creation, migration with a crash in between, key replacement, freeze, recovery, and error codes. The tests also compare the ABIs and addresses with the compiled contracts and the manifest, and check that the SDK never called a method that signs or sends.

```bash
npx tsx scripts/check-package.mts
```

This packs the SDK, installs it in an empty project and uses it from there. [The last run](../evidence/sdk/package.txt) covered:

| | Checked |
|---|---|
| viem | 2.58.0, the oldest allowed, and 2.58.15 |
| TypeScript | 5.9.3 and 7.1.2, with `NodeNext` and `Bundler` resolution |
| Node | 20.20 and 24.18, with `import` and `require` |
| Browsers | Chromium, Firefox and WebKit, reading from QMS Testnet |
| Size | 452 KB bundled, 139 KB with gzip, viem included |

Signing in a real browser wallet is not part of it.

`"private": true` in the package file blocks publishing by accident. Remove it only when the owner decides to publish.
