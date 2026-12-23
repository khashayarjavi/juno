import process from "node:process";
import { configDefaults, defineConfig } from "vitest/config";
import { UNIX_ONLY } from "./test/support/unix-only.js";

// Unit tests: fast, no Docker. `npm run test:watch` gives watch mode.
export default defineConfig({
  test: {
    // D-465 item 3: every test awaits or cancels every run it starts; no test ends with a run still writing.
    setupFiles: ["test/support/runs-settled.ts"],
    // D-468 item 5: the structural tests' one parse of the test tree, once for the run.
    globalSetup: ["test/support/structural-setup.ts"],
    include: ["packages/*/test/**/*.test.ts", "test/lint/**/*.test.ts", "test/evidence/**/*.test.ts"],
    exclude: [...configDefaults.exclude, ...(process.platform === "win32" ? UNIX_ONLY.map(({ file }) => file) : [])],
  },
});
