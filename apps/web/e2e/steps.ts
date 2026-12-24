import { expect, type Page } from "@playwright/test";
import { createWalletClient, encodeAbiParameters, http, parseEther, type Address } from "viem";
import { factoryAbi, factoryAbiV2, recoveryOperations, type RecoveryAccountSetup } from "qguard-sdk";
import { chainInfo, newKey, testClient } from "./wallet";

export const connect = async (page: Page) => {
  await page.getByRole("button", { name: "Connect wallet" }).first().click();
  await page.getByRole("button", { name: "Test Wallet" }).click();
  await expect(page.getByRole("banner").getByRole("button", { name: /^0x/ })).toBeVisible();
};
/** The main endpoint and its backup. */
export const everyRpc = /^http:\/\/(127\.0\.0\.1|localhost):8571\//;
export const go = async (page: Page, name: string) => {
  const menu = page.getByRole("button", { name: "Open menu" });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("navigation", { name: "App" }).getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
};
/** Next keeps the pages you left in the document, hidden. */
export const card = (page: Page) => page.locator(".identity").filter({ visible: true });
export const dialog = (page: Page) => page.locator("dialog.modal");
/** Confirms the open action, signing first when it asks for that, and waits for finality. */
export const confirm = async (page: Page, button: string, signatures = 0) => {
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

/** A smart account made outside the page, with its own key and guardians. */
export async function accountFor(key: Address, guardians = [newKey(), newKey(), newKey()].map((g) => g.address)) {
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
/** A version 2 account made outside the page. */
export async function accountV2For(setup: RecoveryAccountSetup) {
  const { rpc, recoveryDeployment: d } = chainInfo();
  const node = testClient();
  const payer = newKey();
  await node.setBalance({ address: payer.address, value: parseEther("1") });
  const salt = `0x${"00".repeat(32)}` as const;
  const account = await recoveryOperations.predictAddress(node as never, d, setup, salt);
  const hash = await createWalletClient({ account: payer, transport: http(rpc) }).writeContract({
    address: d.contracts.factory.address, abi: factoryAbiV2, functionName: "createAccount", args: [recoveryOperations.accountConfig(d, setup), salt], chain: null,
  });
  await node.waitForTransactionReceipt({ hash });
  return account;
}
export const openAccount = async (page: Page, account: Address) => {
  await go(page, "Smart Account");
  await page.getByLabel("Account address").fill(account);
  await page.getByRole("button", { name: "Open account" }).click();
  await expect(page.getByText("Account details")).toBeVisible();
};
