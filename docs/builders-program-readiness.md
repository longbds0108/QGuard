# Readiness for the QMS Builder Program

State on 2026-12-24. The [program page](https://qms.finance/builders-program) says that Cohort 2 is live and applications are open. It names no deadline. Lines marked **To fill in** need the applicant. Nothing on this page is an estimate of users or traction.

## Against what the program asks for

The page lists what strong applications show:

| Asked for | State | What there is, and what is missing |
|---|---|---|
| Shipping evidence | **Ready** | [Live app](https://qguard-zeta.vercel.app), [five verified contracts](../README.md#contracts-on-qms-testnet), [three demo runs with transactions](../evidence/README.md) on QMS Testnet |
| A clear reason for QMS | **Ready** | [Below](#why-qms) |
| A team we can verify | **To fill in** | Names, roles, links to earlier work |
| A 90-day plan | **Ready** | [Roadmap](roadmap-90-days.md) |
| Real users | **Missing** | Nobody outside the project has used it in a documented way. No numbers are claimed. [How to change that](#user-testing) |

"Repos, demos and testnet deployments speak louder than pitch decks", says the page. The repository and the deployment are public. A demo video does not exist.

**Assessment.** The application can be sent once the team part is filled in. The weakest point is the missing users: five short tests by people outside the project would help more than another feature.

## Product

QGuard moves assets from a regular wallet to a smart account whose key can be replaced. It shows what a wallet exposes, moves what can be moved, and proves that each transfer became final.

**Problem.** A wallet address is tied to one ECDSA key for good. If the key leaks, or ECDSA is broken one day, everything has to move. Before that, people need to know what they have, what will not move, and whether each transfer arrived.

**For whom.** Wallet users and teams on QMS who want a replaceable key before post-quantum keys arrive, and wallet or dApp developers who need this flow. This is a hypothesis: it has not been confirmed in interviews.

## Why QMS

- QMS already finalizes blocks with post-quantum signatures, while accounts still use ECDSA. The [documentation](https://docs.qms.finance/overview/why-qms/) plans to upgrade them later, and the [white paper](https://docs.qms.finance/assets/QMSWhitePaper.pdf), section 6.3, describes smart accounts as one way. QGuard builds the account and migration part of that way.
- Finality is an own layer on QMS. QGuard waits for it before it calls a transfer verified.
- It runs on the network as it is: chain ID and genesis are checked, fees in QMS, limits of the public RPC, QMSScan.

QGuard gives **no post-quantum protection today**, and this has to stay in every text about it.

## Evidence for reviewers

| Question | Where |
|---|---|
| How is it built? | [Architecture](architecture.md), [SDK](sdk-integration.md) |
| Does it run? | [Transactions, reports, tests](../evidence/README.md) |
| What is weak? | [Limitations](limitations.md), [findings](audit/recovery-v2/findings.md) |
| What is new in V0.4? | [Review](review-v0.4.md) |
| How to report a problem? | [Security policy](../SECURITY.md) |
| What about post-quantum? | [Research](post-quantum-research.md), kept apart from the product |

## What an application must not say

Audited, production-ready, quantum-resistant, users or volume without a source, or a partnership with QMS. Recovery V2 is a prototype that is not deployed.

## User testing

For five people who did not build it. One session of 30 minutes each, on QMS Testnet, with a new wallet.

- [ ] The person starts from the README or the site, without help
- [ ] Gets test QMS, connects, scans their own address
- [ ] Says in their own words what the scan found
- [ ] Creates an account and moves one token
- [ ] Says what would happen if they lost the key
- [ ] Notes: where they stopped, what they asked, what they misunderstood
- [ ] They agree in writing before anything is quoted. No address or name is published without that

| Date | Person, as agreed | Finished | Where they stopped | May be quoted |
|---|---|---|---|---|
| | | | | |

## Questions for the QMS team

1. Which signature scheme is preferred for post-quantum smart accounts? Are there test vectors and an official verifier?
2. Is a verification precompile planned, and with which ABI and gas schedule?
3. Is there an officially supported ERC-4337 EntryPoint and bundler?
4. How would a future freeze of legacy accounts treat contract accounts and the wallets that send their transactions?
5. Is there a finality proof format an app can check without trusting an RPC?
6. What are the QMSScan rate limits and history guarantees?
7. Is there a registry or schedule for testnet restarts?

## To fill in

- Team and track record, with links
- Feedback from users or builders, with permission
- Demo video. It was left out of V0.4 on purpose

## Demo video checklist (2 to 3 minutes)

- [ ] 0:00 The problem. Say it is a prototype and uses ECDSA
- [ ] 0:25 Connect a wallet, scan it, show findings and data coverage
- [ ] 0:50 Create a smart account, review a plan, move a test token and QMS
- [ ] 1:20 Show mined, finalized and verified, the report and a QMSScan link
- [ ] 1:45 Replace the key. Show that the address stays the same and the old signature is refused
- [ ] 2:15 Freeze and recovery. If the delay was waited out before recording, say so
- [ ] 2:35 What is next, and what is not built
- [ ] No seed phrase, private key, personal account or notification on screen
