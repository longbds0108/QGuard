# What this evidence does not show

- **No post-quantum security.** Every key in these runs is ECDSA.
- **No outside users.** One script controlled the source, the keys and the guardians. This shows the contracts work, not that people use them.
- **No independent proof.** Results were read from the public RPC, not from a node we run.
- **Small samples.** Finality times come from two runs on one day.
- **Test tokens only.** QTA and QTB have no value and can be minted by anyone.
- **Test network.** A restart of QMS Testnet would remove these transactions. The files record the genesis hash they belong to.
- **No real wallet.** Browser tests used a stand-in. They run in three engines, but not in Safari itself or on a phone.

Product limitations are in [docs/limitations.md](../docs/limitations.md).
