# Limitations

- QMS Testnet only. Not audited. Not for real assets.
- Whoever steals an owner key can block recovery for ever, and can replace the guardians until they have frozen the account. The deployed contracts cannot be changed; the [fix](recovery-security.md) needs a new version with new addresses. It is built, but experimental, not audited and not deployed.
- Accounts use ECDSA and are not quantum-resistant. QGuard makes the key replaceable; it does not provide a post-quantum key. Even with one, guardians could put an ECDSA key back; see the [research](post-quantum-research.md#what-is-missing).
- Not an ERC-4337 or ERC-7579 account. The wallet that sends a transaction pays its gas.
- Moves native QMS and standard ERC-20 tokens. NFTs, staking, liquidity, debt and contract roles are not moved. Tokens that charge on transfer or change balances on their own are refused.
- Approvals are found through QMSScan events and read again from the RPC. Approvals in contracts that do not follow these standards are not found.
- "Not observed" for key exposure covers QMS Testnet only. Other networks and signed messages are not checked.
- Evidence is read from RPC endpoints, usually one. Anyone can check it again, but it is not an independent cryptographic proof.
- The public RPC answers log queries for 100 blocks at a time, so older history depends on QMSScan. The app reads the last 90 blocks from the RPC itself, because QMSScan can lag behind.
- Only browser wallets are supported. WalletConnect is not; see [why](wallet-compatibility.md#walletconnect).
- A transfer whose hash was lost is searched for in the 20 nonces after the one the app suggested. Beyond that it stays unknown.
- Plans and sent transactions are remembered by one browser. The chain has the rest.
- In Recovery V2, two of the three parties together control an account, delays are fixed when it is created, and nobody is notified of a request. [All limits](security-review-v0.4.md#what-remains).
- A testnet restart removes accounts and history. The app stops sending when the genesis hash changes.
- Browser tests run in Chromium, Firefox and WebKit with a test wallet. Safari itself, real phones and real wallets have not been tested. There is a [checklist](real-wallet-testing.md).
