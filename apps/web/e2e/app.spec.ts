import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createWalletClient, encodeAbiParameters, http, parseEther, type Address } from "viem";
import { factoryAbi } from "qguard-sdk";
import { chainInfo, installWallet, newKey, testClient } from "./wallet";

const connect = async (page: Page) => {
  await page.getByRole("button", { name: "Connect wallet" }).first().click();
  await page.getByRole("button", { name: "Test Wallet" }).click();
  await expect(page.getByRole("banner").getByRole("button", { name: /^0x/ })).toBeVisible();
};
/** The main endpoint and its backup. */
const everyRpc = /^http:\/\/(127\.0\.0\.1|localhost):8571\//;
const go = async (page: Page, name: string) => {
  const menu = page.getByRole("button", { name: "Open menu" });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("navigation", { name: "App" }).getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
};
/** Next keeps the pages you left in the document, hidden. */
const card = (page: Page) => page.locator(".identity").filter({ visible: true });
const dialog = (page: Page) => page.locator("dialog.modal");
/** Confirms the open action, signing first when it asks for that, and waits for finality. */
const confirm = async (page: Page, button: string, signatures = 0) => {
  for (let i = 0; i < signatures; i++) {
    await dialog(page).getByRole("button", { name: /^Sign with/ }).click();
    if (i + 1 < signatures) await expect(dialog(page).locator('[data-state="done"]')).toHaveCount(i + 1);
  }
  await dialog(page).getByRole("button", { name: button, exact: true }).click();
  await expect(dialog(page).locator(".badge", { hasText: "Finalized" })).toBeVisible({ timeout: 30_000 });
  await expect(dialog(page).locator(".badge", { hasText: "Success" })).toBeVisible();
  await dialog(page).getByRole("button", { name: "Done" }).click();
  await expect(dialog(page)).toHaveCount(0);
};

