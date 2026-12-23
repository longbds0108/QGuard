import { devices, expect, test, type Page } from "@playwright/test";
import { parseEther, type Address, type PrivateKeyAccount } from "viem";
import { accountFor, confirm, connect, dialog, go, openAccount } from "./steps";
import { installWallet, newKey, testClient } from "./wallet";

/** Wallet sessions that end, change or break off. The wallet is a stand-in with throwaway keys. */

const shownWallet = (page: Page) => page.getByRole("banner").getByRole("button", { name: /^0x/ });
const connectButton = (page: Page) => page.getByRole("banner").getByRole("button", { name: "Connect wallet" });
const sends = (wallet: Awaited<ReturnType<typeof installWallet>>) => wallet.state.requests.filter((method) => method === "eth_sendTransaction").length;

/** A plan to move 1.5 QMS, with its confirmation open. */
async function startPlan(page: Page, source: PrivateKeyAccount) {
  const node = testClient();
  await node.setBalance({ address: source.address, value: parseEther("5") });
  const account = await accountFor(newKey().address);
  await page.goto("/app");
  await connect(page);
  await openAccount(page, account);
  await go(page, "Migration");
  await page.getByLabel("Amount of QMS to move").fill("1.5");
  await page.getByRole("button", { name: "Review plan" }).click();
  await page.getByRole("button", { name: "Start migration" }).click();
  await page.getByRole("button", { name: "Review transfer" }).click();
  await expect(dialog(page).getByRole("button", { name: "Move QMS" })).toBeEnabled();
  return account;
}
const balanceOf = (address: Address) => testClient().getBalance({ address });
/** Closes the page and opens a new one in the same browser, with the same wallet. */
async function reopen(page: Page, keys: PrivateKeyAccount[], allowed = true) {
  const next = await page.context().newPage();
  await page.close();
  const wallet = await installWallet(next, keys);
  wallet.state.allowed = allowed;
  await next.goto("/app/migration");
  return { page: next, wallet };
}

test("locking the wallet ends the session, and another account takes over", async ({ page }) => {
  const [first, second] = [newKey(), newKey()];
  const wallet = await installWallet(page, [first, second]);
  await page.goto("/app/assets");
  await wallet.use(first);
  await connect(page);
  await wallet.use(second);
  await expect(shownWallet(page)).toContainText(second.address.slice(-4));
  await wallet.use();
  await expect(connectButton(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Mint 100 QTA" })).toBeDisabled();
  // Unlocked again, the wallet offers the account by itself.
  await wallet.use(first);
  await expect(shownWallet(page)).toContainText(first.address.slice(-4));
  expect(wallet.state.requests.filter((method) => /sign|send/i.test(method))).toEqual([]);
});

test("changing the network in the wallet while a confirmation is open sends nothing there", async ({ page }) => {
  const source = newKey();
  await testClient().setBalance({ address: source.address, value: parseEther("1") });
  const wallet = await installWallet(page, [source]);
  await page.goto("/app/assets");
  await connect(page);
  await page.getByRole("button", { name: "Mint 100 QTA" }).click();
  await expect(dialog(page).getByRole("button", { name: "Mint QTA" })).toBeEnabled();
  await wallet.network(1);
  // The page may ask the wallet to switch back, but must not send on the other network.
  wallet.state.stayOnNetwork = true;
  await dialog(page).getByRole("button", { name: "Mint QTA" }).click();
  await expect(dialog(page).getByRole("button", { name: "Mint QTA" })).toBeEnabled();
  expect(sends(wallet)).toBe(0);
  wallet.state.stayOnNetwork = false;
  await wallet.network(19480);
  await confirm(page, "Mint QTA");
  expect(sends(wallet)).toBe(1);
});

test("a plan waits for the account it belongs to", async ({ page }) => {
  const [source, other] = [newKey(), newKey()];
  const wallet = await installWallet(page, [source, other]);
  await wallet.use(source);
  await startPlan(page, source);
  await wallet.use(other);
  await expect(dialog(page).getByText(/Your wallet has not shared/)).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "Move QMS" })).toBeDisabled();
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText(/^Connect 0x.* to continue this plan/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Review transfer" })).toBeDisabled();
  await wallet.use(source);
  await expect(page.getByRole("button", { name: "Review transfer" })).toBeEnabled();
  expect(sends(wallet)).toBe(0);
});

test("an allowed wallet comes back without a prompt, a revoked one does not come back", async ({ page }) => {
  const source = newKey();
  await installWallet(page, [source]);
  await page.goto("/app");
  await connect(page);
  const second = await reopen(page, [source]);
  await expect(shownWallet(second.page)).toBeVisible();
  expect(second.wallet.state.requests).not.toContain("eth_requestAccounts");
  const third = await reopen(second.page, [source], false);
  await expect(connectButton(third.page)).toBeVisible();
  expect(third.wallet.state.requests).not.toContain("eth_requestAccounts");
});

