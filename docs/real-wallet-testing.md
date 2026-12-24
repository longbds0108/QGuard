# Testing with real wallets

State on 2026-12-24. **NOT TESTED. No real wallet has been used with QGuard by a person following this list, for any version.**

The browser tests use a stand-in wallet with throwaway keys. They show how the app reacts, not what MetaMask, Rabby or OKX Wallet do. The two kinds of results are kept apart: simulated ones are in [wallets and browsers](wallet-compatibility.md), real ones belong in the [table](#results) below.

| Part | Needs | Time | Possible now |
|---|---|---|---|
| A. MetaMask and Rabby on a computer | A person, two wallets | 45 and 30 minutes | Yes |
| B. Safari | A Mac and an iPhone | 10 minutes | Yes |
| C. Phones | An Android phone and an iPhone | 20 minutes each | Yes |
| D. Recovery V2 | Two devices | 60 minutes | **BLOCKED** until version 2 is on QMS Testnet |

## Before you start

- Make a new wallet that holds only testnet QMS. Never type a seed phrase or private key into the site.
- Get test QMS from the official faucet, once per wallet.
- Write down the address of the site and its version, the wallet's version, the browser, the device and the date.
- Mark each line **OK**, **Failed** or **Not tried**. A failed line needs a screenshot and, if there is one, the transaction hash. Hide other accounts in screenshots.

## A. MetaMask and Rabby on a computer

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

## B. Safari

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

## C. Real phones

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

## D. Recovery V2

Only on a preview with a version 2 deployment. Use **two devices with different seed phrases**: one for the owner key, one for the veto key. Two guardians may be further accounts of a third wallet, because this is a test.

| # | Do this | Expected | MetaMask | Rabby |
|---|---|---|---|---|
| D1 | Open "Create V2 Account" | The page says experimental and not audited, and guardians alone is off | | |
| D2 | Use the owner key as veto key too | Refused before anything is signed | | |
| D3 | Create the account | Owner key and veto key each show a readable message for chain 19480 | | |
| D4 | Open "Account Security" on another device | The same keys, guardians and delays, without any saved data | | |
| D5 | Replace a guardian with owner key and veto key | The wallet shows the new guardians in the message. One signature, one transaction | | |
| D6 | Try the same without the veto key | The app says who is missing. Nothing changes | | |
| D7 | Freeze with the owner key, send something, unfreeze | Sending is refused while frozen | | |
| D8 | Two guardians propose and approve a recovery | The account freezes at the second. The owner key cannot lift it | | |
| D9 | Confirm with the veto key on its own device | The waiting time appears. Finalizing is refused until it is over | | |
| D10 | Finalize after ten minutes | The new key works, the old one is refused, the address is the same | | |
| D11 | Start another recovery and refuse it with the veto key | It ends. The freeze stays until guardians or owner and veto key lift it | | |
| D12 | Move from version 1 with two tokens and QMS | One signature per batch. The report says verified, and matches QMSScan | | |
| D13 | Close the browser while the wallet asks for a batch, then open the page again | The state is read from the chain. Nothing is sent by itself | | |
| D14 | Use a hardware wallet as veto key | It can sign the challenge and confirm | | |

A wallet that cannot show a list of guardians in a readable way is a finding, even if everything works.

## Results

| Date | Site and version | Wallet and version | Browser and device | Lines tried | Failed lines | Transactions |
|---|---|---|---|---|---|---|
| | | | | | | |

WalletConnect is not part of this list, because it is [not built in](wallet-compatibility.md#walletconnect).
