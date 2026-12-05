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

  // proves D-203, D-372: a stop for good is read in one place (`#stoppedForGood`), and every path reads it: the runner's
  // screen (and so every Override, through the one decision), resume, the start, every model turn (just before the
  // provider is asked) and every call (just before the boundary judges it, and before it is made), the verifier's included
  it("reads a stop for good in one place, which the screen, resume, the start, every turn, every call and acceptance read", () => {
    const runner = readFileSync(new URL("runner/src/runner.ts", packages), "utf8");
    const body = (head: string): string => {
      const start = runner.indexOf(`\n  ${head}`);
      expect(start, head).toBeGreaterThan(-1);
      return runner.slice(start, runner.indexOf("\n  }\n", start));
    };
    // The one place the stop is read.
    expect(runner.match(/\.session\.stopped\b/g) ?? []).toHaveLength(1);
    expect(body("#stoppedForGood(run: TaskRun)")).toContain("return run.session.stopped;");
    // The screen's facts, resume and the start read it.
    expect(runner).toMatch(/stopped_for_good: run === undefined \? null : this\.#stoppedForGood\(run\),/);
    expect(body("async #resumeChecked(")).toMatch(/const stopped = this\.#stoppedForGood\(run\);\n\s+if \(stopped !== null\) return this\.#fail\(run, stopped\);/);
    expect(body("async #startChecked(")).toContain("const stopped = this.#stoppedForGood(run);");
    // Every model turn: the provider is asked in one place, right after the check.
    expect(runner.match(/provider\.complete\(/g) ?? []).toHaveLength(1);
    expect(runner).toMatch(/this\.#requireNotStopped\(run\);\n\s+run\.session\.charge\(\{ turns: 1 \}\);\n\s+run\.turns \+= 1;\n\s+const started = this\.#clock\(\)\.getTime\(\);\n\s+let raw: unknown;\n\s+try \{\n\s+raw = await provider\.complete\(request\);/);
    // And at the top of every turn, before any park the turn could make.
    expect(body("async #loop(")).toMatch(/for \(;;\) \{\n(\s+\/\/.*\n)*\s+this\.#requireNotStopped\(run\);/);
    // Acceptance, the operator's closure, reads it too.
    expect(body("async accept(")).toContain("const stopped = this.#stoppedForGood(run);");
    // Every call: judged only in #authorize, right after the check; made only in #perform, which checks first.
    expect(runner.match(/this\.#boundary\.authorize\(/g) ?? []).toHaveLength(1);
    expect(runner).toMatch(/this\.#requireNotStopped\(run\);\n\s+const verdict = this\.#boundary\.authorize\(context, proposal\);/);
    expect(runner.match(/this\.#boundary\.perform\(/g) ?? []).toHaveLength(1);
    expect(body("async #perform(").split("\n").slice(0, 4).join("\n")).toContain("this.#requireNotStopped(run);");
    // D-377: every outcome passes the stop when it is written: a park fails instead; a state other than failed is
    // recorded as failed; no closure is written. And every state change other than to failed answers what it recorded.
    expect(body("#park(run: TaskRun,").split("\n").slice(0, 6).join("\n")).toMatch(/const stopped = this\.#stoppedForGood\(run\);\n\s+if \(stopped !== null\) return this\.#fail\(run, stopped\);/);
    expect(body("#setState(run: TaskRun,")).toContain('const stopped = intended === "failed" ? null : this.#stoppedForGood(run);');
    // D-380: every write the runner makes into a held task's record passes the stop, but the record of what already
    // happened, the failure and refusals; and every step that writes (resume, the start, the run loop) ends a stopped
    // run as the task's failure.
    expect(body("#append(")).toContain("if (held !== undefined && !writableWhenStopped(kind, payload)) this.#requireNotStopped(held);");
    // One way into the layer; only the record of a refusal is written past the gate.
    expect(runner.match(/this\.#layer\.append\(/g) ?? []).toHaveLength(1);
    expect(runner.match(/this\.#write\(/g) ?? []).toHaveLength(2);
    expect(runner.match(/this\.#appendRefusal\(/g) ?? []).toHaveLength(1);
    expect(body("async #resume(")).toContain("return this.#stoppedOutcome(id, error);");
    expect(body("async #start(")).toContain("return this.#stoppedOutcome(id, error);");
    expect(body("async #continue(")).toContain("if (error instanceof StoppedForGood) return this.#fail(run, error.reason);");
    // D-379: the rejection-limit park, which the layer requires of its callback, ends a stopped run before any park.
    expect(body("#rejectionPark(run: TaskRun,").split("\n").slice(0, 5).join("\n")).toContain("this.#requireNotStopped(run);");
    expect(body("#writeClosure(run: TaskRun,").split("\n").slice(0, 5).join("\n")).toContain("this.#requireNotStopped(run);");
    const changes = runner.split("\n").filter((line) => line.includes("this.#setState(run, "));
    for (const line of changes) {
      if (/this\.#setState\(run, "failed",/.test(line)) continue;
      expect(line.trim(), "a state change whose recorded reason is used").toMatch(/^(return this\.#outcome\(run, this\.#setState\(|return this\.#anchoredOutcome\(id, this\.#outcome\(run, this\.#setState\(|const started = this\.#setState\()/);
    }
    // The state is set in three places: `#setState` and `#park` (both gated), and resume setting the task running, which
    // is no outcome: the turn loop's first act is the stop check.
    expect(runner.match(/run\.task = TaskSchema\.parse\(\{ \.\.\.run\.task, state:/g) ?? []).toHaveLength(3);
    expect(body("async #resumeChecked(")).toContain('run.task = TaskSchema.parse({ ...run.task, state: "running", runtime_substate: "active" });');
    // The shared decision refuses an Override for a task stopped for good.
    const override = readFileSync(new URL("enforcement/src/override.ts", packages), "utf8");
    expect(override).toMatch(/if \(facts\.stopped_for_good !== null\) return \{ applies: false,/);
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
});
