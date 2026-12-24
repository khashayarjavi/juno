import { defineConfig } from "vitest/config";
import { installation } from "./test/support/which-installation.js";

// The tests on the operator's real AI programs with scripted models (Phase 2 Increment 2.9 item 2; D-658): run only by
// scripts/rootless/real-programs.sh, which builds the accounts, the launchers and the guest hook they need.
export default defineConfig({
  test: {
    env: installation,
    // D-465 item 3: every test awaits or cancels every run it starts; no test ends with a run still writing.
    setupFiles: ["test/support/runs-settled.ts"],
    // Each optional engine's own tests live in its package, and go with it when it is removed (R1).
    include: ["packages/*/test/real/**/*.real.ts"],
    fileParallelism: false,
  },
});
