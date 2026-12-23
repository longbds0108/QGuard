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

Total: 0.000147 QMS. Two more runs made the same 19 transactions for 0.000144 QMS each; gas differed by at most 17,100 per transaction (receipts of [run 2](../evidence/run-02/transactions.json) and [run 3](../evidence/run-03/transactions.json)). 1 QMS is 1,000,000,000 gwei.

## Time to finality on QMS Testnet

Median, with the range in brackets.

| Measure | Run 1 | Run 2 | Run 3 | All |
|---|---:|---:|---:|---:|
| Sent to mined | 12.2 s (2.8 to 28.9) | 14.9 s (7.8 to 34.5) | 12.4 s (2.8 to 37.1) | 12.7 s (2.8 to 37.1) |
| Sent to finalized | 24.0 s (10.7 to 79.6) | 34.0 s (12.6 to 44.7) | 36.6 s (18.9 to 83.8) | 30.9 s (10.7 to 83.8) |
| Mined to finalized | 11.6 s (0.0 to 62.8) | 12.4 s (0.0 to 36.8) | 19.2 s (4.9 to 64.7) | 14.8 s (0.0 to 64.7) |

- Sample: 57 transactions in three runs, started 2026-12-23 at 11:46, 13:10 and 16:19 UTC. None failed. Sent to finalized took 77.3 s or less for 95% of them.
- The MVP reported 27.5 s, from runs 1 and 2. Run 3 is slower, and the contracts are the same. Block times also vary this much from hour to hour, see below.
- Times are when the script saw each state by polling `https://rpc.testnet.qms.finance`, so they include polling and network delay. Local tests ran on the same computer during run 3.
- Commits: run 1 `a9ec96f`, run 2 `10021b1`, run 3 `400a805`. Client Geth/v10.0.0/drpc, Apple M1 with 8 GB, Node 24.
- Raw data: [run 1](../evidence/finality-observations.csv), [run 2](../evidence/run-02/finality-observations.csv), [run 3](../evidence/run-03/finality-observations.csv).

A mined transaction is not final yet. The app waits for the finalized block before it marks a transfer as verified.

## Reads on QMS Testnet

Measured with the app's own code from one computer and one connection: five runs on 2026-12-23 at 13:09, 16:07, 16:42, 17:58 and 18:54 UTC, the last four with V0.2. No retries. **Timeout rate: 0%, 0 of 415 operations**, and none failed in another way. "Timed out" is counted since V0.2; the first run had no failures at all.

| Operation | Runs | Failed | Timed out | Median of each run | Highest p95 |
|---|---:|---:|---:|---:|---:|
| eth_blockNumber | 100 | 0 | 0 | 93 to 103 ms | 190 ms |
| Network check before a write | 40 | 0 | 0 | 203 to 233 ms | 463 ms |
| Read one smart account | 40 | 0 | 0 | 451 to 507 ms | 839 ms |
| Observe one transaction | 40 | 0 | 0 | 286 to 396 ms | 530 ms |
| Resume and verify one transfer | 30 | 0 | 0 | 593 to 1,087 ms | 1,422 ms |
| Find a transfer whose hash was lost | 15 | 0 | 0 | 1,814 to 2,813 ms | 3,304 ms |
| Scan the source wallet | 25 | 0 | 0 | 926 to 1,007 ms | 1,549 ms |
| Read the account's history | 25 | 0 | 0 | 354 to 440 ms | 457 ms |
| SDK: first network check of a new client | 20 | 0 | 0 | 502 to 585 ms | 961 ms |
| SDK: network check, client in use | 32 | 0 | 0 | 201 to 213 ms | 593 ms |
| SDK: read one smart account | 32 | 0 | 0 | 450 to 503 ms | 598 ms |
| SDK: verify the whole migration | 16 | 0 | 0 | 1,960 to 2,625 ms | 2,881 ms |

### Many reads at once

| At once | Runs | Failed reads | All done after |
|---:|---:|---:|---:|
| 10 | 4 | 0 of 40 | 213 to 249 ms |
| 25 | 4 | 0 of 100 | 227 to 263 ms |
| 50 | 4 | 0 of 200 | 242 to 272 ms |

