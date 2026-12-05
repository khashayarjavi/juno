import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Operator ruling D-342 (from D-340), its structural half: every refusal in an Override's apply path goes through the
 * shared decision function (`acceptOverride`, which reads only the section the one decision built). The source itself
 * is read, as D-266's test does for journal entry kinds, so a refusal added anywhere else fails the build.
 */

const packages = new URL("../../packages/", import.meta.url);

/** Every source file of every package, with its lines. */
function sources(): { readonly file: string; readonly lines: readonly string[] }[] {
  const out: { file: string; lines: string[] }[] = [];
  for (const pkg of readdirSync(packages, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    const src = join(packages.pathname, pkg.name, "src");
    let names: string[];
    try {
      names = readdirSync(src).filter((name) => name.endsWith(".ts"));
    } catch {
      continue;
    }
    for (const name of names) out.push({ file: `${pkg.name}/src/${name}`, lines: readFileSync(join(src, name), "utf8").split("\n") });
  }
  return out;
}

/** Lines that refuse an Override: they journal an `override_refused` note or say "the Override is refused" (a schema that only reads such a note, `z.literal(...)`, refuses nothing). */
const REFUSAL = /override_refused|the Override is refused/;

/** The journal's table of what each entry kind is; it names the note, refusing nothing. */
const PLACEMENT_TABLE = "enforcement/src/replay.ts";

describe("D-342: every refusal of an Override goes through the shared decision", () => {
  // proves D-334, D-341, D-342: each line in any package's source that refuses an Override states the shared
  // decision's own reason (`decision.why`), and nothing else; a refusal written with any other reason fails here
  it("refuses an Override only with the shared decision's reason", () => {
    const refusals = sources().flatMap(({ file, lines }) => (file === PLACEMENT_TABLE ? [] : lines.map((line, index) => ({ file, line: index + 1, text: line.trim() })).filter(({ text }) => REFUSAL.test(text) && !text.startsWith("//") && !text.startsWith("*") && !text.includes("z.literal("))));
    expect(refusals.length).toBeGreaterThanOrEqual(4);
    const elsewhere = refusals.filter(({ text }) => !/decision\.why/.test(text));
    expect(elsewhere, "a refusal whose reason is not the shared decision's").toEqual([]);
  });

  // proves D-342: every file that refuses an Override decides it with `acceptOverride` (the shared decision), and binds
  // its result to `decision`, the name every refusal reads
  it("decides with acceptOverride wherever an Override is refused", () => {
    for (const { file, lines } of sources()) {
      if (file === PLACEMENT_TABLE || file === "enforcement/src/override.ts") continue;
      const text = lines.join("\n");
      if (!REFUSAL.test(text)) continue;
      expect(text, file).toMatch(/const decision = acceptOverride\(/);
    }
  });

  // proves D-341, D-342: the runner's apply path has one refusal, the shared decision's, before anything is applied:
  // no other refusal, throw or early return stands between reading the request and that decision
  it("has, in the runner's apply path, no refusal but the shared decision's", () => {
    const runner = readFileSync(new URL("runner/src/runner.ts", packages), "utf8");
    const start = runner.indexOf("  async override(surfaces: Surfaces");
    const end = runner.indexOf("\n  async #resume(", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = runner.slice(start, end);
    const decided = body.indexOf("if (!decision.accepted) return refuse(decision);");
    expect(decided, "the one refusal").toBeGreaterThan(-1);
    const helperEnd = body.indexOf("    };\n");
    // Between the refusal helper and the decision: no throw, no return, no other refuse.
    const between = body.slice(helperEnd, decided);
    expect(between).not.toMatch(/\bthrow\b|\breturn\b|refuse\(/);
    // After it: no further refusal of any kind.
    const decision = "if (!decision.accepted) return refuse(decision);";
    expect(body.slice(decided + decision.length)).not.toMatch(/refuse\(|override_refused|the Override is refused/);
    // The holder the decision reads is built by the one shared function from the runner's facts.
    expect(runner).toMatch(/const holder = runnerHolder\(\{/);
  });

  // proves D-344, D-356: the checks a resumed task meets before its next call (grants, routing, budget, the verifier's
  // baseline) are each made in one
  // helper, which resuming, the run loop and the runner's screen all use, so the screen cannot judge them differently
  it("checks grants, routing and budget before the next call in one place each", () => {
    const runner = readFileSync(new URL("runner/src/runner.ts", packages), "utf8");
    const helpers: readonly [string, RegExp][] = [
      ["#refusedGrants", /this\.#grants\.validity\(/g],
      ["#routable", /\broutable\(run\.task\.model_policy/g],
      ["#exhausted", /run\.session\.exhausted\(\)/g],
      // D-356: whether resuming runs the verifier's baseline before any model turn.
      ["#baselinePending", /this\.#baselinePins\(run\) === null/g],
    ];
    for (const [helper, check] of helpers) {
      expect(runner.match(check) ?? [], `${helper}'s check is made once, in ${helper}`).toHaveLength(1);
      const at = runner.search(check);
      const owner = runner.lastIndexOf(`  ${helper}(`, at);
      expect(owner, `${helper} holds its check`).toBeGreaterThan(-1);
      expect(runner.slice(owner, at)).not.toMatch(/\n {2}[#a-zA-Z]+\(/);
    }
    // The screen's facts read the same helpers, through the one composition of them.
    expect(runner).toMatch(/blocked_before_next_call: run === undefined \|\| trajectory === null \? null : this\.#blockedBeforeNextCall\(run\)/);
    const blocked = runner.slice(runner.indexOf("  #blockedBeforeNextCall("), runner.indexOf("  async #continue("));
    for (const [helper] of helpers) expect(blocked, helper).toContain(`this.${helper}(`);
  });

  // proves D-351: a risk statement is only ever made of claims (each with a checker in the differential test): the one
  // place it is written joins them, and no other source file writes one
  it("makes every risk statement of its claims", () => {
    const override = readFileSync(new URL("enforcement/src/override.ts", packages), "utf8");
    expect(override.match(/risk_statement = /g) ?? []).toHaveLength(1);
    expect(override).toMatch(/const risk_statement = statementOf\(claims\);/);
    for (const { file, lines } of sources()) {
      if (file === "enforcement/src/override.ts") continue;
      expect(lines.filter((line) => /risk_statement\s*[:=]\s*`|risk_statement\s*[:=]\s*"/.test(line)), file).toEqual([]);
    }
  });

  // proves D-359: whether a pending steer is due, and whether applying it parks the task, are each decided in one place,
  // which applying steers and the runner's screen both use
  it("decides a steer's landing and its park in one place each, for the runner and its screen", () => {
    const runner = readFileSync(new URL("runner/src/runner.ts", packages), "utf8");
    const body = (name: string): string => {
      const start = runner.indexOf(`  ${name}(`);
      expect(start, name).toBeGreaterThan(-1);
      return runner.slice(start, runner.indexOf("\n  }\n", start));
    };
    expect(body("#applySteer")).toContain("this.#steerVerdict(");
    expect(body("#pendingSteerPark")).toContain("this.#steerVerdict(");
    expect(body("#applySteers")).toContain("this.#steerDue(");
    expect(body("#pendingSteerPark")).toContain("this.#steerDue(");
    expect(body("#blockedBeforeNextCall")).toContain("this.#pendingSteerPark(");
    // Nothing else decides a steer park: each reason is chosen once, in #steerVerdict.
    for (const reason of ["steer_routing_violation", "steer_conflict"]) {
      expect(runner.match(new RegExp(`reason: "${reason}", why`, "g")) ?? [], reason).toHaveLength(1);
      expect(body("#steerVerdict"), reason).toContain(`reason: "${reason}"`);
    }
  });
});

