# Wallets and browsers

State on 2026-12-23, branch `v0.2`.

**No real wallet has been tested yet.** The automated tests use a stand-in wallet with throwaway keys. They show how the app reacts to what a wallet does. They do not show what MetaMask, Rabby or OKX Wallet actually do. The [checklist](#checklist-for-real-wallets) is for that, and needs a person.

## Overview

| | Automated, stand-in wallet | Real wallet |
|---|---|---|
| Chromium 161, the engine of Chrome | Tested | Not run |
| Firefox 162 | Tested | Not run |
| WebKit 27.2, the engine of Safari | Tested | Not run. WebKit is not Safari itself. |
| Phone size, touch and user agent of a Pixel 7 | Tested in Chromium and WebKit | Not run |
| MetaMask, Rabby, OKX Wallet | Not possible | Not run |
| WalletConnect | Not built in, [see below](#walletconnect) | |

The app finds wallets through EIP-6963 and falls back to `window.ethereum`. It has no code for a particular wallet, apart from two links for phones.

## What the automated tests cover

They run a production build against a local chain. All of them run in all three engines, except the two for phones, because Playwright cannot emulate a phone in Firefox.

| Situation | What must happen |
|---|---|
| Connect, disconnect | No signature or transaction is asked for |
| Connection refused | The app says so and can try again |
| Wrong network, then switched | A notice and a button; sending is off until then |
| Network changed in the wallet while a confirmation is open | Nothing is sent on the other network |
| Same chain ID, another chain | Neither a signature nor a transaction is asked for |
| Account changed | The app follows. An open plan waits for the account it belongs to. |
| Wallet locked, then unlocked | The session ends, then returns |
| Permission removed while the page was closed | Not connected, and no prompt appears by itself |
| Transaction refused | Marked as declined, can be tried again |
| Wallet uses another nonce and never answers | The transfer is found on the chain and is not offered again |
| Browser closed after the wallet sent | The same, in a new page |
| Browser closed before the wallet sent | No second attempt for two minutes, then only after the person says that the wallet shows nothing pending |
| Sped up in the wallet | Followed under the new hash |
| Cancelled in the wallet | Never shown as moved |
| Phone without a wallet | Links that open the page in a wallet app |

The code is in [`apps/web/e2e`](../apps/web/e2e).

## What the first runs in other browsers found

Both problems existed before V0.2 and are fixed.

- **Firefox, after a reload:** a button could look ready although sending was off. Firefox restores whether a button was disabled, and does so before the app starts. Sending was still refused in the next step. The two selection fields on the account page are part of the fix, so that an old recovery delay cannot stay on screen.
- **Safari's engine:** after closing a dialog, the keyboard focus was lost, because Safari does not focus a button that is clicked.

## Phones

A wallet app can only connect to a page opened in its own browser. Without a wallet, the connection dialog on a phone shows links to open the page in MetaMask or OKX Wallet. The links follow what [MetaMask](https://docs.metamask.io/metamask-connect/evm/guides/metamask-exclusive/use-deeplinks/) and [OKX](https://web3.okx.com/build/docs/waas/app-universal-link) publish. The tests check the link text, not that the wallet app opens. No published link was found for Rabby.

A wallet's browser has its own storage. Plans made elsewhere are not visible there; accounts created with the connected wallet are found again.

## WalletConnect

**Blocked: it needs a decision by the project owner.** It would work technically, because it accepts custom networks. Before it can be added:

- The owner has to create a project with Reown and accept its terms. The app cannot work without that project ID.
- The current package, `@walletconnect/ethereum-provider` 2.26.2, is under WalletConnect's own license, which requires their network and attribution. Version 2.21.1 is the last one checked under Apache-2.0, and `npm audit` reports problems in both.
- It adds more than 200 packages to an app that now has few, and a relay server that sees when a session is used.
- Each wallet has to accept chain 19480 over WalletConnect. That can only be tested with real wallets.

Recommendation: leave it out while QGuard is on a testnet.

## Checklist for real wallets

Use a new wallet that holds only testnet QMS. Never enter a seed phrase on the site. Write down the wallet's version, the browser, the date, and any transaction hash. Leave a box empty if it was not tried.

Combinations: MetaMask, Rabby and OKX Wallet in Chrome; MetaMask in Firefox; the browser inside the MetaMask and OKX apps on Android and iPhone. In Safari on a Mac and an iPhone, without a wallet, check the pages and the scanner.

- [ ] The wallet is listed with its own name and icon
- [ ] Connecting shows one prompt, and no signature
- [ ] Refusing the connection gives a clear message
- [ ] "Switch to QMS Testnet" adds the network with chain ID 19480, symbol QMS, and the explorer
- [ ] Minting QTA works, and the fee in the wallet is not above the "Highest fee" in the app
- [ ] Creating an account: the wallet shows readable fields for the signature, with chain 19480
- [ ] Refusing a signature, then trying again, works
- [ ] Refusing a transaction marks the transfer as declined
- [ ] Changing the account in the wallet changes it in the app
- [ ] Changing the network in the wallet turns sending off
- [ ] Locking and unlocking the wallet ends and restores the session
- [ ] Speeding up a transfer: the plan ends as verified
- [ ] Cancelling a transfer: the plan does not say that it moved
- [ ] Closing the browser while the wallet is asking, then opening the page again: no second transfer happens
- [ ] A migration with one token and QMS ends as "Verified"
- [ ] Phone: the links in the connection dialog open the page inside the wallet app

| Date | Wallet and version | Browser and device | Result | Transactions | Tester |
|---|---|---|---|---|---|
| | | | | | |