test("the whole flow: scan, create, migrate, replace key, freeze, recover", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  const [source, key1, key2, key3, g1, g2, g3] = Array.from({ length: 7 }, newKey);
  const node = testClient();
  for (const key of [source, g1, g2]) await node.setBalance({ address: key.address, value: parseEther("10") });
  const wallet = await installWallet(page, [source, key1, key2, key3, g1, g2, g3], 1);
  await page.goto("/app");
  await wallet.use(source);

  // Flow A: refused, then connected on the wrong chain, then switched.
  wallet.state.rejectNext = true;
  await page.getByRole("button", { name: "Connect wallet" }).first().click();
  await page.getByRole("button", { name: "Test Wallet" }).click();
  await expect(page.getByText("You declined the request in your wallet.")).toBeVisible();
  await page.getByRole("button", { name: "Test Wallet" }).click();
  await expect(page.getByText("Your wallet is on another network")).toBeVisible();
  await page.getByRole("button", { name: "Switch to QMS Testnet" }).click();
  await expect(page.getByText("Your wallet is on another network")).toHaveCount(0);
  // Connecting must never ask for a signature or a transaction.
  expect(wallet.state.requests.filter((m) => /sign|send/i.test(m))).toEqual([]);

  await go(page, "Assets");
  await page.getByRole("button", { name: "Mint 100 QTA" }).click();
  await confirm(page, "Mint QTA");
  // Closed early: the outcome is announced instead.
  await page.getByRole("button", { name: "Mint 100 QTB" }).click();
  await dialog(page).getByRole("button", { name: "Mint QTB" }).click();
  await dialog(page).getByRole("button", { name: "Done" }).click();
  await expect(page.locator(".toast", { hasText: "Mint QTB: succeeded and final" })).toBeVisible();
  await expect(page.getByRole("row", { name: /QTB/ })).toContainText("100");

  // Flow B
  await go(page, "Scanner");
  await expect(page.getByText("The public key is already on-chain")).toBeVisible();
  await expect(page.getByText("Regular wallet (EOA)").filter({ visible: true })).toBeVisible();

  // Flow C
  await go(page, "Smart Account");
  await page.getByLabel("Key", { exact: true }).fill(key1.address);
  for (const [i, guardian] of [g1, g1, g3].entries()) await page.getByLabel(`Guardian ${i + 1}`).fill(guardian.address);
  await expect(page.getByText("This guardian is already in the list.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Review account" })).toBeDisabled();
  await page.getByLabel("Guardian 2").fill(g2.address);
  await page.getByLabel("Recovery delay").selectOption("600");
  await page.getByRole("button", { name: "Review account" }).click();
  // The new key is not shared with the site yet.
  await expect(dialog(page).getByText(/Your wallet has not shared/)).toBeVisible();
  await wallet.use(source, key1);
  await confirm(page, "Create account", 1);
  await expect(page.getByText("Account details")).toBeVisible();
  const address = await card(page).locator("a").first().getAttribute("href").then((href) => href!.split("/").pop() as `0x${string}`);

  // Flow D and E, with a refusal and a reload in the middle.
  await go(page, "Migration");
  await expect(page.getByRole("heading", { name: "Select assets" })).toBeVisible();
  await page.getByLabel("Amount of QTB to move").fill("40.5");
  await page.screenshot({ path: "test-results/migration-choose.png", fullPage: true });
  await page.getByRole("button", { name: "Review plan" }).click();
  await expect(page.getByText("Kept for gas")).toBeVisible();
  await page.screenshot({ path: "test-results/migration-review.png", fullPage: true });
  await page.getByRole("button", { name: "Start migration" }).click();
  wallet.state.rejectNext = true;
  await page.getByRole("button", { name: "Review transfer" }).click();
  await dialog(page).getByRole("button", { name: "Move QTA" }).click();
  await expect(dialog(page).getByText("You declined the request")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Declined in your wallet").first()).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await confirm(page, "Move QTA");
  await expect(page.locator('.transfers > [data-state="done"]')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('.transfers > [data-state="done"]')).toHaveCount(1);
  for (const symbol of ["QTB", "QMS"]) {
    await page.getByRole("button", { name: "Review transfer" }).click();
    await confirm(page, `Move ${symbol}`);
  }
  await expect(page.locator('.transfers > [data-state="done"]')).toHaveCount(3);

  // Flow F
  await expect(page.getByRole("heading", { name: "The old key still works" }).or(page.getByText("The old key still works"))).toBeVisible();
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download JSON" }).click()]);
  const report = JSON.parse(readFileSync(await file.path(), "utf8"));
  expect(report).toMatchObject({ schemaVersion: "1.1", chainId: 19480, status: "VERIFIED", evidenceLevel: "RPC_OBSERVED", destination: address, missing: [] });
  expect(report.assets.map((a: { asset: string; amount: string }) => [a.asset, a.amount]).slice(0, 2)).toEqual([["QTA", "100"], ["QTB", "40.5"]]);
  await page.screenshot({ path: "test-results/migration-done.png", fullPage: true });

  // Flow G
  await wallet.use(source, key1, key2);
  await go(page, "Security");
  await page.getByRole("textbox", { name: "New key", exact: true }).fill(key2.address);
  await page.getByRole("button", { name: "Review new key" }).click();
  await dialog(page).getByRole("button", { name: /^Sign with/ }).click();
  await expect(dialog(page).locator('[data-state="done"]')).toHaveCount(1);
  await dialog(page).getByRole("button", { name: /^Sign with/ }).click();
  // Moving everything left the source without gas; the dialog says so before sending.
  await expect(dialog(page).getByText("does not have enough QMS")).toBeVisible();
  await page.screenshot({ path: "test-results/modal.png" });
  await expect(dialog(page).getByRole("button", { name: "Replace key", exact: true })).toBeDisabled();
  await node.setBalance({ address: source.address, value: parseEther("1") });
  await dialog(page).getByRole("button", { name: "Check again" }).click();
  await confirm(page, "Replace key");
  await expect(card(page)).toContainText("Key epoch2");
  await expect(card(page).locator("a").first()).toHaveAttribute("href", new RegExp(address));
  await expect(page.getByRole("row", { name: /Key replaced, now epoch 2/ })).toBeVisible();

  await page.getByRole("button", { name: "Freeze account" }).click();
  await confirm(page, "Freeze account", 1);
  await expect(card(page)).toContainText("Frozen by the owner key");
  await go(page, "Smart Account");
  await expect(page.getByText("The account is frozen.")).toBeVisible();
  await page.screenshot({ path: "test-results/account-frozen.png", fullPage: true });
  await go(page, "Security");
  await page.screenshot({ path: "test-results/security-frozen.png", fullPage: true });
  await page.getByRole("button", { name: "Unfreeze account" }).click();
  await confirm(page, "Unfreeze account", 1);

  // The new key can spend.
  await go(page, "Smart Account");
  await page.getByRole("textbox", { name: "Amount", exact: true }).fill("0.5");
  await page.getByRole("textbox", { name: "Recipient", exact: true }).fill(g3.address);
  await page.getByRole("button", { name: "Review transfer" }).click();
  await confirm(page, "Send QMS", 1);
  expect(await node.getBalance({ address: g3.address })).toBe(parseEther("0.5"));

  // Flow H
  await go(page, "Recovery");
  await expect(page.getByRole("button", { name: "Review proposal" })).toBeDisabled();
  await wallet.use(g1);
  await page.getByRole("textbox", { name: "New key", exact: true }).fill(key3.address);
  await page.getByRole("button", { name: "Review proposal" }).click();
  await confirm(page, "Propose recovery");
  await expect(page.getByText("Collecting approvals")).toBeVisible();
  await wallet.use(g2);
  await page.getByRole("button", { name: "Approve recovery" }).click();
  await confirm(page, "Approve recovery");
  await expect(page.getByText("In the delay")).toBeVisible();
  await expect(page.getByRole("button", { name: "Finalize recovery" })).toHaveCount(0);
  await page.screenshot({ path: "test-results/recovery-waiting.png", fullPage: true });
  await node.increaseTime({ seconds: 601 });
  await node.mine({ blocks: 1 });
  await page.getByRole("button", { name: "Finalize recovery" }).click();
  await confirm(page, "Replace the key");
  await expect(card(page)).toContainText("Key epoch3");
  await expect(page.locator(".badge", { hasText: "Finalized" })).toBeVisible();

  await go(page, "Activity");
  const row = page.getByRole("row", { name: /Migrate QTA/ });
  await expect(row).toContainText("Success");
  await expect(row).toContainText("Finalized");
  await page.getByLabel("Type", { exact: true }).selectOption("Recovery");
  await expect(row).toHaveCount(0);
  await expect(page.getByRole("row", { name: /Propose recovery/ })).toBeVisible();
  await page.getByLabel("From date").fill("2100-01-01");
  await expect(page.getByText("No transaction matches these filters.")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await row.getByRole("button", { name: /show details/ }).click();
  const drawer = page.getByRole("dialog", { name: "Migrate QTA" });
  await expect(drawer.getByText("Gas used")).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: "test-results/activity-drawer.png" });
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await page.screenshot({ path: "test-results/activity.png", fullPage: true });

  await page.getByRole("button", { name: "Account events" }).click();
  await expect(page.getByText("Recovery finalized, now epoch 3")).toBeVisible();
  await go(page, "Overview");
  await expect(page.getByText("5 of 5")).toBeVisible();
  await page.screenshot({ path: "test-results/overview-done.png", fullPage: true });

  // Nothing secret is kept in the browser.
  const stored = await page.evaluate(() => JSON.stringify(localStorage));
  expect(stored).not.toMatch(/0x[0-9a-f]{130}/i);
  expect(problems).toEqual([]);
});

