import { defineConfig } from "vitest/config";

// Unit tests: fast, no Docker. `npm run test:watch` gives watch mode.
export default defineConfig({
  test: {
    // D-465 item 3: every test awaits or cancels every run it starts; no test ends with a run still writing.
    setupFiles: ["test/support/runs-settled.ts"],
    include: ["packages/*/test/**/*.test.ts", "test/lint/**/*.test.ts", "test/evidence/**/*.test.ts"],
  },
});
