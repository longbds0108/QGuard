import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "qguard-sdk": fileURLToPath(new URL("../../packages/sdk/src/index.ts", import.meta.url)), "@": fileURLToPath(new URL(".", import.meta.url)) } },
  // Each file deploys to its own chain, and two forge deployments cannot run at once.
  test: { include: ["test/**/*.test.ts"], testTimeout: 30_000, hookTimeout: 60_000, fileParallelism: false },
});