test("the landing page leads into the app and the docs", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Launch App" }).first().click();
  await expect(page).toHaveURL(/\/app$/);
  await page.goto("/");
  await page.getByRole("link", { name: "Explore Documentation" }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Documentation" })).toBeVisible();
});

test("a wallet on another genesis cannot send", async ({ page }) => {
  const source = newKey();
  await testClient().setBalance({ address: source.address, value: parseEther("1") });
  const wallet = await installWallet(page, [source]);
  await page.goto("/app/assets");
  await connect(page);
  wallet.state.fakeGenesis = true;
  await page.getByRole("button", { name: "Mint 100 QTA" }).click();
  await dialog(page).getByRole("button", { name: "Mint QTA" }).click();
  await expect(dialog(page).getByText(/different network that uses the same chain ID/)).toBeVisible();
  expect(wallet.state.requests).not.toContain("eth_sendTransaction");
});

/** A smart account made outside the page, with its own key and guardians. */
async function accountFor(key: Address, guardians = [newKey(), newKey(), newKey()].map((g) => g.address)) {
  const { rpc, deployment } = chainInfo();
  const node = testClient();
  const payer = newKey();
  await node.setBalance({ address: payer.address, value: parseEther("1") });
  const config = {
    validator: deployment.contracts.ecdsaValidator.address, validatorConfig: encodeAbiParameters([{ type: "address" }], [key]),
    guardians, guardianThreshold: 2n, recoveryDelay: 86_400n,
  };
  const call = { address: deployment.contracts.factory.address, abi: factoryAbi, args: [config, `0x${"00".repeat(32)}`] } as const;
  const account = await node.readContract({ ...call, functionName: "predictAddress" });
  const hash = await createWalletClient({ account: payer, transport: http(rpc) }).writeContract({ ...call, functionName: "createAccount", chain: null });
  await node.waitForTransactionReceipt({ hash });
  return account;
}
const openAccount = async (page: Page, account: Address) => {
  await go(page, "Smart Account");
  await page.getByLabel("Account address").fill(account);
  await page.getByRole("button", { name: "Open account" }).click();
  await expect(page.getByText("Account details")).toBeVisible();
};

