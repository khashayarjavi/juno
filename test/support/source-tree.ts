import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/**
 * Director ruling D-468 item 5: every structural test reads and parses source through this one module. A file is read
 * once and parsed once per process (the cache below), so no structural check pays twice for the same file; the tree of
 * test sources is parsed once for the whole run, before any test, by `test/support/structural-setup.ts`, and each check
 * of that tree reads its result, so its own cost per file is bounded whatever the size of the tree.
 */

export const ROOT = new URL("../../", import.meta.url).pathname;

let tree: Map<string, string> | undefined;

/** Every test source (everything under `test/` and every package's `test/` folder), path to text, read once. */
export function testSources(): ReadonlyMap<string, string> {
  if (tree !== undefined) return tree;
  const out = new Map<string, string>();
  const walk = (folder: string): void => {
    let entries;
    try {
      entries = readdirSync(join(ROOT, folder), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|mts|cts|js|mjs|cjs)$/.test(entry.name)) out.set(path, readFileSync(join(ROOT, path), "utf8"));
    }
  };
  walk("test");
  for (const pkg of readdirSync(join(ROOT, "packages"), { withFileTypes: true }).filter((entry) => entry.isDirectory())) walk(`packages/${pkg.name}/test`);
  tree = out;
  return out;
}

const texts = new Map<string, string>();
const parsed = new Map<string, ts.SourceFile>();

/** The text of a file of the repository, read once. */
export function readSource(path: string): string {
  let text = texts.get(path);
  if (text === undefined) {
    text = readFileSync(join(ROOT, path), "utf8");
    texts.set(path, text);
  }
  return text;
}

/** `text` (by default the file's own) parsed as `path`, once for each distinct text. */
export function parseSource(path: string, text: string = readSource(path), kind?: ts.ScriptKind): ts.SourceFile {
  const key = `${path}\0${String(kind ?? "")}\0${createHash("sha256").update(text).digest("hex")}`;
  let source = parsed.get(key);
  if (source === undefined) {
    source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
    parsed.set(key, source);
  }
  return source;
}
