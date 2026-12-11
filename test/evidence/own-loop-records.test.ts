import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Director ruling D-462, its structural half (D-413): "which records are JUNO's own loop's" is answered by one function,
 * `SessionLayer.ownLoopRecords`, by one rule, `admittedMode`. No runner code reads the layer's admitted records directly,
 * so a record a hook or gateway session opened can never be counted as an own-loop task again by a reader added later.
 * The source itself is read, as D-342's and D-364's tests do, so a second reader fails the build.
 */

const packages = new URL("../../packages/", import.meta.url).pathname;

/** Every TypeScript source under a folder, recursively, as `path → text`. */
function sourcesUnder(folder: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) for (const [file, text] of sourcesUnder(path)) out.set(file, text);
    else if (entry.name.endsWith(".ts")) out.set(path, readFileSync(path, "utf8"));
  }
  return out;
}

/** Every package's own source (its `src` folder), as `package/src/... → text`. */
function allSources(): Map<string, string> {
  const out = new Map<string, string>();
  for (const pkg of readdirSync(packages, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    let found: Map<string, string>;
    try {
      found = sourcesUnder(join(packages, pkg.name, "src"));
    } catch {
      continue;
    }
    for (const [path, text] of found) out.set(path.slice(packages.length), text);
  }
  return out;
}

/** A read of the layer's admitted records, by any spelling: a call, a property read, or the name in a string. */
const READS_ADMITTED = /admittedRecords/;
/** A second rule for "a recorded hook or gateway mode, else the own loop" (a ternary falling back to `own_loop`). */
const SECOND_RULE = /["']gateway["']\s*\?[^:;]*:\s*["']own_loop["']/;

/** The body of a member or function whose declaration starts with `head`, to its closing brace at that indentation. */
function body(text: string, head: string): string {
  const start = text.indexOf(head);
  expect(start, head).toBeGreaterThan(-1);
  const indent = text.slice(text.lastIndexOf("\n", start) + 1, start);
  const end = text.indexOf(`\n${indent}}\n`, start);
  expect(end, head).toBeGreaterThan(start);
  return text.slice(start, end);
}

describe("D-462: one function answers which records are the own loop's (D-413)", () => {
  const sources = allSources();

  // proves the patterns below catch what they are meant to (planted reads and rules), so the tests cannot pass vacuously
  it("recognises a direct read of the admitted records and a second mode rule", () => {
    for (const planted of ["this.#layer.admittedRecords()", "layer['admittedRecords']()", "const { admittedRecords } = layer;"]) expect(READS_ADMITTED.test(planted), planted).toBe(true);
    expect(READS_ADMITTED.test("this.#layer.ownLoopRecords()")).toBe(false);
    for (const planted of ['declared === "hook" || declared === "gateway" ? declared : "own_loop"', "mode === 'gateway' ? 'gateway' : 'own_loop'"]) expect(SECOND_RULE.test(planted), planted).toBe(true);
    expect(SECOND_RULE.test('replay.admission.kind === "admitted" ? "own_loop" : null')).toBe(false);
  });

  // proves D-462 item 2: no runner code reads the layer's admitted records directly; the runner's three own-loop readers
  // (the concurrency count, the estate's parked tasks, its commitments) read the own loop's records
  it("lets no runner code read the admitted records directly", () => {
    const runner = [...sources].filter(([file]) => file.startsWith("runner/src/"));
    expect(runner.length).toBeGreaterThan(5);
    expect(runner.filter(([, text]) => READS_ADMITTED.test(text)).map(([file]) => file)).toEqual([]);
    const text = sources.get("runner/src/runner.ts") ?? "";
    for (const head of ["#liveTasks(): number {", "#estateParked(): {", "#estateCommitted(spent: EstateSpend"]) expect(body(text, head), head).toContain("this.#layer.ownLoopRecords()");
  });

  // proves D-462 items 2 and 3, D-413: the admitted records are read only by the layer's own-loop answer and by the
  // estate's ledger, which counts every admitted record (§9); every other package reads neither them nor a second rule
  it("reads the admitted records only in the own-loop answer and the estate's ledger, by one mode rule", () => {
    const readers = [...sources].filter(([, text]) => READS_ADMITTED.test(text)).map(([file]) => file).sort();
    expect(readers).toEqual(["enforcement/src/estate.ts", "enforcement/src/session-layer.ts"]);
    const layer = sources.get("enforcement/src/session-layer.ts") ?? "";
    // In the layer: its definition, and the own-loop answer's one read of it.
    expect(layer.match(/admittedRecords\(\)/g)?.length).toBe(2);
    const answer = body(layer, "ownLoopRecords(): string[] {");
    expect(answer).toContain("this.admittedRecords()");
    expect(answer).toContain("admittedMode(");
    expect(body(sources.get("enforcement/src/estate.ts") ?? "", "export function estateSpent(")).toContain("layer.admittedRecords()");
    // The mode a record's admission records is decided by `admittedMode` alone; the plan of a record asks it too.
    expect([...sources].filter(([, text]) => SECOND_RULE.test(text)).map(([file]) => file)).toEqual(["enforcement/src/session-layer.ts"]);
    expect(layer.match(new RegExp(SECOND_RULE.source, "g"))?.length).toBe(1);
    expect(body(layer, "export function admittedMode(")).toMatch(SECOND_RULE);
    expect(body(sources.get("enforcement/src/plan.ts") ?? "", "export function resumeFactsOf(")).toContain("admittedMode(admission)");
  });
});