test("a wallet on another genesis cannot sign either", async ({ page }) => {
  const [source, owner] = [newKey(), newKey()];
  await testClient().setBalance({ address: source.address, value: parseEther("1") });
  const account = await accountFor(owner.address);
  const wallet = await installWallet(page, [source, owner]);
  await page.goto("/app");
  await connect(page);
  await openAccount(page, account);
  await go(page, "Security");
  await page.getByRole("button", { name: "Freeze account" }).click();
  wallet.state.fakeGenesis = true;
  await dialog(page).getByRole("button", { name: /^Sign with/ }).click();
  await expect(dialog(page).getByText(/different network that uses the same chain ID/)).toBeVisible();
  expect(wallet.state.requests).not.toContain("eth_signTypedData_v4");
});

test("a wallet that picks its own nonce and never answers does not cause a second transfer", async ({ page }) => {
  const [source, owner] = [newKey(), newKey()];
  const node = testClient();
  await node.setBalance({ address: source.address, value: parseEther("5") });
  const account = await accountFor(owner.address);
  const wallet = await installWallet(page, [source]);
  await page.goto("/app");
  await connect(page);
  await openAccount(page, account);
  await go(page, "Migration");
  await page.getByLabel("Amount of QMS to move").fill("1.5");
  await page.getByRole("button", { name: "Review plan" }).click();
  // The wallet never shared the key that will control the assets.
  await expect(page.getByText("Check who controls the destination")).toBeVisible();
  await page.getByRole("button", { name: "Start migration" }).click();
  await page.getByRole("button", { name: "Review transfer" }).click();
  wallet.state.ownNonceAndNoAnswer = true;
  await dialog(page).getByRole("button", { name: "Move QMS" }).click();
  await expect(dialog(page).getByText("Your wallet did not say whether this was sent")).toBeVisible();
  // Offering the button again would invite a second transfer.
  await expect(dialog(page).getByRole("button", { name: "Move QMS" })).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(page.locator('.transfers > [data-state="done"]')).toHaveCount(1, { timeout: 30_000 });
  expect(await node.getBalance({ address: account })).toBe(parseEther("1.5"));
  expect(wallet.state.requests.filter((method) => method === "eth_sendTransaction")).toHaveLength(1);
  // The page shows what is left now, and the transfer is in the list although the wallet never named it.
  await expect(page.locator(".rows > div", { hasText: "QMS left in the source" })).toContainText("3.49");
  await go(page, "Activity");
  await expect(page.getByRole("row", { name: /Migrate QMS/ })).toContainText("Success");
});

