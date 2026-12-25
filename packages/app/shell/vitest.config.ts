import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * The app's own window on the web view of the system it runs on (Phase 3B Increment 3B.6): CI job `verify-app`, on Linux,
 * Windows and macOS. `JUNO_WINDOW` names the program, which the job compiles first (`packages/app/shell`).
 */
export default defineConfig({
  test: {
    root: fileURLToPath(new URL("../../../", import.meta.url)),
    include: ["packages/app/shell/test/**/*.test.ts"],
    // A hang guard: the slowest first start of a web view measured is 8.4 s (docs/evidence/phase-3b-0-shell.md), seven
    // times that is 59 s (D-471, D-1015).
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
