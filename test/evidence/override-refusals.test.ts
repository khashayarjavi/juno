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
    // D-389: asked only when the task's plan is to run (a plan to fail, or an ended task, is said first instead).
    expect(runner).toMatch(/blocked_before_next_call: run === undefined \|\| trajectory === null \|\| plan\.kind !== "run" \? null : this\.#blockedBeforeNextCall\(run\)/);
    const blocked = runner.slice(runner.indexOf("  #blockedBeforeNextCall("), runner.indexOf("  async #continue("));
    for (const [helper] of helpers) expect(blocked, helper).toContain(`this.${helper}(`);
  });

  // proves D-389, D-391 (operator rulings; and D-203, D-372, D-377 to D-380): what resuming a task would do is decided by
  // one plan (`planResume`), read by the runner in one place (`#plan`, side-effect free); resume's execution acts only on
  // its output; every write, turn, call, outcome and closure acts on its plan to fail; and no screen or queue code
  // decides whether a task can run on its own: the runner's screen, the console's and the queue each read the plan
  it("decides what resume would do by one plan, which resume executes and every screen and the queue read", () => {
    const runner = readFileSync(new URL("runner/src/runner.ts", packages), "utf8");
    const body = (head: string): string => {
      const start = runner.indexOf(`\n  ${head}`);
      expect(start, head).toBeGreaterThan(-1);
      return runner.slice(start, runner.indexOf("\n  }\n", start));
    };
    // The one plan, read in one place: no other read of a stop, a time limit or the task's runnability in the runner.
    expect(runner.match(/planResume\(/g) ?? []).toHaveLength(3);
    for (const call of runner.match(/planResume\(/g) ?? []) expect(call).toBe("planResume(");
    const plan = body("#plan(id: string, fresh = true): ResumePlan {");
    expect(plan.match(/planResume\(/g) ?? []).toHaveLength(3);
    expect(runner.match(/\.session\.stopped\b/g) ?? []).toHaveLength(1);
    expect(runner.match(/\.session\.expired\(\)/g) ?? []).toHaveLength(1);
    expect(plan).toContain("run.session.stopped");
    expect(plan).toContain("run.session.expired()");
    // Side-effect free: the plan writes nothing and loads nothing.
    expect(plan).not.toMatch(/#append|#write|#fail\(|#load\(|#journalVerifies|\.set\(/);
    // Resume executes the plan and acts on nothing else: its first acts are the plan's, and it decides nothing itself.
    const resume = body("async #resumeChecked(");
    expect(resume).toMatch(/const plan = this\.#plan\(id\);\n\s+if \(plan\.kind === "fail"\) return this\.#executeFail\(id, plan\.reason\);\n\s+if \(plan\.kind === "ended"\) throw new RunnerError\([^\n]*\n\s+if \(plan\.kind !== "run"\) throw new RunnerError\(/);
    expect(resume).not.toMatch(/\.session\.(stopped|expired)|#unverifiable|#planFails|#active|task\.state|journalVerifies/);
    // The start, every write, turn, call, outcome and closure act on the plan's plan to fail.
    expect(body("#planFails(run: TaskRun)")).toContain("const plan = this.#plan(run.task.id, false);");
    expect(body("#requireCanRun(run: TaskRun)")).toContain("const never = this.#planFails(run);");
    expect(body("async #startChecked(")).toContain("const plan = this.#plan(id);");
    expect(body("async accept(")).toContain("const never = this.#planFails(run);");
    expect(body("#park(run: TaskRun,").split("\n").slice(0, 6).join("\n")).toMatch(/const never = this\.#planFails\(run\);\n\s+if \(never !== null\) return this\.#fail\(run, never\.reason\);/);
    expect(body("#setState(run: TaskRun,")).toContain('const stopped = intended === "failed" ? null : (this.#planFails(run)?.reason ?? null);');
    expect(body("#append(")).toContain("if (held !== undefined && !writableWhenStopped(kind, payload)) this.#requireCanRun(held);");
    expect(body("#rejectionPark(run: TaskRun,").split("\n").slice(0, 5).join("\n")).toContain("this.#requireCanRun(run);");
    expect(body("#writeClosure(run: TaskRun,").split("\n").slice(0, 5).join("\n")).toContain("this.#requireCanRun(run);");
    // Every model turn and every call: checked right before the provider is asked (before the turn is charged), right
    // before the boundary judges a call, and before a call is made.
    expect(runner.match(/provider\.complete\(/g) ?? []).toHaveLength(1);
    expect(runner).toMatch(/this\.#requireCanRun\(run\);\n\s+run\.session\.charge\(\{ turns: 1 \}\);\n\s+run\.turns \+= 1;\n\s+const started = this\.#clock\(\)\.getTime\(\);\n\s+let raw: unknown;\n\s+try \{\n\s+raw = await provider\.complete\(request\);/);
    expect(body("async #loop(")).toMatch(/for \(;;\) \{\n(\s+\/\/.*\n)*\s+this\.#requireCanRun\(run\);/);
    expect(runner.match(/this\.#boundary\.authorize\(/g) ?? []).toHaveLength(1);
    expect(runner).toMatch(/this\.#requireCanRun\(run\);\n\s+const verdict = this\.#boundary\.authorize\(context, proposal\);/);
    expect(runner.match(/this\.#boundary\.perform\(/g) ?? []).toHaveLength(1);
    expect(body("async #perform(").split("\n").slice(0, 4).join("\n")).toContain("this.#requireCanRun(run);");
    // D-380: one way into the layer; only the record of a refusal is written past the gate; a stopped step fails.
    expect(runner.match(/this\.#layer\.append\(/g) ?? []).toHaveLength(1);
    expect(runner.match(/this\.#write\(/g) ?? []).toHaveLength(2);
    expect(runner.match(/this\.#appendRefusal\(/g) ?? []).toHaveLength(1);
    expect(body("async #resume(")).toContain("return this.#stoppedOutcome(id, error);");
    expect(body("async #start(")).toContain("return this.#stoppedOutcome(id, error);");
    expect(body("async #continue(")).toContain("if (error instanceof NeverRunsAgain) return this.#fail(run, error.reason);");
    // Every state change other than to failed returns what it recorded; the state is set in three places.
    for (const line of runner.split("\n").filter((l) => l.includes("this.#setState(run, "))) {
      if (/this\.#setState\(run, "failed",/.test(line)) continue;
      expect(line.trim(), "a state change whose recorded reason is used").toMatch(/^(return this\.#outcome\(run, this\.#setState\(|return this\.#anchoredOutcome\(id, this\.#outcome\(run, this\.#setState\(|const started = this\.#setState\()/);
    }
    expect(runner.match(/run\.task = TaskSchema\.parse\(\{ \.\.\.run\.task, state:/g) ?? []).toHaveLength(3);
    // A broken journal is recorded where resume executes a plan to fail for it, or a step meets it, or a start rebuilds.
    expect(runner.match(/this\.#unverifiable\.set\(/g) ?? []).toHaveLength(2);
    // The runner's screen reads the plan, and the shared decision says a plan to fail, an ended or a running task first.
    expect(body("presentPark(record: string,")).toContain("const plan = this.#plan(record);");
    const override = readFileSync(new URL("enforcement/src/override.ts", packages), "utf8");
    const holder = override.slice(override.indexOf("export function runnerHolder("), override.indexOf("\n}\n", override.indexOf("export function runnerHolder(")));
    expect(holder.split("\n").slice(1, 4).join("\n")).toContain("const planned = planHolder(facts.plan);");
    const offer = override.slice(override.indexOf("export function overrideOffer("), override.indexOf("\n}\n", override.indexOf("export function overrideOffer(")));
    expect(offer.split("\n").slice(1, 5).join("\n")).toContain('if (!holder.applies && holder.never_runs_again === true) return no(holder.why, holder.remedy, "none");');
    // The console's screen and the queue read the same plan, from the journal; neither keeps a rule of its own.
    const read = readFileSync(new URL("enforcement/src/journal-read.ts", packages), "utf8");
    expect(read).toContain("const planned = planHolder(planResume(resumeFactsOf(entries, true, this.#layer.now())));");
    const queue = readFileSync(new URL("enforcement/src/queue.ts", packages), "utf8");
    // D-394: the queue reads the plan from its fold of each record's entries, the one fold `resumeFactsOf` is made of.
    expect(queue).toContain("return planResume(resumeFactsOfFold(fold, verifies, now));");
    expect(queue.match(/planResume\(/g) ?? []).toHaveLength(1);
    const planSource = readFileSync(new URL("enforcement/src/plan.ts", packages), "utf8");
    const factsOf = planSource.slice(planSource.indexOf("export function resumeFactsOf("), planSource.indexOf("\n}\n", planSource.indexOf("export function resumeFactsOf(")));
    expect(factsOf).toContain("for (const { entry, payload } of entries) foldResumeEntry(fold, entry, payload);");
    expect(factsOf).toContain("return resumeFactsOfFold(fold, verifies, now, asker);");
    expect(queue).toMatch(/if \(plan\.kind === "fail" \|\| plan\.kind === "ended"\) this\.#end\(item, plan\);/);
    // No reader decides runnability with a rule of its own: the states, stops and time limits are read only in plan.ts.
    for (const [file, text] of [["runner", runner], ["override", override], ["journal-read", read], ["queue", queue]] as const) {
      expect(text, file).not.toMatch(/CLOSED_STATES|ENDED_TASK_STATES|sessionEnd\(/);
    }
    // The queue's settling of items is the plan's answer, and nothing else (escalation timing is no decision of runnability).
    const settle = queue.slice(queue.indexOf("  #settle(now: number): void {"), queue.indexOf("\n  }\n", queue.indexOf("  #settle(now: number): void {")));
    expect(settle).not.toMatch(/ttl_end|state\.verifies|state\.ended|state\.admitted/);
    expect(settle).toContain("const plan = this.#plan(item, now);");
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
