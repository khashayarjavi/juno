import { fileURLToPath } from "node:url";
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

export const ROOT = fileURLToPath(new URL("../../", import.meta.url));

let tree: Map<string, string> | undefined;
let repository: Map<string, string> | undefined;

/**
 * Every source file under `packages/` and `test/` (`.ts`, `.mts`, `.cts`, `.js`, `.mjs`, `.cjs`; never `node_modules`),
 * repository-relative path to text, in the order a depth-first `readdirSync` walk finds them. Read once for the run by
 * `test/support/structural-setup.ts`; a structural test reads it through `test/support/shared-sources.ts`.
 */
export function repositorySources(): ReadonlyMap<string, string> {
  if (repository !== undefined) return repository;
  const out = new Map<string, string>();
  const walk = (folder: string): void => {
    for (const entry of readdirSync(join(ROOT, folder), { withFileTypes: true })) {
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(path);
      } else if (/\.(ts|mts|cts|js|mjs|cjs)$/.test(entry.name)) out.set(path, readFileSync(join(ROOT, path), "utf8"));
    }
  };
  walk("packages");
  walk("test");
  repository = out;
  return out;
}

/** Every test source (everything under `test/` and every package's `test/` folder), path to text, from the one read. */
export function testSources(): ReadonlyMap<string, string> {
  tree ??= new Map([...repositorySources()].filter(([path]) => path.startsWith("test/") || /^packages\/[^/]+\/test\//.test(path)));
  return tree;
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
