import { describe, expect, it } from "vitest";
import { sourcesWhere } from "../support/shared-sources.js";

/**
 * Director ruling D-468 item 5: all structural tests share one read of the source tree, made once for the run by
 * test/support/structural-setup.ts through test/support/source-tree.ts, so each check's cost per file is a lookup. This
 * test closes the class (D-472): no test source other than source-tree.ts walks the repository's `packages` tree itself.
 * A test that needs the sources reads them through test/support/shared-sources.ts.
 *
 * A walk of the tree, as every structural test wrote one before this ruling: a file that lists folders (`readdirSync`)
 * and either names the tree's root (`join(<root>, "packages")`, a URL ending in `packages/`, a URL of the folder above
 * the packages from inside one, `../../`), names a `src` or `packages` folder by a relative path (`../src/`; review round
 * 3), or lists a folder whose name it gives as `packages` or `src` in the call.
 */

const READER = "test/support/source-tree.ts";
/** This file, which holds the planted forms below as text. */
const SELF = "test/evidence/one-read-of-tree.test.ts";

/** Why `text` walks the package tree, or `undefined` when it does not. */
export function walksTree(text: string): string | undefined {
  if (!/\breaddirSync\b/.test(text)) return undefined;
  const reasons: [RegExp, string][] = [
    [/readdirSync\([^;\n]*(?:\bpackages\b|["'`/]src\b)/, "lists a packages or src folder"],
    [/join\(\s*\w+\s*,\s*["']packages["']\s*\)/, "names the packages root"],
    [/new URL\(\s*["'`](?:\.\.\/)+packages\/["'`]/, "names the packages root"],
    [/new URL\(\s*["'`]\.\.\/\.\.\/["'`]\s*,\s*import\.meta\.url\)/, "names the packages root from inside a package"],
    // Review round 3 of PR #101: a package's own source folder, named by a relative path (`new URL("../src/", …)`).
    [/["'`](?:\.\.\/)+(?:[\w-]+\/)*(?:src|packages)\/?["'`]/, "names a src or packages folder"],
  ];
  return reasons.find(([pattern]) => pattern.test(text))?.[1];
}

describe("D-468 item 5: one read of the source tree for the run", () => {
  // proves D-468 item 5: no test walks the package tree on its own
  it("finds no test source but the one reader that walks the package tree", () => {
    const found = sourcesWhere((path) => (path.startsWith("test/") || /^packages\/[^/]+\/test\//.test(path)) && path !== READER && path !== SELF).flatMap(([path, text]) => {
      const why = walksTree(text);
      return why === undefined ? [] : [`${path}: ${why}`];
    });
    expect(found).toEqual([]);
  });

  // proves the check is not vacuous: every form the structural tests walked the tree in before D-468 item 5 is caught
  it("catches every form a test walked the tree in", () => {
    for (const planted of [
      // operator-names, surface, journal-report-placement, entry-points
      'const ROOT = fileURLToPath(new URL("../..", import.meta.url));\nfor (const path of sources(join(ROOT, "packages"))) {}\nreaddirSync(dir);',
      'for (const pkg of readdirSync(join(ROOT, "packages"))) {}',
      // groq
      'const src = join(repoRoot, "packages", pkg, "src");\nfor (const pkg of readdirSync(join(repoRoot, "packages"))) {}',
      // own-loop-records, one-scan-hand-out, override-refusals
      'const packages = new URL("../../packages/", import.meta.url).pathname;\nfor (const entry of readdirSync(folder, { withFileTypes: true })) {}',
      // secrets
      'const packages = new URL("../../", import.meta.url);\nconst sources = readdirSync(packages, { withFileTypes: true });',
      // one-fact-stopped
      'const root = new URL("../../packages/", import.meta.url);\nreaddirSync(root);',
      // runner's capability guard and anchoring's operator-key guard (review round 3)
      'const dir = fileURLToPath(new URL("../src/", import.meta.url));\nfor (const file of readdirSync(dir)) {}',
    ]) expect(walksTree(planted), planted).not.toBeUndefined();
    expect(walksTree(sourcesWhere((path) => path === READER)[0]?.[1] ?? "")).not.toBeUndefined();
    // A test that lists its own scratch folder is not a walk of the tree.
    expect(walksTree("for (const name of readdirSync(work)) removeEntry(base, name);")).toBeUndefined();
    // Nor is reading one named source file, or importing one.
    expect(walksTree('import { x } from "../src/x.js";\nconst source = readFileSync(new URL("../src/x.ts", import.meta.url), "utf8");\nreaddirSync(work);')).toBeUndefined();
  });
});
