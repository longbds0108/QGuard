# From version 1 to version 2

State on 2026-12-24, branch `v0.4`. **Nobody can move on QMS Testnet today, because version 2 is not deployed.** The way is built in the SDK and in the app, and was tried on local chains and on a [copy of QMS Testnet](deployment-readiness.md#rehearsal) with the real version 1 contracts.

**The address changes.** A version 1 account is an ERC-1167 clone. Its code points to one implementation for good, and there is no upgrade path. So version 2 is a new account at a new address, and the assets are sent there. Everybody who pays the old address has to learn the new one.

## What moves

| | Moves | What to do |
|---|---|---|
| Native QMS, standard ERC-20 tokens | Yes | Signed batches |
| Tokens that keep a fee, or change balances on their own | No, refused | By hand, with the token's own rules in mind |
| NFTs | No | By hand, with a signed call |
| Allowances given by the old account | No | Give new ones from the new account. Old ones end with a call from the old account. |
| Roles, ownership, names, staked positions, open orders | No | End or transfer each one first |
| Guardians, veto key, delays | No | Chosen anew when the account is created |
| Signatures and messages of the old account | No | Worthless for the new one |
| Whatever arrives at the old address later | No | Keep the old account's key and guardians, and move again |

## Before anything is sent

| Step | Check | In the SDK |
|---|---|---|
| 1. Inventory | Balances at one block, approvals, and what could not be read. "Unknown" is never shown as zero. | `scanAccount` |
| 2. New account | Owner key and veto key each sign a challenge, so both really exist | `recoveryOperations.createAccount` |
| 3. Compatibility | Chain, genesis, instance ID, and the code of factory and implementation match the manifest. The source is a version 1 account, the destination a version 2 account. | `identifyAccount`, `requireAccount` |
| 4. Destination | Owner key, veto key, guardians, threshold and both delays on chain are what the owner chose, and the account is not frozen. The old owner key has no part in it. | `destinationProblems` |
| 5. Test of the recovery | Worth doing before large amounts: freeze and unfreeze once, and let the veto key show life once. That proves the keys work. | By hand |
| 6. Simulation | Each transfer alone, then all together as the account | `planAccountMove` |
| 7. Gas | An estimate before signing, the exact quote after | `planAccountMove`, `quoteTransaction` |

The plan stops with a reason if one of steps 3, 4 or 6 fails.

## Sending

The old account signs batches of transfers with its own `executeBatchSigned`. Any wallet can send them and pays the gas, so all QMS can leave the account.

- **A batch runs completely or not at all.**
- **A batch can run once.** Its nonce is used up, whoever sends it and however often.
- Tokens go first, QMS last.
- A batch stays below 4 million gas. More assets become more batches.

## If it stops halfway

`resumeAccountMove` needs only the saved plan and the chain. It works on another computer. It finds the block of a batch by its nonce, because the public endpoint of QMS returns events for only 100 blocks at a time.

| State | Meaning | Next |
|---|---|---|
| `pending` | The nonce is unused | Sign and send. Sending the same batch twice is harmless. |
| `awaiting-finality` | Ran, not final yet | Wait |
| `verified` | Final, and the events show every planned amount | Done |
| `superseded` | The nonce went to something else, for example a freeze | The batch never runs. Plan the rest again: `unmoved` |
| `failed` | Ran, but the amounts are wrong | Stop and look |
| `unknown` | The network could not be read | Send nothing, ask again |

Between two batches, both accounts are complete accounts. What was sent has the new protection, the rest keeps the old one. There is no state in which assets belong to nobody.

If the old key is stolen during the move, guardians of the old account can freeze it, and what has already moved is safe. The rest falls under the [open findings](audit/recovery-v2/findings.md) of the deployed contracts.

## Done means final

A move counts as finished only when every batch is `verified`: the transaction is in the finalized chain and the token events in it show the exact amounts from the old to the new account.

## Tested

[versions.test.ts](../packages/sdk/test/versions.test.ts), against both contracts on a local chain:

| Case | Result |
|---|---|
| Two tokens and all QMS in one batch | Verified after finality, old account empty. Estimated 244,466 gas, used 159,303 ([record](../evidence/sdk/v1-to-v2-local.json)) |
| A batch 700 blocks after the plan, through an endpoint with the limits of the QMS one | Found and verified |
| Crash after the first of three batches | Sending it again is refused with `InvalidNonce`; the others continue |
| A freeze used the nonce of a batch | `superseded`; planned again and finished |
| Destination with another veto key or delay, a version 1 account, no account at all | Refused |
| The old owner key is a guardian of the new account | Refused |
| A token that keeps a fee | Refused |
| A token that starts to keep a fee after the plan | `failed`, not counted as moved |
| Network gone while resuming | `unknown`, nothing offered for sending |

The search for a used nonce was also tried once, read-only, on an account of the demo on QMS Testnet: three nonces found in 4.8 seconds.

## In the app

"Move to V2" leads through twelve steps. Behind each is a check, not only a page.

| # | Step | Goes on only if |
|---|---|---|
| 1 | Find version 1 accounts | The account's code is the one in the manifest |
| 2 | Look at its assets | Balances could be read. What could not is "unknown", never zero |
| 3 | Look at approvals | They are listed with a warning that they do not move |
| 4 | Create the version 2 account | It exists and is final |
| 5 | Check the policy | It is what the owner chose, on chain |
| 6 | Make a plan | The old owner key has no part in the new account |
| 7 | Simulate | Every transfer works alone and all work together |
| 8 | Show fee, assets and warnings | – |
| 9 | Move in batches | The state was read again right before signing, and the destination is not frozen |
| 10 | Follow until final | The batch is in the finalized chain |
| 11 | Compare | The events show the exact amounts. Balances of both accounts are read at a final block |
| 12 | Report | `VERIFIED` only if nothing is missing. Otherwise it lists what is |

After a reload the page starts with what the chain says, not with what it remembers. If the state is unknown, it offers nothing to send.

**What the wizard warns about:** NFTs, staked positions, approvals, roles, and tokens it cannot read. It does not look for them everywhere, so the report also names what was not checked.

A test ([v2.spec.ts](../apps/web/e2e/v2.spec.ts)) breaks a move on purpose: the wallet sends the batch and never answers, the page is loaded again, and in a second move something else uses up the nonce of a batch. Nothing was sent twice, and the rest could be planned again. The test found one real mistake: after a second plan had finished, a reload showed the first, overtaken one as "not complete". Fixed.

## Before this can be used

1. The owner's approval of a deployment, see [deployment readiness](deployment-readiness.md)
2. The deployment and its manifest
3. A run on QMS Testnet with test accounts and a real wallet, see the [plan](real-wallet-testing.md)
4. For anything of value: an independent audit
