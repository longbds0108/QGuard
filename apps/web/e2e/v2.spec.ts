import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createWalletClient, erc20Abi, http, parseEther, type Address, type PrivateKeyAccount } from "viem";
import { accountAbi, operations, testTokenAbi, type RecoveryAccountSetup } from "qguard-sdk";
import { accountFor, accountV2For, confirm, connect, dialog, go, openAccount } from "./steps";
import { chainInfo, installWallet, newKey, testClient } from "./wallet";

/** Recovery V2 in the browser, against the prototype on a local chain. Every result is read back from the chain. */

const node = testClient();
const fund = (...keys: PrivateKeyAccount[]) => Promise.all(keys.map(({ address }) => node.setBalance({ address, value: parseEther("5") })));
const panel = (page: Page, name: string | RegExp) => page.getByRole("region", { name }).filter({ visible: true });
/** Next keeps the pages you left in the document, hidden. Roles skip them, these two do not. */
const field = (page: Page, name: string | RegExp, options = {}) => page.getByLabel(name, options).filter({ visible: true });
const words = (page: Page, text: string | RegExp) => page.getByText(text).filter({ visible: true });
const openV2 = async (page: Page, account: Address) => {
  await go(page, "Recovery Center");
  await expect(page.getByRole("heading", { level: 1, name: "Recovery Center" })).toBeVisible();
  await field(page, "Account address").fill(account);
  await page.getByRole("button", { name: "Check account" }).click();
  await page.getByRole("button", { name: "These are right, open it" }).click();
  await expect(page.locator(".identity").filter({ visible: true })).toContainText("Version 2");
};
const setupFor = (owner: PrivateKeyAccount, veto: PrivateKeyAccount, guardians: PrivateKeyAccount[]): RecoveryAccountSetup => ({
  signer: owner.address, vetoKey: veto.address, guardians: guardians.map(({ address }) => address), threshold: 2n, recoveryDelay: 600n, lossRecoveryDelay: 0n,
});

