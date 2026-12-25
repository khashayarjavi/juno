import { defineConfig } from "vitest/config";
import { installation } from "./test/support/which-installation.js";

// Container tests: need Docker and the images built by `make containers`.
// Run only by the container stage of `make verify`. The §18 acceptance tests
// (test/acceptance) run here too, against the real containers.
export default defineConfig({
  test: {
    env: installation,
    // D-465 item 3: every test awaits or cancels every run it starts; no test ends with a run still writing.
    setupFiles: ["test/support/runs-settled.ts"],
    include: ["test/containers/**/*.test.ts", "test/acceptance/**/*.test.ts"],
    testTimeout: 180_000,
    hookTimeout: 300_000,
    fileParallelism: false,
  },
});
