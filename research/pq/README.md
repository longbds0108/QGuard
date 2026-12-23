# Post-quantum validator, research only

Not deployed, not audited, and not used by the app. Read [the findings](../../docs/post-quantum-research.md) first.

```bash
forge test                          # needs Node 24.8 or later: OpenSSL makes the signatures
npx tsx scripts/on-qms.mts 5        # after forge build; asks QMS Testnet, sends no transaction
npx tsx scripts/probe-precompiles.mts   # looks for a post-quantum precompile on QMS, read-only
```

| Folder | Content |
|---|---|
| `src/HybridValidator.sol` | ECDSA and one post-quantum scheme, both required |
| `test/` | Tests with the QGuard account from `contracts/src`, and NIST's cases |
| `test/Breakdown.t.sol` | Where the gas of a check goes, with the numbers in `snapshots/breakdown.json` |
| `scripts/sign.mjs` | Throwaway keys and real signatures from OpenSSL. Keys stay in `cache/`, outside Git. |
| `scripts/vectors.py` | How `test/vectors` was taken from NIST's files |
| `vendor/` | Signature checks by SKALE, MIT license, unchanged |

| Source | Commit |
|---|---|
| [skalenetwork/mldsa-solidity](https://github.com/skalenetwork/mldsa-solidity) | `088fee22dcacfc788fbf79bcc1b62daf4f26a5cf` |
| [skalenetwork/slhdsa-solidity](https://github.com/skalenetwork/slhdsa-solidity) | `30b9d8bdeb2cf28a6fb7f8885b83f14b07049dc6` |
| [skalenetwork/pq-verifier-interface](https://github.com/skalenetwork/pq-verifier-interface) | `6efa8e3eed3d89c301856e3fa8bb74b63eaa9f02` |
| [usnistgov/ACVP-Server](https://github.com/usnistgov/ACVP-Server), test cases | `a7f283cdc87d2d6dd93c1bac59e5622c5f9f8324` |

The `isolate` setting in `foundry.toml` makes each call its own transaction, so gas includes the base cost and calldata.
