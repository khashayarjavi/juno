import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Operator rulings D-412 and D-413 (from D-411): every fact is decided by exactly one function; a second computation of
 * the same fact is a defect even if it agrees today. This test proves it for one fact: whether a task's session is
 * stopped for good, and why. Its rule is `stopOf` (`packages/enforcement/src/session-layer.ts`): the session's own stop,
 * else the first journal-wide stop made after it was named, and every session when the journal's own record does not
 * verify. The sources of every package are read, so a second computation written anywhere fails the build.
 */

const ROOT = new URL("../../packages/", import.meta.url).pathname;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name === "dist" || name === "test" ? [] : sources(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

/** Each source file's code, without its comment lines, by its path from `packages/`. */
const code = new Map(
  sources(ROOT).map((path) => [
    relative(ROOT, path),
    readFileSync(path, "utf8")
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*\*)/.test(line))
      .join("\n"),
  ]),
);

/** Every file (by its path) whose code matches `pattern`, with how often. */
function uses(pattern: RegExp): Record<string, number> {
  const found: Record<string, number> = {};
  for (const [file, text] of code) {
    const count = text.match(new RegExp(pattern.source, "g"))?.length ?? 0;
    if (count > 0) found[file] = count;
  }
  return found;
}

describe("D-412, D-413: whether a task is stopped for good is decided by one function", () => {
  // proves D-412, D-413: the combination of a session's own stop with the journal-wide stops is made in `stopOf` alone;
  // `journalWideStop` (the journal-wide half) is called nowhere else; `stopOf` is called only by the start's replay
  // (`recoveredRecord`) and the layer's `stopFor`, and every reader that judges or shows a task's stop asks `stopFor`:
  // the layer's stop of every session, the own loop, and the console's plan and task list
  it("combines a task's own stop with journal-wide stops in stopOf alone, and every reader asks it", () => {
    const layer = code.get("enforcement/src/session-layer.ts") ?? "";
    const rule = layer.slice(layer.indexOf("export function stopOf("), layer.indexOf("\n}\n", layer.indexOf("export function stopOf(")));
    expect(rule).toContain('return own ?? (wide === null ? "journal_record_unverifiable" : journalWideStop(wide, recordId));');
    expect(uses(/journalWideStop\(/)).toEqual({ "enforcement/src/session-layer.ts": 2 });
    expect(layer.match(/journalWideStop\(/g)?.length).toBe(2);
    expect(layer).toMatch(/export function journalWideStop\(/);
    // (The runner's `#stopOf` only asks `stopFor`, below.)
    expect(uses(/(?<![#\w])stopOf\(/)).toEqual({ "enforcement/src/session-layer.ts": 3 });
    expect(layer).toContain("const replay = { ...own, stop: stopOf(own.stop, wide, id) };");
    expect(layer).toContain("return stopOf(own, this.#ownReading(), id);");
    expect(uses(/\.stopFor\(|this\.stopFor\(/)).toEqual({ "enforcement/src/journal-read.ts": 2, "enforcement/src/session-layer.ts": 1, "runner/src/runner.ts": 1 });
    // The layer's stop of every session decides who is already stopped by the rule, before the stop is journalled.
    expect(layer).toMatch(/const open = \[\.\.\.this\.#known\]\.sort\(\)\.filter\(\(id\) => this\.admitted\(id\) && this\.stopFor\(id, this\.#ownStop\(id\)\) === null\);\n(\s+\/\/.*\n)*\s+if \(this\.#lastNamed > this\.#lastJournalStop\)/);
    // No reader decides a stop from a record's replay alone.
    expect(uses(/replay\.stop !== null|replay\.stop === null|\.stop !== null \?/)).toEqual({});
  });
});