test("version 2: create, change guardians, freeze and recover", async ({ page }) => {
  test.setTimeout(240_000);
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  const [owner, veto, g1, g2, g3, g4, next] = Array.from({ length: 7 }, newKey);
  await fund(owner, veto, g1, g2, next);
  const wallet = await installWallet(page, [owner, veto, g1, g2, g3, g4, next]);
  await page.goto("/app");
  await wallet.use(owner);
  await connect(page);

  // Create. The veto key has to be another key, separate, and in reach to sign.
  await go(page, "Create V2 Account");
  await field(page, "Owner wallet").fill(owner.address);
  await field(page, "Veto wallet").fill(owner.address);
  await expect(words(page, "Owner and veto key must be different.")).toBeVisible();
  await field(page, "Veto wallet").fill(veto.address);
  for (const [i, guardian] of [g1, veto, g3].entries()) await field(page, `Guardian ${i + 1}`, { exact: true }).fill(guardian.address);
  await expect(words(page, "This is the veto key. Every party needs an address of its own.")).toBeVisible();
  await field(page, "Guardian 2", { exact: true }).fill(g2.address);
  await expect(field(page, "Let guardians recover alone")).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Review account" })).toBeDisabled();
  await field(page, "The veto key is on another device").check();
  await page.getByRole("button", { name: "Review account" }).click();
  await dialog(page).getByRole("button", { name: /^Sign with/ }).click();
  await expect(dialog(page).getByText(/Your wallet has not shared/)).toBeVisible();
  await wallet.use(owner, veto);
  await confirm(page, "Create account", 1);
  await expect(words(page, "Verified: the account on chain is exactly what you chose")).toBeVisible({ timeout: 30_000 });

  await go(page, "Account Security");
  await expect(panel(page, "Protection")).toContainText("Version 2");
  await expect(panel(page, "Protection")).toContainText("Never");
  await expect(panel(page, "Limits of this account")).toContainText("Two lost keys lock it for good");

  // Owner and veto key replace a guardian. The owner alone changes nothing.
  await go(page, "Keys and Guardians");
  await field(page, "Guardian 3", { exact: true }).fill(g4.address);
  await page.getByRole("button", { name: "Sign as owner" }).click();
  await expect(panel(page, "Second party")).toContainText("Checked");
  await expect(page.getByRole("button", { name: /^Review as/ })).toBeDisabled();
  await wallet.use(veto);
  await page.getByRole("button", { name: "Review as veto key" }).click();
  await confirm(page, "Apply change");
  await expect(panel(page, "In force now")).toContainText(/Set version\s*2/);

  // Owner and guardians put it back. The first guardian gets the change as text.
  await wallet.use(owner);
  await field(page, "Guardian 3", { exact: true }).fill(g3.address);
  await page.getByRole("button", { name: "Sign as owner" }).click();
  const text = await field(page, "For another device").inputValue();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await wallet.use(g1);
  await field(page, "Signed change").fill(text.replace(g3.address, newKey().address));
  await page.getByRole("button", { name: "Check change" }).click();
  await expect(words(page, "The owner key did not sign this change")).toBeVisible();
  await field(page, "Signed change").fill(text);
  await page.getByRole("button", { name: "Check change" }).click();
  await page.getByRole("button", { name: "Review as guardian" }).click();
  await confirm(page, "Agree to change");
  const collected = panel(page, "Changes guardians voted on");
  await expect(collected).toContainText("Collecting approvals");
  await expect(panel(page, "In force now")).toContainText(/Set version\s*2/);
  await wallet.use(g2);
  await collected.getByRole("button", { name: "Review change" }).click();
  await confirm(page, "Agree to change");
  await expect(panel(page, "In force now")).toContainText(/Set version\s*3/);
  await expect(collected).toContainText("Applied");
  // Nothing that was signed stays behind in the browser.
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toMatch(/signature|0x[0-9a-f]{130}/i);

  // Freeze and unfreeze with the owner key.
  await wallet.use(owner);
  await go(page, "Emergency Freeze");
  await page.getByRole("button", { name: "Freeze account" }).click();
  await confirm(page, "Freeze account", 1);
  await expect(words(page, "Frozen by the owner key").first()).toBeVisible();
  await page.getByRole("button", { name: "Unfreeze account" }).click();
  await confirm(page, "Unfreeze account", 1);
  await expect(words(page, "The account is active")).toBeVisible();
  await expect(page.getByRole("row", { name: /Account unfrozen by the owner key/ })).toBeVisible();

  // A recovery, from the first guardian to the new key.
  await wallet.use(g1);
  await go(page, "Recovery Center");
  await field(page, "New owner key").fill(next.address);
  await page.getByRole("button", { name: "Review recovery" }).click();
  await confirm(page, "Start recovery");
  const request = panel(page, /^New owner key 0x/);
  await expect(request).toContainText("Collecting approvals");
  await expect(request.locator('[data-state="done"]')).toHaveCount(1);
  await expect(request.getByRole("button", { name: "Approve recovery" })).toHaveCount(0);
  await wallet.use(owner);
  await expect(request).toContainText("The owner key has no say in a recovery.");
  await wallet.use(g2);
  await request.getByRole("button", { name: "Approve recovery" }).click();
  await confirm(page, "Approve recovery");
  await expect(request).toContainText("Needs the veto key");
  await expect(request).toContainText("Frozen by guardians");
  await wallet.use(veto);
  await request.getByRole("button", { name: "Confirm recovery" }).click();
  await confirm(page, "Confirm recovery");
  await expect(request).toContainText("In the delay");
  await expect(request.getByRole("button", { name: "Check and finalize" })).toHaveCount(0);
  await page.screenshot({ path: "test-results/v2-recovery.png", fullPage: true });
  await node.increaseTime({ seconds: 601 });
  await expect(request).toContainText("Ready to finalize", { timeout: 30_000 });
  await request.getByRole("button", { name: "Check and finalize" }).click();
  await confirm(page, "Replace the owner key");
  await expect(request).toContainText("Verified: the new owner key is in force", { timeout: 30_000 });
  await expect(request.locator('[data-state="done"]')).toHaveCount(6);
  const [file] = await Promise.all([page.waitForEvent("download"), request.getByRole("button", { name: "Download recovery report" }).click()]);
  expect(JSON.parse(readFileSync(await file.path(), "utf8"))).toMatchObject({ kind: "qguard-recovery", status: "VERIFIED", newOwnerKey: next.address, currentOwnerKey: next.address });

  // The new owner lifts the freeze.
  await wallet.use(next);
  await go(page, "Emergency Freeze");
  await page.getByRole("button", { name: "Unfreeze account" }).click();
  await confirm(page, "Unfreeze account", 1);
  await expect(words(page, "The account is active")).toBeVisible();

  // With an account and its history on screen, every page still fits and can be read by everybody.
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of ["/app/v2", "/app/v2/guardians", "/app/v2/recovery", "/app/v2/freeze", "/app/v2/move"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.waitForTimeout(1_500);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${path} at ${width}`).toBeLessThanOrEqual(0);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map(({ id, nodes }) => `${path} ${id}: ${nodes[0].html}`)).toEqual([]);
      await page.screenshot({ path: `test-results/v2-${width}${path.replaceAll("/", "-")}.png`, fullPage: true });
    }
  }
  expect(problems).toEqual([]);
});

test("version 2: guardians freeze by vote, and the veto key refuses a recovery nobody asked for", async ({ page }) => {
  const [owner, veto, g1, g2, g3, thief] = Array.from({ length: 6 }, newKey);
  await fund(owner, veto, g1, g2);
  const account = await accountV2For(setupFor(owner, veto, [g1, g2, g3]));
  const wallet = await installWallet(page, [owner, veto, g1, g2]);
  await page.goto("/app");
  await wallet.use(g1);
  await connect(page);
  await openV2(page, account);
  await field(page, "New owner key").fill(thief.address);
  await page.getByRole("button", { name: "Review recovery" }).click();
  // Refused in the wallet: nothing may look as if it had started.
  wallet.state.rejectNext = true;
  await dialog(page).getByRole("button", { name: "Start recovery", exact: true }).click();
  await expect(dialog(page).getByText("You declined the request")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(words(page, "No recovery is open")).toBeVisible();
  await page.getByRole("button", { name: "Review recovery" }).click();
  await confirm(page, "Start recovery");

  await wallet.use(g2);
  await go(page, "Emergency Freeze");
  // Starting the recovery was the first vote.
  await expect(panel(page, "With guardians")).toContainText("1 of 2 votes");
  await page.getByRole("button", { name: "Vote to freeze" }).click();
  await confirm(page, "Vote to freeze");
  await expect(words(page, "The owner key cannot lift it.")).toBeVisible();
  await wallet.use(owner);
  await expect(page.getByRole("button", { name: /freeze account$/i })).toBeDisabled();

  await wallet.use(veto);
  await go(page, "Recovery Center");
  const request = panel(page, /^New owner key 0x/);
  await request.getByRole("button", { name: "Refuse recovery" }).click();
  await confirm(page, "Refuse recovery");
  await expect(request).toContainText("Refused or withdrawn");
  await expect(words(page, "No recovery is open")).toBeVisible();
});

const mint = async (to: Address, amounts: bigint[]) => {
  const { rpc, deployment } = chainInfo();
  const payer = newKey();
  await fund(payer);
  const client = createWalletClient({ account: payer, transport: http(rpc) });
  for (const [i, amount] of amounts.entries()) {
    const token = deployment.testTokens[i].address;
    await node.waitForTransactionReceipt({ hash: await client.writeContract({ address: token, abi: testTokenAbi, functionName: "mint", args: [amount], chain: null }) });
    await node.waitForTransactionReceipt({ hash: await client.writeContract({ address: token, abi: erc20Abi, functionName: "transfer", args: [to, amount], chain: null }) });
  }
};

test("move to version 2: a lost answer, a reload, and a batch that something else pushed aside", async ({ page }) => {
  test.setTimeout(240_000);
  const { deployment } = chainInfo();
  const [key, owner, veto, g1, g2, g3, payer] = Array.from({ length: 7 }, newKey);
  await fund(payer);
  const source = await accountFor(key.address);
  await node.setBalance({ address: source, value: parseEther("2") });
  await mint(source, [10n ** 18n]);
  const bad = await accountV2For(setupFor(key, veto, [g1, g2, g3]));
  const account = await accountV2For(setupFor(owner, veto, [g1, g2, g3]));
  const wallet = await installWallet(page, [payer, key]);
  await page.goto("/app");
  await wallet.use(payer, key);
  await connect(page);
  await openAccount(page, source);

  // The old key must not come along, and an account made elsewhere has to be compared by a person.
  await openV2(page, bad);
  await go(page, "Move to V2");
  await expect(words(page, "The old owner key has a part in the new account.")).toBeVisible();
  await openV2(page, account);
  await go(page, "Move to V2");
  await expect(panel(page, "Why leave version 1")).toContainText("A stolen owner key blocks recovery");
  await expect(page.getByRole("button", { name: "Plan and simulate" })).toBeDisabled();
  await field(page, "I compared every address above").check();
  await page.getByRole("button", { name: "Plan and simulate" }).click();
  await expect(panel(page, "Review the move")).toContainText("Simulated");
  await page.screenshot({ path: "test-results/v2-move-review.png", fullPage: true });
  await page.getByRole("button", { name: "Start the move" }).click();

  // Something else uses the account's nonce first, so the planned batch can never run.
  const context = await operations.signingContext(node as never, deployment, source);
  const freeze = operations.setFrozen(context, key.address, true);
  const thaw = operations.setFrozen({ ...context, nonce: context.nonce + 1n }, key.address, false);
  const client = createWalletClient({ account: payer, transport: http(chainInfo().rpc) });
  await expect(page.getByRole("button", { name: "Review batch" })).toBeEnabled({ timeout: 30_000 });
  for (const operation of [freeze, thaw]) {
    const signature = await key.signTypedData(operation.signatures[0].typedData as never);
    const { to, data } = operation.toTransaction([signature]);
    await node.waitForTransactionReceipt({ hash: await client.sendTransaction({ to, data, chain: null }) });
  }
  await expect(words(page, "The move is not complete")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".badge", { hasText: "Did not run" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Review batch" })).toHaveCount(0);
  await expect(panel(page, "Report")).toContainText("Incomplete");
  await page.getByRole("button", { name: "Plan what is left" }).click();
  await field(page, "I compared every address above").check();
  await page.getByRole("button", { name: "Plan and simulate" }).click();
  await page.getByRole("button", { name: "Start the move" }).click();

  // The wallet sends it and never answers. After a reload the chain says what happened.
  wallet.state.silent = "sends";
  await page.getByRole("button", { name: "Review batch" }).click();
  await dialog(page).getByRole("button", { name: /^Sign with/ }).click();
  await dialog(page).getByRole("button", { name: "Send batch", exact: true }).click();
  await expect.poll(() => node.getBalance({ address: account }), { timeout: 30_000 }).toBe(parseEther("2"));
  wallet.state.silent = null;
  await page.reload();
  await expect(words(page, "Every batch is final and every amount arrived")).toBeVisible({ timeout: 30_000 });
  expect(wallet.state.requests.filter((method) => method === "eth_sendTransaction")).toHaveLength(1);
  await expect(panel(page, "Report")).toContainText("Verified", { timeout: 30_000 });
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download JSON" }).click()]);
  const report = JSON.parse(readFileSync(await file.path(), "utf8"));
  expect(report).toMatchObject({ kind: "qguard-account-move", status: "VERIFIED", source, destination: account, missing: [] });
  const token = { address: deployment.testTokens[0].address, abi: erc20Abi, functionName: "balanceOf" } as const;
  expect(await node.readContract({ ...token, args: [account] })).toBe(10n ** 18n);
  expect(await node.readContract({ ...token, args: [source] })).toBe(0n);
  await page.screenshot({ path: "test-results/v2-move-done.png", fullPage: true });
});

test("without version 2: the pages say so, offer nothing, and version 1 works", async ({ page }) => {
  const site = "http://127.0.0.1:3459";
  const key = newKey();
  await fund(key);
  const source = await accountFor(key.address);
  const wallet = await installWallet(page, [key]);
  await page.goto(`${site}/app`);
  await connect(page);
  for (const name of ["Create V2 Account", "Keys and Guardians", "Recovery Center", "Emergency Freeze", "Move to V2"]) {
    await go(page, name);
    await expect(words(page, "Recovery V2 is not deployed on QMS Testnet")).toBeVisible();
    await expect(words(page, "Not available on QMS Testnet yet")).toBeVisible();
    await expect(page.locator("main").getByRole("button").filter({ visible: true })).toHaveCount(0);
  }
  await openAccount(page, source);
  await go(page, "Account Security");
  await expect(panel(page, "Protection")).toContainText("Version 1");
  await expect(panel(page, "Limits of this account")).toContainText("A stolen owner key blocks recovery");
  await go(page, "Security");
  await page.getByRole("button", { name: "Freeze account" }).click();
  await confirm(page, "Freeze account", 1);
  expect(await node.readContract({ address: source, abi: accountAbi, functionName: "frozen" })).toBe(true);
  expect(wallet.state.requests.filter((method) => method === "eth_sendTransaction")).toHaveLength(1);
});
