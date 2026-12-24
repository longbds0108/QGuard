import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  workers: 2,
  // On GitHub, a failed test is also shown as a note on the run.
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  outputDir: "test-results",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: { actionTimeout: 15_000, baseURL: "http://127.0.0.1:3458", trace: "retain-on-failure", screenshot: "only-on-failure" },
  // One after another: they share one local chain, and a recovery moves its clock.
  projects: [
    { name: "chromium" },
    { name: "firefox", use: { browserName: "firefox" }, dependencies: ["chromium"] },
    { name: "webkit", use: { browserName: "webkit" }, dependencies: ["firefox"] },
  ],
  webServer: {
    command: "npx tsx e2e/serve.mts", url: "http://127.0.0.1:3458/app",
    timeout: 150_000, reuseExistingServer: Boolean(process.env.E2E_REUSE), gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
  },
});
