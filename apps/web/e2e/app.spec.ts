import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { parseEther } from "viem";
import { chainInfo, installWallet, newKey, testClient } from "./wallet";

const connect = async (page: Page) => {
  await page.getByRole("button", { name: "Connect wallet" }).first().click();
  await page.getByRole("button", { name: "Test Wallet" }).click();
  await expect(page.getByRole("banner").getByRole("button", { name: /^0x/ })).toBeVisible();
};
const go = async (page: Page, name: string) => {
  const menu = page.getByRole("button", { name: "Open menu" });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("navigation", { name: "App" }).getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
};
/** Next keeps the pages you left in the document, hidden. */
const card = (page: Page) => page.locator(".account-card").filter({ visible: true });
const dialog = (page: Page) => page.locator(".action-dialog");
/** Confirms the open action, signing first when it asks for that, and waits for finality. */
const confirm = async (page: Page, button: string, signatures = 0) => {
  for (let i = 0; i < signatures; i++) {
    await dialog(page).getByRole("button", { name: /^Sign with/ }).click();
    if (i + 1 < signatures) await expect(dialog(page).locator('[data-state="done"]')).toHaveCount(i + 1);
  }
  await dialog(page).getByRole("button", { name: button, exact: true }).click();
  await expect(dialog(page).getByText("Final", { exact: true })).toBeVisible({ timeout: 30_000 });
  await dialog(page).getByRole("button", { name: "Close" }).last().click();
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
  await page.getByRole("button", { name: "Mint 100 QTB" }).click();
  await confirm(page, "Mint QTB");
  await expect(page.getByRole("row", { name: /QTB/ })).toContainText("100");

  // Flow B
  await go(page, "Scanner");
  await expect(page.getByText("The public key is already on-chain")).toBeVisible();
  await expect(page.getByText("Regular wallet (EOA)")).toBeVisible();

  // Flow C
  await go(page, "Account");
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
  await expect(page.getByText("Next signature number")).toBeVisible();
  const address = await card(page).locator("a").first().getAttribute("href").then((href) => href!.split("/").pop() as `0x${string}`);

  // Flow D and E, with a refusal and a reload in the middle.
  await go(page, "Migration");
  await expect(page.getByText("Choose what to move")).toBeVisible();
  await page.getByLabel("Amount of QTB to move").fill("40.5");
  await page.getByRole("button", { name: "Review plan" }).click();
  await expect(page.getByText("Kept for gas")).toBeVisible();
  await page.getByRole("button", { name: "Start migration" }).click();
  wallet.state.rejectNext = true;
  await page.getByRole("button", { name: "Review transfer" }).click();
  await dialog(page).getByRole("button", { name: "Move QTA" }).click();
  await expect(dialog(page).getByText("You declined the request")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Declined in your wallet").first()).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await confirm(page, "Move QTA");
  await expect(page.locator('.stepper [data-state="done"]')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('.stepper [data-state="done"]')).toHaveCount(1);
  for (const symbol of ["QTB", "QMS"]) {
    await page.getByRole("button", { name: "Review transfer" }).click();
    await confirm(page, `Move ${symbol}`);
  }
  await expect(page.locator('.stepper [data-state="done"]')).toHaveCount(3);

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
  await expect(dialog(page).getByRole("button", { name: "Replace key", exact: true })).toBeDisabled();
  await node.setBalance({ address: source.address, value: parseEther("1") });
  await dialog(page).getByRole("button", { name: "Check again" }).click();
  await confirm(page, "Replace key");
  await expect(card(page)).toContainText("Key epoch 2");
  await expect(card(page).locator("a").first()).toHaveAttribute("href", new RegExp(address));
  await expect(page.getByText("Key epoch 2, replaced by the owner")).toBeVisible();

  await page.getByRole("button", { name: "Freeze account" }).click();
  await confirm(page, "Freeze account", 1);
  await expect(card(page)).toContainText("Frozen by the owner key");
  await go(page, "Account");
  await expect(page.getByText("The account is frozen.")).toBeVisible();
  await go(page, "Security");
  await page.getByRole("button", { name: "Unfreeze account" }).click();
  await confirm(page, "Unfreeze account", 1);

  // The new key can spend.
  await go(page, "Account");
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
  await expect(page.getByRole("button", { name: "Carry out recovery" })).toHaveCount(0);
  await page.screenshot({ path: "test-results/recovery-waiting.png", fullPage: true });
  await node.increaseTime({ seconds: 601 });
  await node.mine({ blocks: 1 });
  await page.getByRole("button", { name: "Carry out recovery" }).click();
  await confirm(page, "Replace the key");
  await expect(card(page)).toContainText("Key epoch 3");
  await expect(page.getByText("Carried out", { exact: true })).toBeVisible();

  await go(page, "Activity");
  await expect(page.getByText("Recovery carried out, now epoch 3")).toBeVisible();
  await expect(page.locator("li", { hasText: "Migrate QTA" })).toContainText("Final");
  await page.screenshot({ path: "test-results/activity.png", fullPage: true });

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
  await expect(page.getByRole("heading", { level: 1, name: "Docs" })).toBeVisible();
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

test("a dead RPC blocks sending and never shows a zero balance", async ({ page }) => {
  const source = newKey();
  await testClient().setBalance({ address: source.address, value: parseEther("3") });
  await installWallet(page, [source]);
  await page.goto("/app/assets");
  await connect(page);
  await expect(page.getByRole("row", { name: /^QMS/ })).toContainText("3");
  await page.route(`${chainInfo().rpc}/**`, (route) => route.abort());
  await page.getByRole("button", { name: "Refresh" }).first().click();
  await expect(page.getByText("Stale", { exact: true })).toBeVisible({ timeout: 40_000 });
  await expect(page.getByRole("row", { name: /^QMS/ })).toContainText("3");
});

for (const [name, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }], ["small phone", { width: 320, height: 640 }]] as const) {
  test(`every page fits and is accessible: ${name}`, async ({ page }) => {
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(`${page.url()} ${error.message}`));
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
