import { defineConfig } from "vitest/config";
import { installation } from "./test/support/which-installation.js";

// `make smoke` only (DECISIONS.md D-002, D-072): the evidence run against the
// real provider. Never part of `make verify` or CI.
export default defineConfig({
  test: {
    env: installation,
    // D-465 item 3: every test awaits or cancels every run it starts; no test ends with a run still writing.
    setupFiles: ["test/support/runs-settled.ts"],
    include: ["test/smoke/**/*.smoke.ts"],
    testTimeout: 6 * 60 * 60 * 1000,
    hookTimeout: 300_000,
    fileParallelism: false,
  },
});
