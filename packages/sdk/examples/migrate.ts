/**
 * Moves assets with the user's own wallet. `wallet` is any viem wallet client,
 * for example one made from a browser wallet:
 *
 *   const [account] = await window.ethereum.request({ method: "eth_requestAccounts" });
 *   const wallet = createWalletClient({ account, chain: qguard.chain, transport: custom(window.ethereum) });
 *
 * `save` must have stored the plan when it returns. Call `migrate` again with
 * the stored plan after a crash or an error: it finds out what was already sent.
 */
import { isAddressEqual, type Account, type Chain, type Transport, type WalletClient } from "viem";
import {
  askedStep, createQGuardActions, provesNothingSent, explain, reopenedStep, requireWalletNetwork, sentStep,
  type MigrationPlan, type MigrationStep, type QGuardClient,
} from "qguard-sdk";

export async function migrate(
  qguard: QGuardClient, wallet: WalletClient<Transport, Chain, Account>, start: MigrationPlan,
  save: (plan: MigrationPlan) => Promise<void>, pollingInterval = 4_000, patience = 10 * 60_000,
) {
  const actions = createQGuardActions(qguard);
  if (!isAddressEqual(wallet.account.address, start.source)) throw new Error("Connect the wallet the plan was made for.");
  let plan = start;
  const keep = async (step: MigrationStep) => {
    plan = { ...plan, steps: plan.steps.map((old) => (old.id === step.id ? step : old)) };
    await save(plan);
  };

  let unclearSince = 0;
  for (;;) {
    const progress = await qguard.migration.resumeMigration(plan);
    plan = progress.plan;
    await save(plan);

    if (!progress.next) {
      const waiting = plan.steps.find(({ status }) => ["submitted", "mined"].includes(status));
      if (waiting?.txHash) {
        await qguard.finality.waitForFinality(waiting.txHash, { pollingInterval });
        continue;
      }
      // Sent, but not in a block yet, or the network could not be read. The plan offers the
      // transfer again (`resendable`) only once it is safe, and then a person decides.
      const unclear = plan.steps.some(({ status, resendable }) => status === "unknown" && !resendable);
      unclearSince = unclear ? unclearSince || Date.now() : 0;
      if (!unclear || Date.now() - unclearSince > patience) return qguard.migration.verifyMigration(plan);
      await new Promise((done) => setTimeout(done, pollingInterval));
      continue;
    }
    unclearSince = 0;
    // A step that failed or was declined is not repeated without a person's decision.
    if (progress.next.status !== "pending") return qguard.migration.verifyMigration(plan);

    const { step, transaction } = await actions.prepareTransfer(plan);
    await requireWalletNetwork(wallet, qguard.deployment);
    await keep(askedStep(step, transaction.nonce));
    try {
      const hash = await wallet.sendTransaction({ ...transaction, account: wallet.account });
      await keep(sentStep(step, transaction.nonce, hash));
    } catch (error) {
      // Only a clear refusal proves that nothing was sent. After anything else the step stays
      // "signing", and the next call looks for the transfer on chain.
      if (provesNothingSent(explain(error))) await keep({ ...reopenedStep(step), nonce: undefined, status: "rejected", detail: explain(error).message });
      throw error;
    }
  }
}
