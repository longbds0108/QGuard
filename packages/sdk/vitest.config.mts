import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The tests use the built package, the way an integrator would.
  resolve: { alias: { "qguard-sdk": fileURLToPath(new URL("dist/index.js", import.meta.url)) } },
  test: { include: ["test/**/*.test.ts"], testTimeout: 60_000, hookTimeout: 60_000, fileParallelism: false },
});
