# Builder application notes

Draft for the QMS Builder Program. Items marked **To fill in** need the applicant.

## Summary

**Problem.** A wallet cannot change its key. Moving to a post-quantum key later means moving every asset. Before that, people need to know what a wallet exposes, what will not move, and whether each transfer really became final.

**Who it is for.** Wallet users and teams on QMS that want a replaceable key before post-quantum keys arrive, and wallet or dApp developers who need that flow in their product.

**Why QMS.** QMS plans a gradual move from ECDSA to post-quantum accounts through smart accounts. QGuard builds the account and migration part of that path on the current testnet. It does not claim any post-quantum protection today.

**Status.** Contracts, app, tests and testnet evidence are public. See [evidence](../evidence/README.md).

- Demo video: **To fill in**
- Live app: https://qguard-zeta.vercel.app
- Team and track record, with links: **To fill in**
- User or builder feedback, with permission to quote: **To fill in**

## 90-day roadmap

| Days | Deliverable | Accepted when |
|---|---|---|
| 1–30 | Demo video, tests with real wallets, Safari and phones | A person outside the team completes a migration from the README alone |
| 31–60 | TypeScript SDK and one trial integration with a wallet or dApp | The integration is public and uses the SDK |
| 61–90 | Hardening, external contract review, post-quantum validator interface agreed with QMS | Review findings are public and closed or explained |

A post-quantum validator is only started once QMS publishes a scheme with test vectors, an official verifier or precompile, and a chain it runs on.

## Business hypothesis

Not validated. The core SDK stays open source. Possible paid work: hosted history and reports, and integration support for teams. Nothing is charged on testnet.

## Questions for the QMS team

1. Which signature scheme is preferred for post-quantum smart accounts? Are there test vectors and an official verifier?
2. Is a verification precompile planned, and with which ABI and gas schedule?
3. Is there an officially supported ERC-4337 EntryPoint and bundler?
4. How would a future freeze of legacy accounts treat contract accounts and the wallets that send their transactions?
5. Is there a finality proof format an app can check without trusting an RPC?
6. What are the QMSScan rate limits and history guarantees?
7. Is there a registry or schedule for testnet restarts?

## Demo video checklist (2 to 3 minutes)

- [ ] 0:00 The problem. Say it is a prototype and uses ECDSA
- [ ] 0:25 Connect a wallet, scan it, show findings and data coverage
- [ ] 0:50 Create a smart account, review a plan, move a test token and QMS
- [ ] 1:20 Show mined, finalized and verified, the report and a QMSScan link
- [ ] 1:45 Replace the key. Show that the address stays the same and the old signature is refused
- [ ] 2:15 Freeze and recovery. If the delay was waited out before recording, say so
- [ ] 2:35 What is next, and what is not built
- [ ] No seed phrase, private key, personal account or notification on screen
