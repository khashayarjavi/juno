import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inFolder, sourcesWhere } from "../support/shared-sources.js";
import { ROOT } from "../support/source-tree.js";

/**
 * CLAUDE.md §2 rule 8 as amended (D-565): no shell, ever; a program runs as `execFile(program, argv[])`. The one exception
 * D-565 ratified, `process.execve` where a command hands the terminal to another program, had one use, the sign-in of
 * Claude Code as another account. That sign-in now runs in the box (D-712) and the exception has no use left (D-737), so
 * this test allows none: a new one needs its own decision, and a change here.
 */

/** Every non-test source of the product: the packages' (from the run's one read, D-468 item 5) and `scripts/`, `tools/`. */
function productSources(): [string, string][] {
  const packages = sourcesWhere((path) => path.startsWith("packages/") && !inFolder(path, ["node_modules", "dist", "test"]));
  const more: [string, string][] = [];
  const walk = (folder: string): void => {
    for (const entry of readdirSync(join(ROOT, folder), { withFileTypes: true })) {
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(path);
      } else if (/\.(ts|mts|cts|js|mjs|cjs)$/.test(entry.name)) more.push([path, readFileSync(join(ROOT, path), "utf8")]);
    }
  };
  walk("scripts");
  walk("tools");
  return [...packages, ...more];
}

describe("CLAUDE.md rule 8 (D-565, D-737): process.execve is used nowhere", () => {
  // proves D-737: `execve` appears in no line of the product's code, as a call, a property read or a destructured name
  it("appears in no source", () => {
    const found = productSources().flatMap(([path, text]) => (text.split("\n").some((line) => !/^\s*(\/\/|\*|\/\*\*)/.test(line) && /\bexecve\b/.test(line)) ? [path] : []));
    expect(found).toEqual([]);
  });
});
