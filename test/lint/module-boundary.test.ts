import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

// proves spec/architecture.md §5.3 ("a package imports another only through that package's public contract entry
// point") and D-481: the lint rule `juno/module-boundary`, through the repository's real eslint.config.js, as `make lint`
// applies it.

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
let eslint: ESLint;

beforeAll(() => {
  eslint = new ESLint({ cwd: repoRoot });
});

async function boundaryMessages(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  if (!result) throw new Error("ESLint returned no result");
  const fatal = result.messages.filter((message) => message.fatal === true);
  if (fatal.length > 0) throw new Error(`parse error: ${fatal.map((m) => m.message).join("; ")}`);
  return result.messages.filter((message) => message.ruleId === "juno/module-boundary").map((message) => message.message);
}

const SRC = "packages/runner/src/boundary-probe.ts";
const TEST = "packages/runner/test/boundary-probe.ts";

describe("juno/module-boundary (spec/architecture.md §5.3, D-481)", () => {
  // proves §5.3: the done-when probe that `make lint` also runs; a deep import into another package fails lint
  it("fails the probe: product code reaching into another package's module", async () => {
    const probe = await readFile(new URL("fixtures/boundary-probe.ts.txt", import.meta.url), "utf8");
    const messages = await boundaryMessages(probe, SRC);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("../../mediated/src/index.js");
  });

  // proves §5.3: every form that can name another package's module is judged
  it.each([
    ["import", 'import { Runner } from "../../mediated/src/session.js";\nexport { Runner };\n'],
    ["type import", 'import type { PathMap } from "../../mediated/src/session.js";\nexport type { PathMap };\n'],
    ["re-export", 'export { MediatedSessions } from "../../mediated/src/session.js";\n'],
    ["export all", 'export * from "../../journal/src/lock.js";\n'],
    ["dynamic import", 'export const load = () => import("../../journal/src/layout.js");\n'],
    ["type-position import()", 'export type Lock = import("../../journal/src/lock.js").RunnerLock;\n'],
    ["another package's test support, from product code", 'export * from "../../enforcement/test/index.js";\n'],
    ["another package's test module, from a test", 'export { signed } from "../../enforcement/test/test-keys.js";\n'],
  ])("rejects %s", async (label, code) => {
    const path = label.endsWith("from a test") ? TEST : SRC;
    expect(await boundaryMessages(code, path)).toHaveLength(1);
  });

  // proves §5.3: the public entry points are the allowed way in, and a package's own modules are its own
  it.each([
    ["another package's entry point", SRC, 'export { MediatedSessions } from "../../mediated/src/index.js";\n'],
    ["another package's test entry point, from a test", TEST, 'export { signed } from "../../enforcement/test/index.js";\n'],
    ["the package's own module", SRC, 'export { Runner } from "./runner.js";\n'],
    ["the package's own module, from its test", TEST, 'export { Runner } from "../src/runner.js";\n'],
    ["the repository's shared test support (not a package)", TEST, 'export * from "../../../test/support/events.js";\n'],
    ["a file outside packages/", "test/evidence/boundary-probe.ts", 'export { Runner } from "../../packages/runner/src/runner.js";\n'],
  ])("allows %s", async (_label, path, code) => {
    expect(await boundaryMessages(code, path)).toEqual([]);
  });
});