test("a failed transaction is shown as failed, also once it is final", async ({ page }) => {
  const source = newKey();
  await testClient().setBalance({ address: source.address, value: parseEther("1") });
  const wallet = await installWallet(page, [source]);
  await page.goto("/app/assets");
  await connect(page);
  wallet.state.starveGas = true;
  await page.getByRole("button", { name: "Mint 100 QTA" }).click();
  await dialog(page).getByRole("button", { name: "Mint QTA" }).click();
  await expect(dialog(page).locator(".badge", { hasText: "Finalized" })).toBeVisible({ timeout: 30_000 });
  await expect(dialog(page).locator(".badge", { hasText: "Failed" })).toBeVisible();
  await expect(dialog(page).locator(".badge", { hasText: "Success" })).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Done" }).click();
  await go(page, "Activity");
  await expect(page.getByRole("row", { name: /Mint QTA/ })).toContainText("Failed");
});

test("a testnet restart while the app is open stops sending", async ({ page }) => {
  const source = newKey();
  await testClient().setBalance({ address: source.address, value: parseEther("1") });
  const wallet = await installWallet(page, [source]);
  await page.goto("/app/assets");
  await connect(page);
  await page.getByRole("button", { name: "Mint 100 QTA" }).click();
  await expect(dialog(page).getByRole("button", { name: "Mint QTA" })).toBeEnabled();
  await page.route(`${chainInfo().rpc}/**`, async (route) => {
    const { method, params } = route.request().postDataJSON() ?? {};
    if (method !== "eth_getBlockByNumber" || params[0] !== "0x0") return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    body.result.hash = `0x${"77".repeat(32)}`;
    return route.fulfill({ response, json: body });
  });
  await dialog(page).getByRole("button", { name: "Mint QTA" }).click();
  await expect(dialog(page).getByText(/QMS Testnet was restarted/)).toBeVisible();
  expect(wallet.state.requests).not.toContain("eth_sendTransaction");
  await page.reload();
  await expect(page.getByRole("alert").getByText("Sending is off", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Mint 100 QTA" })).toBeDisabled();
});

test("a rate-limited RPC is named, and nothing reads as zero", async ({ page }) => {
  await installWallet(page, [newKey()]);
  await page.route(everyRpc, (route) => route.fulfill({ status: 429, headers: { "access-control-allow-origin": "*" }, body: "slow down" }));
  await page.goto("/app/scanner");
  await page.getByLabel("Address", { exact: true }).fill(newKey().address);
  await page.getByRole("button", { name: "Start scan" }).click();
  await expect(page.getByText(/limiting requests/).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Failed", { exact: true })).toBeVisible();
  await expect(page.getByRole("table", { name: "Assets" })).toHaveCount(0);
});

test("a dead RPC blocks sending and never shows a zero balance", async ({ page }) => {
  const source = newKey();
  await testClient().setBalance({ address: source.address, value: parseEther("3") });
  await installWallet(page, [source]);
  await page.goto("/app/assets");
  await connect(page);
  await expect(page.getByRole("row", { name: /^QMS/ })).toContainText("3");
  await page.route(everyRpc, (route) => route.abort());
  await page.getByRole("button", { name: "Refresh" }).first().click();
  await expect(page.getByText("Stale", { exact: true })).toBeVisible({ timeout: 40_000 });
  await expect(page.getByRole("row", { name: /^QMS/ })).toContainText("3");
});

test("with only a backup endpoint, balances stay readable and sending waits", async ({ page }) => {
  const source = newKey();
  await testClient().setBalance({ address: source.address, value: parseEther("3") });
  const wallet = await installWallet(page, [source]);
  await page.route(`${chainInfo().rpc}/**`, (route) => route.abort());
  await page.goto("/app/assets");
  await connect(page);
  await expect(page.getByRole("row", { name: /^QMS/ })).toContainText("3");
  await expect(page.getByText(/main QMS endpoint does not answer/).first()).toBeVisible({ timeout: 90_000 });
  await expect(page.getByRole("button", { name: "Mint 100 QTA" })).toBeDisabled();
  await page.unroute(`${chainInfo().rpc}/**`);
  await expect(async () => {
    const again = page.getByRole("button", { name: "Check again" });
    if (await again.isVisible()) await again.click();
    await expect(page.getByRole("button", { name: "Mint 100 QTA" })).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  expect(wallet.state.requests).not.toContain("eth_sendTransaction");
});

test("navigation: collapsible sidebar, drawer, search and connect dialog", async ({ page }) => {
  await installWallet(page, [newKey()]);
  await page.goto("/app");
  const sidebar = page.locator(".app-side");
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  expect((await sidebar.boundingBox())!.width).toBe(72);
  await page.reload();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await go(page, "Assets");
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  expect((await sidebar.boundingBox())!.width).toBe(240);
  await expect(page.getByRole("link", { name: "Settings" })).toHaveCount(0);

  await connect(page);
  await expect(page.getByRole("row", { name: /^QMS/ })).toBeVisible();
  await page.getByLabel("Search").fill("nothing like this");
  await expect(page.getByText("No asset matches this search.")).toBeVisible();
  await page.getByRole("banner").getByRole("button", { name: /^0x/ }).click();
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByRole("banner").getByRole("button", { name: "Connect wallet" })).toBeVisible();

  await page.setViewportSize({ width: 375, height: 667 });
  const opener = page.getByRole("button", { name: "Open menu" });
  await opener.click();
  const drawer = page.getByRole("dialog", { name: "Navigation" });
  await expect(drawer).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: "test-results/drawer.png" });
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(opener).toBeFocused();
  await go(page, "Recovery");
  await expect(drawer).toHaveCount(0);
  await expect(page).toHaveURL(/recovery$/);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/docs#limits");
  await expect(page.getByRole("navigation", { name: "Documentation" }).getByRole("link", { name: "Limitations" })).toHaveAttribute("aria-current", "location");
});

for (const [name, viewport] of [
  ["1920", { width: 1920, height: 1080 }], ["1440", { width: 1440, height: 900 }], ["1024", { width: 1024, height: 768 }],
  ["768", { width: 768, height: 1024 }], ["390", { width: 390, height: 844 }], ["375", { width: 375, height: 667 }], ["320", { width: 320, height: 640 }],
] as const) {
  test(`every page fits and is accessible: ${name}`, async ({ page }) => {
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(`${page.url()} ${error.message}`));
    page.on("console", (message) => /Content Security Policy/i.test(message.text()) && problems.push(`${page.url()} ${message.text()}`));
    await page.setViewportSize(viewport);
    const source = newKey();
    await installWallet(page, [source]);
    await page.goto("/app");
    await connect(page);
    for (const path of ["/", "/app", "/app/scanner", "/app/migration", "/app/assets", "/app/account", "/app/security", "/app/recovery", "/app/activity", "/docs"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.waitForTimeout(700);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map(({ id, nodes }) => `${path} ${id}: ${nodes[0].html}`)).toEqual([]);
      await page.screenshot({ path: `test-results/${name}${path.replaceAll("/", "-")}.png`, fullPage: true });
    }
    expect(problems).toEqual([]);
  });
}
