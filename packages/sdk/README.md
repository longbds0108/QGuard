# qguard-sdk

Read, plan and verify QGuard smart accounts and migrations on QMS Testnet. Works in browsers and Node 20 or later, on top of [viem](https://viem.sh).

> Unaudited, testnet only. Accounts use ECDSA today and are **not** quantum-resistant.

Not on npm yet. To try it, build a package from the repository:

```bash
npm pack -w qguard-sdk        # in the repository
npm install ./qguard-sdk-0.4.0-alpha.0.tgz viem
```

## Read

```ts
import { createQGuardClient } from "qguard-sdk";

const qguard = createQGuardClient();
await qguard.network.checkCompatibility();     // { status: "ok" }
const scan = await qguard.scanner.scanAccount("0x…");
const account = await qguard.account.getAccount("0x…");
```

## Change something

The SDK never holds a key, signs, or sends. A change has three steps, and your wallet does the middle and the last one:

```ts
import type { Hex } from "viem";
import { createQGuardActions } from "qguard-sdk";

const actions = createQGuardActions(qguard);
const operation = await actions.freezeAccount(account.address);

const signatures: Hex[] = [];
for (const { typedData } of operation.signatures) signatures.push(await wallet.signTypedData(typedData as never));

const transaction = await actions.prepareTransaction(operation, wallet.account.address, signatures);
const hash = await wallet.sendTransaction({ ...transaction, account: wallet.account });
await qguard.finality.waitForFinality(hash);
```

Each signature names the key that has to make it in `by`. `prepareTransaction` refuses signatures of another key and simulates the call, so a transaction that would fail is not offered to the wallet.

## Account versions

Everything above works with version 1, the accounts on QMS Testnet. Exports with `V2` or `recovery` in their name belong to a **prototype that is unaudited and not deployed**. `identifyAccount` tells versions apart by the code on chain, and no function uses the ABI of one version for the other.

```ts
import { createRecoveryClient } from "qguard-sdk";

const recovery = createRecoveryClient({ deployment }); // a manifest of your own; none is included
const requests = await recovery.getRecoveryRequests("0x…"); // who approved, who still has to, from when it can run
const operation = await recovery.buildRecoveryRequest("0x…", newOwner); // unsigned, like everything else
```

## Examples

- [standalone](examples/standalone): a small project of its own that installs the package, reads an account and freezes it with a browser wallet. Start here.
- [standalone/recovery.ts](examples/standalone/recovery.ts): tells account versions apart, and a whole recovery with version 2
- [read-account.ts](examples/read-account.ts): network check, scan and account state
- [verify-plan.ts](examples/verify-plan.ts): checks a saved migration and prints the report
- [migrate.ts](examples/migrate.ts): moves assets, and continues after a crash without sending twice

All methods, error codes and the rules for sending safely: [SDK integration](https://github.com/longbds0108/QGuard/blob/main/docs/sdk-integration.md).

MIT license.
