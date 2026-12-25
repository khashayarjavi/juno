import process from "node:process";
import { configDefaults, defineConfig } from "vitest/config";
import { installation } from "./test/support/which-installation.js";
import { notRunOn } from "./test/support/unix-only.js";

// Unit tests: fast, no Docker. `npm run test:watch` gives watch mode.
export default defineConfig({
  test: {
    env: installation,
    // D-465 item 3: every test awaits or cancels every run it starts; no test ends with a run still writing.
    setupFiles: ["test/support/runs-settled.ts"],
    // D-468 item 5: the structural tests' one parse of the test tree, once for the run.
    globalSetup: ["test/support/structural-setup.ts"],
    // The hang guard of a test that names none (D-471, D-687): on Windows starting a program and flushing a file take far
    // longer (measured: up to 8.4 s for a test that starts plugins); elsewhere it is vitest's own 5 s.
    ...(process.platform === "win32" ? { testTimeout: 30_000, hookTimeout: 60_000 } : {}),
    include: ["packages/*/test/**/*.test.ts", "test/lint/**/*.test.ts", "test/evidence/**/*.test.ts"],
    exclude: [...configDefaults.exclude, ...notRunOn(process.platform)],
  },
});
