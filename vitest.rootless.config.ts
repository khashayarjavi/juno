import { defineConfig } from "vitest/config";
import { installation } from "./test/support/which-installation.js";

// Rootless tests (DECISIONS.md D-130, D-131): run only by `make verify-rootless`, as the runner's
// unprivileged user against its rootless Docker daemon (scripts/rootless/run-verify.sh).
export default defineConfig({
  test: {
    env: installation,
    // D-465 item 3: every test awaits or cancels every run it starts; no test ends with a run still writing.
    setupFiles: ["test/support/runs-settled.ts"],
    // Each optional engine's own isolation proofs live in its package (D-511, R1): they go with it when it is removed.
    include: ["test/rootless/**/*.test.ts", "packages/*/test/**/*.rootless.ts"],
    testTimeout: 60_000,
    fileParallelism: false,
  },
});
