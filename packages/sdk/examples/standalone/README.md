# Standalone example

A small project that uses `qguard-sdk` as a package, without the rest of this repository. Copy the folder anywhere.

The package is not on npm, so build it once in the repository:

```bash
npm ci
npm pack -w qguard-sdk --pack-destination packages/sdk/examples/standalone
```

Then, in this folder:

```bash
npm install
npm run read      # prints an account, needs Node 22.18 or later
npm start         # opens the page on http://127.0.0.1:5173
```

- [read.ts](read.ts) checks the network and reads an account.
- [freeze.ts](freeze.ts) shows a change from start to end: prepare, sign, simulate, send, wait until it is final.
- [main.ts](main.ts) connects both to a page and a browser wallet.

Freezing needs a QGuard account whose key is in your wallet, and some test QMS for the fee. Nothing is signed or sent until you confirm it in the wallet. QMS Testnet only.
