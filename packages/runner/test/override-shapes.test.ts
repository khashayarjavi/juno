import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ATTENDANCES } from "../../contracts/src/index.js";
import { RECORD_MODES } from "../../enforcement/src/index.js";
import { AdmissionRequest, STRATEGIES, VERIFICATION_METHODS, admit } from "../src/admission.js";
import { CALL_POINTS } from "../src/runner.js";
import { GENERATOR_DOMAINS, INBOX_FILES, allShapes, shapeFields } from "./override-generator.js";
import { type Harness, NO_PATTERNS, PROFILE, PROJECT_SOURCE, harness, request, writeWork } from "./helpers.js";

/**
 * Operator ruling D-348 (from D-346): the Override differential test's generator ranges over every task shape admission
 * accepts. What admission accepts is read here from admission's own schema and lists, never from the generator, so a
 * shape admission comes to accept that the generator cannot produce fails this test until the generator covers it.
 */

let h: Harness;
beforeEach(async () => {
  h = await harness();
  writeWork(INBOX_FILES);
});
afterEach(() => {
  h.cleanup();
});

/** The options of a zod enum, through any default or nullable wrapping. */
function options(schema: unknown): readonly unknown[] {
  let at = schema as { options?: readonly unknown[]; unwrap?: () => unknown; def?: { innerType?: unknown } };
  for (let depth = 0; depth < 4 && at.options === undefined; depth += 1) {
    const inner = at.unwrap?.() ?? at.def?.innerType;
    if (inner === undefined) break;
    at = inner as typeof at;
  }
  if (at.options === undefined) throw new Error("not an enum");
  return at.options;
}

/** Each dimension of a task's shape, as admission itself defines it. */
function admissionDomains(): Record<keyof typeof GENERATOR_DOMAINS & string, readonly unknown[]> {
  const shape = AdmissionRequest.shape;
  const criterion = (shape.criterion as unknown as { unwrap: () => { shape: { author: unknown } } }).unwrap();
  return {
    criterion: [null, ...options(criterion.shape.author)],
    verification: [null, ...VERIFICATION_METHODS],
    closure_mode: options(shape.closure_mode),
    attendance: [...ATTENDANCES],
    strategy: [...STRATEGIES],
    mode: [...RECORD_MODES],
    call_point: [...CALL_POINTS],
  };
}

describe("D-348: the generator covers every task shape admission accepts", () => {
  // proves D-348: each dimension's every value admission accepts is one the generator draws
  it("draws every value of every dimension admission defines", () => {
    const admitted = admissionDomains();
    for (const [dimension, values] of Object.entries(admitted)) {
      const drawn = GENERATOR_DOMAINS[dimension as keyof typeof GENERATOR_DOMAINS] as readonly unknown[];
      expect([...values].filter((value) => !drawn.includes(value)), `${dimension}: values admission accepts that the generator never draws`).toEqual([]);
    }
  });

  // proves D-348: every combination admission accepts (judged by admission itself, over admission's own domains) is a
  // shape the generator produces; and the generator produces each one as a real, admitted task
  it("produces every combination admission accepts", async () => {
    const d = admissionDomains();
    const produced = new Set(allShapes().map((shape) => JSON.stringify(shape)));
    const env = { registry: h.registry, grants: h.grants, providers: [PROFILE], sources: [PROJECT_SOURCE], now: h.now.value, scan: NO_PATTERNS };
    let accepted = 0;
    for (const criterion of d.criterion)
      for (const verification of d.verification)
        for (const closure_mode of d.closure_mode)
          for (const attendance of d.attendance)
            for (const strategy of d.strategy) {
              const shape = { criterion, verification, closure_mode, attendance, strategy };
              const result = await admit(request({ id: `task-${String(accepted)}-${String(Math.random()).slice(2, 8)}`, ...shapeFields(shape as never) }), env);
              if (!result.admitted) continue;
              accepted += 1;
              expect(produced.has(JSON.stringify(shape)), `admission accepts ${JSON.stringify(shape)}, which the generator does not produce`).toBe(true);
            }
    expect(accepted).toBeGreaterThan(4);
  });

  // proves D-347, D-348: every point the runner makes a call through the boundary at is one of CALL_POINTS, so the
  // generator's points (checked above) are every point there is
  it("knows every point a call is made at", () => {
    const runner = readFileSync(new URL("../src/runner.ts", import.meta.url), "utf8");
    const sites = runner.split("\n").filter((line) => line.includes("this.#boundaryPark(run,"));
    expect(sites.length).toBeGreaterThanOrEqual(4);
    const named = sites.flatMap((line) => {
      const literal = /#boundaryPark\(run, verdict, [^,]+, (?:"([a-z_]+)"|`([a-z]+)_\$\{phase\}`)/.exec(line);
      if (literal === null) return [`unrecognised call site: ${line.trim()}`];
      return literal[1] !== undefined ? [literal[1]] : [`${String(literal[2])}_baseline`, `${String(literal[2])}_check`];
    });
    expect(named.filter((point) => !(CALL_POINTS as readonly string[]).includes(point))).toEqual([]);
    expect([...new Set(named)].sort()).toEqual([...CALL_POINTS].sort());
  });
});
