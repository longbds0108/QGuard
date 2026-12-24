# Security

QGuard is an unaudited prototype for QMS Testnet. Do not use it with anything of value.

- Accounts use ECDSA. They are not quantum-resistant.
- There is no admin key, upgrade path or custody. QGuard cannot freeze, move or recover an account for anyone.
- The app never asks for a seed phrase or private key.

## Report a problem

Open a [private security advisory](https://github.com/longbds0108/QGuard/security/advisories/new) if that is available on the repository. If it is not, open an issue that asks for a private contact and leaves out the details.

Please give us time to fix a problem before you publish it. There is no bug bounty. Test only with your own accounts on QMS Testnet or on a local chain, and leave other people's accounts alone.

Useful to include: the affected contract or page, the steps, and what an attacker gains.

| Part | In scope for reports |
|---|---|
| Contracts on QMS Testnet, app, SDK | Yes. The [known weaknesses](docs/audit/recovery-v2/findings.md) are listed already |
| Recovery V2 | Yes, very welcome. It is a prototype and not deployed |
| `research/pq` | Yes, but it protects nothing |
| QMS itself | No. Please ask the QMS team |

What QGuard defends against, and what it does not: [threat model](docs/threat-model.md), [limitations](docs/limitations.md).
