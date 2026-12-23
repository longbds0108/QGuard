# Benchmark

## Gas per operation

Local EVM, forge 1.8.4, solc 0.8.30, optimizer 10,000 runs, evm prague. One measurement each; the result does not vary between runs. Forge runs each call as its own transaction, so the 21,000 base cost and calldata are included. Run `forge test --match-test test_gas` in `contracts/` to repeat them.

| Operation | Gas used |
|---|---:|
| baseline: ERC-20 transfer from a wallet | 34,299 |
| create account | 399,294 |
| executeSigned: ERC-20 transfer | 71,651 |
| executeSigned: native transfer | 81,830 |
| freeze by owner | 77,353 |
| recovery: approve and schedule | 76,824 |
| recovery: execute | 68,587 |
| recovery: propose | 246,383 |
| rotate key | 73,446 |

A token transfer signed by the account costs 37,352 more gas than the same transfer from a wallet. That pays for the signature check, nonce, key epoch and freeze check. The native transfer costs more than the token transfer here because it is the account's first operation and writes the nonce for the first time.

## Gas and fees on QMS Testnet

From receipts of the first demo run. Proposing, approving and executing a recovery used exactly the gas measured locally. The others differ because balances and nonces started from other values.

| Transaction | Gas used | Fee in gwei |
|---|---:|---:|
| [fund source](https://testnet.qmsscan.io/tx/0xcb39aad5e166c12e6215ce58ba56bd87829d6e17f81c965c3945a04e0d5be8ab) | 21,000 | under 0.01 |
| [fund guardian 1](https://testnet.qmsscan.io/tx/0xdc4ca4aebdb2eea2c6537242f641fcce8158e5d31a17defcfc4e67045c7079d3) | 21,000 | under 0.01 |
| [fund guardian 2](https://testnet.qmsscan.io/tx/0xde1d72853783393a045a304a649e9ef59a6377a1c5fd8c731a6b2e151ceb3c5f) | 21,000 | under 0.01 |
| [mint QTA](https://testnet.qmsscan.io/tx/0xbe48da096ab23150cf0199fc70e30838fee38fc575f44a8542b9a240fd85152f) | 68,347 | 6,834.7 |
| [mint QTB](https://testnet.qmsscan.io/tx/0x1ad559d0b89bbd90939340cdcdbe7cffdbc1eb335e16e22cd588581fb4ab9ed7) | 68,299 | 6,829.9 |
| [approve QTA spender](https://testnet.qmsscan.io/tx/0x3ccad4e6d4d6bd13b32bf48a6380c46aed113f7381ee5da7047142f2585a3517) | 46,257 | 4,625.7 |
| [create account](https://testnet.qmsscan.io/tx/0x482fd33e4518c583e3b677ef9322f2b4fa8b00527cf46f9a5bf58001350c4998) | 399,618 | 39,961.81 |
| [migrate QTA](https://testnet.qmsscan.io/tx/0x4b5376e8b12d0dd24ac008bef28634b3f8746af2569d4ead6a8bdc9167325a7c) | 46,683 | 4,668.3 |
| [migrate QTB](https://testnet.qmsscan.io/tx/0x498f639d255b8d14298d9db96e4af05786a808caa050bbc244e7a67e94e3b743) | 51,447 | 5,144.7 |
| [migrate QMS](https://testnet.qmsscan.io/tx/0xb3ec2a9c7315686b42b29edf092095be87593db40ce1d48d0bfab556833bdb64) | 25,148 | 2,514.8 |
| [rotate key](https://testnet.qmsscan.io/tx/0xd569d570b2bfb7c136c967193c2d99e78cae8966a8cf3c66b84449d7aec8f332) | 90,534 | 9,053.4 |
| [execute with new key](https://testnet.qmsscan.io/tx/0xaa97125acdb38a74438aa1bcae22ecd518bf6fc628805c06a7a693585ccbe759) | 62,254 | 6,225.4 |
| [freeze](https://testnet.qmsscan.io/tx/0x0d4b26b7154ea5774de5d820901b37480f6295bec7458c38a46e16cb1e2bdd4c) | 77,365 | 7,736.5 |
| [propose recovery](https://testnet.qmsscan.io/tx/0x1617191922e739de7e6a13fd2d7da3d26e7e9c66b2083330af3926f15ddb9c37) | 246,383 | 24,638.3 |
| [approve recovery](https://testnet.qmsscan.io/tx/0x8555c192d6761a3162648998f08c903c031fb8beeb3471ab3d770bd8141451fd) | 76,824 | 7,682.4 |
| [execute recovery](https://testnet.qmsscan.io/tx/0x8cdd871edb64c493de5d2cfb7437834d3cab014f9cbd151f4275f6b5fd58f841) | 68,587 | 6,858.7 |
| [unfreeze with recovered key](https://testnet.qmsscan.io/tx/0xc2a49d36f3d8428d528c35ea288dfb093ffd2b624eb725d7e48df784c3c1949e) | 60,250 | 6,025 |
| [return account balance](https://testnet.qmsscan.io/tx/0x7a97f6599c3f21b5de4d8c8ab217ce6461139a80484d61cfccc25796a1a8332d) | 64,754 | 6,475.4 |
| [return source balance](https://testnet.qmsscan.io/tx/0x84aabf6da328f0dd63d4272109baf54d41f605e65c0856b2dbc3a25c368cea79) | 21,000 | 2,100 |

Total: 0.000147 QMS. The second run made the same 19 transactions for 0.000144 QMS; gas differed by at most 17,100 per transaction ([receipts](../evidence/run-02/transactions.json)). 1 QMS is 1,000,000,000 gwei.

## Time to finality on QMS Testnet

Median, with the range in brackets.

| Measure | Run 1 | Run 2 | Both |
|---|---:|---:|---:|
| Sent to mined | 12.2 s (2.8 to 28.9) | 14.9 s (7.8 to 34.5) | 13.7 s (2.8 to 34.5) |
| Sent to finalized | 24.0 s (10.7 to 79.6) | 34.0 s (12.6 to 44.7) | 27.5 s (10.7 to 79.6) |
| Mined to finalized | 11.6 s (0.0 to 62.8) | 12.4 s (0.0 to 36.8) | 12.2 s (0.0 to 62.8) |

- Sample: 38 transactions in two runs on one day, started 2026-12-23T11:46:52Z and 2026-12-23T13:10:35Z. 0 failed.
- Times are when the script saw each state by polling `https://rpc.testnet.qms.finance`, so they include polling and network delay.
- Run 1 used commit `a9ec96f`, run 2 used `10021b1`. Client Geth/v10.0.0/drpc, Apple M1 with 8 GB, Node 24.
- Raw data: [run 1](../evidence/finality-observations.csv), [run 2](../evidence/run-02/finality-observations.csv).

A mined transaction is not final yet. The app waits for the finalized block before it marks a transfer as verified.

## Reads on QMS Testnet

Measured with the app's own code on 2026-12-23, from one computer and one connection, against the public RPC. No retries. With this few runs, p95 is close to the slowest one.

| Operation | Runs | Failed | Median | p95 |
|---|---:|---:|---:|---:|
| eth_blockNumber | 20 | 0 | 103 ms | 190 ms |
| Network check before a write | 8 | 0 | 233 ms | 463 ms |
| Read one smart account | 8 | 0 | 504 ms | 526 ms |
| Observe one transaction | 8 | 0 | 323 ms | 461 ms |
| Resume and verify one transfer | 6 | 0 | 1,087 ms | 1,422 ms |
| Find a transfer whose hash was lost | 3 | 0 | 2,813 ms | 3,304 ms |
| Scan the source wallet | 5 | 0 | 1,007 ms | 1,549 ms |
| Read the account's history | 5 | 0 | 440 ms | 448 ms |

## Blocks and the finalized head

| Measure | Result |
|---|---|
| Average block time over the last 100,000 blocks | 10.0 s |
| Average block time over the last 100 blocks | 12.3 s |
| Gap between two blocks, last 60 blocks | median 8 s, from 1 to 69 s |
| Finalized head behind the latest block | 2 blocks in all 42 samples over 90 s |
| The same in seconds | median 13 s, from 5 to 49 s |
| QMSScan behind the chain | 1 block, read once |

Blocks do not come at an even pace, so the app waits for the finalized head instead of counting seconds or blocks.

Raw data: [network-benchmark.json](../evidence/network-benchmark.json). Repeat it with `npx tsx scripts/benchmark.mts 90`. It only reads and needs no key.

## Recovery delay

The testnet run used the shortest delay the contract allows, 10 minutes, and waited it out. The app suggests 24 hours.

## Not measured

A real RPC outage or testnet restart, results from another RPC or location, and fees under load. Outages and restarts are simulated on a local chain in the tests.
