import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  workers: 4,
  outputDir: "test-results",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: { actionTimeout: 15_000, baseURL: "http://127.0.0.1:3458", trace: "retain-on-failure", screenshot: "only-on-failure" },
  webServer: {
    command: "npx tsx e2e/serve.mts", url: "http://127.0.0.1:3458/app",
    timeout: 150_000, reuseExistingServer: false, gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
  },
});
