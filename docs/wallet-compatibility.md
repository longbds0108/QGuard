# Wallets and browsers

State on 2026-12-24, branch `v0.2`.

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

About 45 minutes for MetaMask, 30 for Rabby, 10 for Safari and 20 per phone. The recovery part has a 10-minute wait.

**Before you start**

- Make a new wallet that holds only testnet QMS. Never type a seed phrase or private key into the site.
- Get test QMS from the official faucet, once per wallet.
- Write down the address of the site and its version, the wallet's version, the browser, the device and the date.
- Mark each line **OK**, **Failed** or **Not tried**. A failed line needs a screenshot and, if there is one, the transaction hash. Hide other accounts in screenshots.

### A. MetaMask and Rabby on a computer

Run it once for each: MetaMask in Chrome, Rabby in Chrome, MetaMask in Firefox. Then OKX Wallet in Chrome, if there is time.

| # | Do this | Expected | MetaMask Chrome | Rabby Chrome | MetaMask Firefox |
|---|---|---|---|---|---|
| A1 | Open the connection dialog | The wallet is listed with its own name and icon | | | |
| A2 | Connect, and refuse in the wallet | A clear message, and trying again works | | | |
| A3 | Connect, and accept | One prompt. No signature, no transaction | | | |
| A4 | Press "Switch to QMS Testnet" | The wallet adds chain ID 19480, symbol QMS, with the explorer | | | |
| A5 | Mint QTA | The fee in the wallet is not above "Highest fee" in the app | | | |
| A6 | Create an account | The signature shows readable fields and chain 19480, not a bare hash | | | |
| A7 | Refuse a signature, then try again | Nothing was sent, and the second attempt works | | | |
| A8 | Migrate one token and some QMS | Each transfer is confirmed on its own. Ends as "Verified" | | | |
| A9 | In a new plan, refuse a transfer | Marked as declined. Nothing left the wallet | | | |
| A10 | Speed up a transfer in the wallet | The app follows the new hash and ends as "Verified" | | | |
| A11 | Cancel a transfer in the wallet | The app never says that it moved | | | |
| A12 | Close the browser while the wallet is asking, then open the page again | No second transfer happens by itself | | | |
| A13 | Change the account in the wallet | The app follows. An open plan waits for its account | | | |
| A14 | Change the network in the wallet | Sending turns off, and the button to switch back appears | | | |
| A15 | Lock the wallet, then unlock it | The session ends, then returns without a new prompt | | | |
| A16 | Freeze the account, send something, unfreeze | Sending is refused while frozen | | | |
| A17 | Replace the key with a second account of the wallet | Two signatures, one from each key. The wallet lets you switch between them | | | |
| A18 | Recover with two guardian accounts and a 10-minute delay | Cannot be finished before the delay, works after it | | | |

Rabby simulates transactions and shows warnings of its own. Write down what it says about a contract it does not know, in A5, A6 and A8.

### B. Safari

MetaMask and Rabby have no extension for Safari that we know of, so this part checks the pages without a wallet. Use a real Mac and a real iPhone.

| # | Do this | Expected | Safari on Mac | Safari on iPhone |
|---|---|---|---|---|
| B1 | Open the landing page, the documentation and every page of the app | No broken layout, nothing scrolls sideways | | |
| B2 | Scan `0xcD22F8969edB57C771522F3Bca5AAFB5F6e6A669` | Balances and the coverage list appear | | |
| B3 | Open the connection dialog, then close it | It says that no wallet was found. The keyboard focus returns to the button | | |
| B4 | Go through the app with the Tab key only | Every control can be reached, and the focus is visible | | – |
| B5 | Turn on "Reduce motion" and reload | Animations stop | | |
| B6 | Turn the phone sideways, and zoom to 200% | Text stays readable, buttons stay reachable | – | |
| B7 | Leave the page for 10 minutes, then return | Data loads again without an error | | |

### C. Real phones

One Android phone and one iPhone. The app has to be opened in the browser inside the wallet.

| # | Do this | Expected | Android, MetaMask | iPhone, MetaMask | Android or iPhone, OKX Wallet |
|---|---|---|---|---|---|
| C1 | Open the site in the normal browser and press the wallet's link in the connection dialog | The wallet app opens the same page | | | |
| C2 | Connect inside the wallet's browser, and switch to QMS Testnet | As A3 and A4 | | | |
| C3 | Create an account | As A6. The wallet's window does not hide the page for good | | | |
| C4 | Migrate some QMS | As A8 | | | |
| C5 | Send the app to the background while the wallet is asking, then return | As A12 | | | |
| C6 | Turn off the network during a scan, then turn it on | A clear message, then the data loads again | | | |
| C7 | Open the keyboard in each form | The field in use stays visible | | | |

Rabby has an app for phones. If its browser can open the site, repeat C2 to C5 with it.

### Results

| Date | Site and version | Wallet and version | Browser and device | Lines tried | Failed lines | Transactions |
|---|---|---|---|---|---|---|
| | | | | | | |

WalletConnect is not part of this list, because it is [not built in](#walletconnect).
