# QGuard

QGuard moves assets from a regular wallet to a smart account whose key can be replaced. It runs on [QMS Testnet](https://docs.qms.finance/for-developers/).

**Live app:** https://qguard-zeta.vercel.app

A wallet address is tied to one ECDSA key for good. If that key leaks, or ECDSA is broken one day, the only way out is to move everything. A QGuard account keeps its address while its key changes, so a post-quantum key could be installed later without another move.

> Unaudited prototype, testnet only. Accounts use ECDSA today and are **not** quantum-resistant.

## What works

- **Scan** any address: account type, balances, approvals, whether its public key is already on-chain, and what could not be checked
- **Create** a smart account with a new key and 3 to 7 guardians
- **Migrate** native QMS and ERC-20 tokens, one confirmed transfer at a time, and resume after a failure
- **Verify** each transfer after finality and download the report
- **Replace** the key, **freeze** the account, and **recover** a lost key through guardians after a delay

## Contracts on QMS Testnet

Chain ID 19480. Full record with code hashes: [deployments/19480.json](deployments/19480.json).

| Contract | Address |
|---|---|
| Account factory | [`0x555453979B356cD64E98365cA3D80C95B2E48fD1`](https://testnet.qmsscan.io/address/0x555453979B356cD64E98365cA3D80C95B2E48fD1) |
| Account implementation | [`0xd77644d83AA7d93b75Ecb26aa851a9e72DfA40fd`](https://testnet.qmsscan.io/address/0xd77644d83AA7d93b75Ecb26aa851a9e72DfA40fd) |
| ECDSA validator | [`0x428dDF2A39D229fe4d630328F00C08327003F3Bf`](https://testnet.qmsscan.io/address/0x428dDF2A39D229fe4d630328F00C08327003F3Bf) |
| QGuard Test Token A (QTA) | [`0x3171851c45E39AFff06fB5aA796C6244a4cF335e`](https://testnet.qmsscan.io/address/0x3171851c45E39AFff06fB5aA796C6244a4cF335e) |
| QGuard Test Token B (QTB) | [`0x07D020f9bFAf17a71F6fbD4bb90a23D4ebDeD1A6`](https://testnet.qmsscan.io/address/0x07D020f9bFAf17a71F6fbD4bb90a23D4ebDeD1A6) |

Source verification status and transactions: [evidence](evidence/README.md).

## Run it

Needs Node 24 and, for tests, [Foundry](https://getfoundry.sh) 1.8.

```bash
git clone --recurse-submodules https://github.com/longbds0108/QGuard.git
cd QGuard
npm ci
npm run dev
```

Open http://localhost:3000. Test QMS comes from the [faucet](https://faucet.testnet.qms.finance).

## Test it

```bash
scripts/reproduce.sh          # contracts, web checks and the full flow on a local chain
scripts/reproduce.sh --e2e    # also the browser tests
```

No key or testnet access is needed. To check the testnet migration against the chain yourself:

```bash
npx tsx scripts/verify-migration.mts evidence/migration-case-01.json
```

## Deploy your own

Use a keystore made for testing. The first command is a dry run.

```bash
cast wallet new ~/.foundry/keystores my-test-deployer
scripts/deploy.sh testnet my-test-deployer
scripts/deploy.sh testnet my-test-deployer --broadcast
scripts/verify-contracts.sh
```

## Read more

- [Architecture](docs/architecture.md)
- [Threat model](docs/threat-model.md) and [limitations](docs/limitations.md)
- [SDK integration](docs/sdk-integration.md)
- [RPC resilience](docs/rpc-resilience.md)
- [Wallets and browsers](docs/wallet-compatibility.md)
- [Post-quantum research](docs/post-quantum-research.md)
- [Guardian recovery: weaknesses and proposed fix](docs/recovery-security.md)
- [Scope for an independent audit](docs/independent-audit-scope.md), and [material for Recovery V2](docs/audit/recovery-v2/README.md)
- [Benchmark](docs/benchmark.md)
- Reviews of [V0.2](docs/review-v0.2.md) and [V0.3](docs/review-v0.3.md)
- [Evidence](evidence/README.md)
- [Security policy](SECURITY.md)

Licensed under [MIT](LICENSE).
