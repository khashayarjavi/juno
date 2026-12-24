import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * The app's tests in a real browser, against the real service with a scripted engine (Phase 3B Increment 3B.1): CI job
 * `verify-app`, on Linux, Windows and macOS. They are apart from the unit tests, for they need a browser.
 */
export default defineConfig({
  test: {
    root: fileURLToPath(new URL("../../../", import.meta.url)),
    include: ["packages/app/browser/**/*.test.ts"],
    // A hang guard, sized from the slowest machine measured (D-471): see docs/decisions-3b.md D-1008.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // What a page comes to show is asked for until it is there, as long as Playwright's own `waitFor` waits (30 s), and
    // never once and at once: a slow machine draws later (D-465). It ends a hang and proves no speed.
    expect: { poll: { timeout: 30_000 } },
  },
});
