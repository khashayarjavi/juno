import { defineConfig } from "vitest/config";
import { installation } from "./test/support/which-installation.js";

// The operator's proofs on his own machine, with his own login (Phase 0 Increment 0.4, D-497;
// docs/evidence/phase-0-claude-sdk.md). Never part of `make verify` or CI: CI uses the scripted fake models (D-002).
export default defineConfig({
  test: {
    env: installation,
    // D-465 item 3: every test awaits or cancels every run it starts; no test ends with a run still writing.
    setupFiles: ["test/support/runs-settled.ts"],
    // Each proof lives in its own package's `test/proof`, so removing the package removes its proofs (D-509).
    include: ["packages/*/test/proof/**/*.proof.ts"],
    // One real conversation with Claude per step; measured on no machine yet, so the bound is generous and stated.
    testTimeout: 15 * 60 * 1000,
    fileParallelism: false,
  },
});
