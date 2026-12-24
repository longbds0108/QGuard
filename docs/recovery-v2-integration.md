# Recovery V2 in the app

State on 2026-12-24, branch `v0.4`. **EXPERIMENTAL and NOT AUDITED. The contracts are not deployed on QMS Testnet, so the public site shows these pages with sending off.** Everything below was tried on local chains and on a copy of QMS Testnet.

## Turning it on

The app needs the manifest of a version 2 deployment. Its content is given at build time:

```bash
NEXT_PUBLIC_RECOVERY_MANIFEST="$(cat deployments/19480-v2.json)" npm run build
```

Without it, or if its genesis differs from the network of the site, the pages explain what version 2 is and offer nothing to sign. That is also the way back, see [rollback](deployment-readiness.md#rollback). Version 1 pages do not depend on it.

## Pages

| Page | What it does | What it refuses |
|---|---|---|
| **Account Security** | Version, key, veto key, guardians, delays, freeze and open requests of one account, all from the chain. Names what is missing. **There is no score** | An account whose code no manifest knows |
| **Create V2 Account** | Owner key, veto key, 3 to 7 guardians, threshold, delays. Owner key and veto key each sign a challenge. Shows the address first | The same address in two parts, a threshold that is not a majority or is everybody |
| **Keys and Guardians** | Replaces guardians or the veto key, and rotates the owner key. Says which two parties have to act, and collects them | A change by one party. A change whose content does not match its hash is not shown as known |
| **Recovery Center** | Requests with votes, confirmation, waiting time and the final step | Finalizing before the time, or without the veto key |
| **Emergency Freeze** | Owner freeze, guardian votes, and who can lift which | Lifting a guardian freeze with the owner key |
| **Move to V2** | [The move from version 1](migration-v1-v2.md) | See there |

Version 1 accounts keep their own pages. A badge shows the version wherever an account appears.

## Defaults

Decided by the owner of the project on 2026-12-24:

| Setting | Value | Note |
|---|---|---|
| Veto key | Required | Has to be on another device, with a seed phrase of its own. The app cannot check that and says so |
| Guardians alone, when both keys are lost | **Off** | Can be turned on when creating the account: 90 days suggested, 30 to 180 possible. The page explains the risk first |
| Recovery delay | 10 minutes | For the testnet. 48 hours is the suggestion for a mainnet. There is no mainnet deployment |

The delays and the choice about guardians alone **cannot be changed later**. The contract has no function for it.

## Rules the app keeps

- **State comes from the chain.** No request is shown as approved, ready or done because a button was pressed. Until an answer arrives there is a placeholder, and after an error it says that nothing is known.
- **Finished means final.** A transaction that is mined is "awaiting finality". Details in [finality](architecture.md).
- **Before every signature** the wallet has to be on the right chain ID and genesis.
- **Nothing is sent again by itself.**
- **The RPC has a say.** On a backup endpoint reading works and sending is off. If endpoints disagree, both stop.
- **What one party cannot do alone is said before signing,** with the names of the others.
- **No key is stored.** The browser keeps the addresses a person chose, the plans, and hashes of what was sent.

## Tests

| Test in [v2.spec.ts](../apps/web/e2e/v2.spec.ts) | Covers |
|---|---|
| Create, change guardians, freeze, recover | The whole life of an account in the browser. Accessibility check, and no sideways scrolling at 320, 390 and 1440 pixels |
| Guardians freeze by vote, the veto key refuses | A freeze without the owner key, and a recovery that ends |
| Move from version 1 | A wallet that never answers, a reload in the middle, a batch that was overtaken |
| Without version 2 | The build of the public site: nothing can be signed, version 1 works |

They use a stand-in wallet with throwaway keys and local contracts. Real wallets were **not tested**, see the [plan](real-wallet-testing.md). Results: [review of V0.4](review-v0.4.md#tests).

## Known limits

- The veto key has to be reachable from the same browser when the account is created, because it signs a challenge there. The transaction that confirms a recovery can come from any device.
- The public RPC returns events for only 100 blocks at a time. History comes from QMSScan first and is checked against the chain. If blocks could not be searched, the page names them.
- Nobody is notified. A person has to open the Recovery Center to see a request.