test("browser closed after the wallet sent: the transfer is found and not offered again", async ({ page }) => {
  const source = newKey();
  const wallet = await installWallet(page, [source]);
  const account = await startPlan(page, source);
  wallet.state.silent = "sends";
  await dialog(page).getByRole("button", { name: "Move QMS" }).click();
  await expect.poll(() => balanceOf(account)).toBe(parseEther("1.5"));
  const next = await reopen(page, [source]);
  await expect(next.page.locator('.transfers > [data-state="done"]')).toHaveCount(1, { timeout: 30_000 });
  await expect(next.page.getByRole("button", { name: /Review transfer|Try again/ })).toHaveCount(0);
  expect(await balanceOf(account)).toBe(parseEther("1.5"));
  expect(sends(next.wallet)).toBe(0);
});

test("browser closed before the wallet sent: asks before a second attempt", async ({ page }) => {
  const source = newKey();
  const wallet = await installWallet(page, [source]);
  const account = await startPlan(page, source);
  wallet.state.silent = "does not send";
  await dialog(page).getByRole("button", { name: "Move QMS" }).click();
  await expect.poll(() => sends(wallet)).toBe(1);
  let next = await reopen(page, [source]);
  // It could still be open in the wallet, so there is no button to send it again yet.
  await expect(next.page.getByText(/no sign of this transfer/)).toBeVisible();
  await expect(next.page.getByRole("button", { name: /Review transfer|Try again|nothing pending/ })).toHaveCount(0);
  // The same, three minutes later.
  await next.page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) => name.startsWith("qguard:v1:"))!;
    const saved = JSON.parse(localStorage.getItem(key)!);
    saved.plans[0].steps[0].askedAt -= 180_000;
    localStorage.setItem(key, JSON.stringify(saved));
  });
  next = await reopen(next.page, [source]);
  await next.page.getByRole("button", { name: "My wallet shows nothing pending" }).click();
  await next.page.getByRole("button", { name: "Review transfer" }).click();
  await confirm(next.page, "Move QMS");
  await expect(next.page.locator('.transfers > [data-state="done"]')).toHaveCount(1, { timeout: 30_000 });
  expect(await balanceOf(account)).toBe(parseEther("1.5"));
});

test("sped up in the wallet: the transfer is followed under its new hash", async ({ page }) => {
  const source = newKey();
  const wallet = await installWallet(page, [source]);
  const account = await startPlan(page, source);
  wallet.state.replace = "faster";
  await dialog(page).getByRole("button", { name: "Move QMS" }).click();
  await dialog(page).getByRole("button", { name: "Done" }).click();
  await expect(page.locator('.transfers > [data-state="done"]')).toHaveCount(1, { timeout: 30_000 });
  expect(await balanceOf(account)).toBe(parseEther("1.5"));
  expect(sends(wallet)).toBe(1);
});

test("cancelled in the wallet: nothing is reported as moved", async ({ page }) => {
  const source = newKey();
  const wallet = await installWallet(page, [source]);
  const account = await startPlan(page, source);
  wallet.state.replace = "cancel";
  await dialog(page).getByRole("button", { name: "Move QMS" }).click();
  await dialog(page).getByRole("button", { name: "Done" }).click();
  await expect(page.getByText(/no sign of this transfer|did not happen/)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.transfers > [data-state="done"]')).toHaveCount(0);
  await expect(page.getByText("1 of 1 transfers")).toHaveCount(0);
  expect(await balanceOf(account)).toBe(0n);
  expect(sends(wallet)).toBe(1);
});

test("a reload does not bring back an old choice", async ({ page }) => {
  await installWallet(page, [newKey()]);
  await page.goto("/app/account");
  const delay = page.getByLabel("Recovery delay");
  await expect(page.getByText("Connected", { exact: true }).first()).toBeVisible();
  const usual = await delay.inputValue();
  await delay.selectOption("600");
  await page.reload();
  await expect(page.getByText("Connected", { exact: true }).first()).toBeVisible();
  await expect(delay).toHaveValue(usual);
});

test.describe("on a phone", () => {
  const { userAgent, viewport, deviceScaleFactor, hasTouch } = devices["Pixel 7"];
  test.use({ userAgent, viewport, deviceScaleFactor, hasTouch });
  test.beforeEach(({ browserName }) => test.skip(browserName === "firefox", "Playwright's Firefox has no phone emulation"));

  test("without a wallet, the page can be opened in one", async ({ page }) => {
    await page.goto("/app/scanner");
    await page.getByRole("button", { name: "Connect wallet" }).first().tap();
    await expect(page.getByRole("link", { name: "Open in MetaMask" })).toHaveAttribute("href", "https://link.metamask.io/dapp/127.0.0.1:3458/app/scanner");
    const okx = new URL((await page.getByRole("link", { name: "Open in OKX Wallet" }).getAttribute("href"))!);
    expect(okx.origin + okx.pathname).toBe("https://web3.okx.com/download");
    expect(new URL(okx.searchParams.get("deeplink")!).searchParams.get("dappUrl")).toBe("http://127.0.0.1:3458/app/scanner");
  });

  test("a transfer in the wallet's own browser", async ({ page }) => {
    const source = newKey();
    await installWallet(page, [source]);
    const account = await startPlan(page, source);
    await confirm(page, "Move QMS");
    await expect(page.locator('.transfers > [data-state="done"]')).toHaveCount(1, { timeout: 30_000 });
    expect(await balanceOf(account)).toBe(parseEther("1.5"));
  });
});