All 340 light reads worked. More was not tried, to stay polite to a public endpoint.

### The main endpoint fails

The endpoint itself worked. A small proxy on the measuring computer broke the connection to it, while the two backups were the real ones.

| What happens to it | Runs | First answer from a backup | Reads that failed | Finality went back | Sending on again after it returns |
|---|---:|---:|---:|---:|---:|
| connection cut | 4 | 215 to 673 ms | 0 of 73 | no | 0.6 to 20.4 s |
| answers 429 | 4 | 211 to 684 ms | 0 of 73 | no | 1 to 20.5 s |
| never answers | 4 | 8,331 to 8,706 ms | 0 of 25 | no | 5.9 to 6.5 s |

- In 12 outages no read failed: 0 of 171.
- The first read during a hang waits for the 8-second limit. Later ones go straight to a backup.
- An endpoint that keeps failing is asked less and less, so sending can stay off for some seconds after it returns.
- Sending was off during every outage, because a backup may be used for reading only.

## Blocks and the finalized head

| Benchmark run | Samples | Final head behind, blocks | Median, seconds | p95 | Median gap between blocks |
|---|---:|---:|---:|---:|---:|
| 2026-12-23 13:09 UTC | 42 | 2 | 13 | 38 | 8 s |
| 2026-12-23 16:07 UTC | 21 | 2 | 45 | 46 | 12 s |
| 2026-12-23 16:42 UTC | 28 | 2 | 17 | 22 | 9 s |
| 2026-12-23 17:58 UTC | 28 | 2 | 17 | 38 | 7 s |
| 2026-12-23 18:54 UTC | 28 | 2 | 21 | 28 | 10 s |

### Every hour of the day

Block headers keep their time, so the pace of the chain can be read for hours in which nobody measured. [scripts/block-history.mts](../scripts/block-history.mts) read 17 blocks in a row about once an hour for 7 days, 16 to 23 December: 2,856 headers, none missing. No transaction was sent.

| | Median | p95 | Longest |
|---|---:|---:|---:|
| Time between two blocks, all hours | 7 s | 24 s | 90 s |
| The same, lowest and highest hour of the day | 6 to 10 s | 22 to 30 s | 28 to 90 s |
| Time for two blocks, all hours | 17 s | 44 s | |
| The same, lowest and highest hour of the day | 13 to 22 s | 36 to 55 s | |

- No hour of the day and no day of the week stands out. Differences between runs come from the uneven pace of single blocks.
- The final head was two blocks behind in every benchmark run, so the time for two blocks approximates the wait for finality. It is not a measurement of finality.
- Each hour has 96 to 144 gaps ([data](../evidence/block-history.json)).

### Averages

| Average block time | 13:09 | 16:07 | 16:42 | 17:58 | 18:54 UTC |
|---|---:|---:|---:|---:|---:|
| Last 100 blocks | 12.3 s | 13.6 s | 9.6 s | 10.2 s | 10.4 s |
| Last 100,000 blocks | 10.0 s | 10.0 s | 10.0 s | 10.0 s | 10.0 s |

Blocks do not come at an even pace, so the app waits for the finalized head instead of counting seconds or blocks. In the last 60 blocks of these runs, the longest gap was 72 seconds.

## Repeat it

```bash
npx tsx scripts/benchmark.mts           # about two minutes, only reads, needs no key
npx tsx scripts/block-history.mts       # under a minute, rereads the pace of blocks
npx tsx scripts/benchmark-summary.mts   # prints the tables above from all runs
```

Raw data: [first run](../evidence/network-benchmark.json), [V0.2 runs](../evidence/benchmark). The pace of blocks covers every hour of a week. How fast the endpoint answers is known only for one day between 13:09 and 19:00 UTC, because it cannot be read afterwards. A run at another time adds itself to the tables that the second command prints.

## Recovery delay

All three testnet runs used the shortest delay the contract allows, 10 minutes, and waited it out. The app suggests 24 hours.

## Not measured

A real RPC outage or testnet restart, results from another location, and fees under load. Restarts are simulated on a local chain in the tests.
