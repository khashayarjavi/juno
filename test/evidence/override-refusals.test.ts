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

  // proves D-203, D-372, D-380, D-382: whether a task can ever run again is decided by one predicate (`neverRunsAgain`),
  // read by the runner in one place (`#neverRunsAgain`), and every path reads that: the runner's screen (and so every
  // Override), resume, the start, every write, every model turn (just before the provider is asked), every call (just
  // before the boundary judges it, and before it is made), every outcome and every closure; the console's screen reads
  // the same predicate from the journal; and the shared decision says it first, ahead of the park's own reasons
  it("decides whether a task can ever run again by one predicate, which every path and every screen read", () => {
    const runner = readFileSync(new URL("runner/src/runner.ts", packages), "utf8");
    const body = (head: string): string => {
      const start = runner.indexOf(`\n  ${head}`);
      expect(start, head).toBeGreaterThan(-1);
      return runner.slice(start, runner.indexOf("\n  }\n", start));
    };
    // The one place the runner reads its facts, through the one predicate; no other read of a stop or a time limit.
    // D-382 (round 6 of PR #80): one source of the facts for a held task, which the screen and every path read.
    expect(runner.match(/\.session\.stopped\b/g) ?? []).toHaveLength(1);
    expect(runner.match(/\.session\.expired\(\)/g) ?? []).toHaveLength(1);
    expect(body("#runAgainFacts(run: TaskRun)")).toContain("return { verifies: !this.#unverifiable.has(run.task.id), stopped_for_good: run.session.stopped, ttl_expired: run.session.expired(), ended: ENDED_TASK_STATES.has(run.task.state) ? run.task.state : null };");
    expect(body("#neverRunsAgain(run: TaskRun)")).toContain("return neverRunsAgain(this.#runAgainFacts(run));");
    // The screen: the same facts for a held task (a broken journal recorded first), the journal's for one not held.
    expect(body("presentPark(record: string,")).toContain("if (run !== undefined && trajectory === null) this.#journalVerifies(record, broken);");
    expect(body("presentPark(record: string,")).toContain("const runAgain = run !== undefined ? this.#runAgainFacts(run) :");
    // Resume and the start find a broken journal first; a step that meets one ends as the task's failure.
    expect(body("async #resumeChecked(")).toContain("if (this.#runs.has(id) && !this.#journalVerifies(id)) return");
    expect(body("async #startChecked(")).toContain("if (this.#runs.has(id) && !this.#journalVerifies(id)) return");
    expect(body("#stoppedOutcome(id: string,")).toContain("if (error instanceof JournalIntegrityError && run !== undefined) {");
    // A broken journal is recorded where it is found, and rebuilt from the runner's own record at a start; nowhere else.
    expect(runner.match(/this\.#unverifiable\.set\(/g) ?? []).toHaveLength(2);
    expect(body("#journalVerifies(id: string,")).toContain('this.#unverifiable.set(id, "journal_unverifiable");');
    expect(body("#rebuildRunnerRecord(")).toContain('if (record.data.type === "task_failed") this.#unverifiable.set(record.data.task, record.data.reason);');
    expect(body("presentPark(record: string,")).toContain("runAgainFactsOf(entries, verifies, this.#clock().getTime())");
    expect(runner).not.toMatch(/#ttlExpired|#stoppedForGood/);
    // Resume and the start.
    expect(body("async #resumeChecked(")).toMatch(/const never = this\.#failsNow\(run\);\n\s+if \(never !== null && \(run\.task\.state === "parked" \|\| run\.task\.state === "complete_unverified"\)\) return this\.#fail\(run, never\.reason\);/);
    expect(body("async #startChecked(")).toContain("const never = this.#failsNow(run);");
    // Every model turn: the provider is asked in one place, right after the check, before the turn is charged.
    expect(runner.match(/provider\.complete\(/g) ?? []).toHaveLength(1);
    expect(runner).toMatch(/this\.#requireCanRun\(run\);\n\s+run\.session\.charge\(\{ turns: 1 \}\);\n\s+run\.turns \+= 1;\n\s+const started = this\.#clock\(\)\.getTime\(\);\n\s+let raw: unknown;\n\s+try \{\n\s+raw = await provider\.complete\(request\);/);
    expect(body("async #loop(")).toMatch(/for \(;;\) \{\n(\s+\/\/.*\n)*\s+this\.#requireCanRun\(run\);/);
    expect(body("#requireCanRun(run: TaskRun)")).toContain("const never = this.#failsNow(run);");
    // D-387: every run path acts on the predicate where the task must still fail; the screen reads every reason.
    expect(body("#failsNow(run: TaskRun)")).toContain('return never?.kind === "fails" ? never : null;');
    expect(runner.match(/this\.#neverRunsAgain\(run\)/g) ?? []).toHaveLength(1);
    // Acceptance.
    expect(body("async accept(")).toContain("const never = this.#failsNow(run);");
    // Every call: judged only in #authorize, right after the check; made only in #perform, which checks first.
    expect(runner.match(/this\.#boundary\.authorize\(/g) ?? []).toHaveLength(1);
    expect(runner).toMatch(/this\.#requireCanRun\(run\);\n\s+const verdict = this\.#boundary\.authorize\(context, proposal\);/);
    expect(runner.match(/this\.#boundary\.perform\(/g) ?? []).toHaveLength(1);
    expect(body("async #perform(").split("\n").slice(0, 4).join("\n")).toContain("this.#requireCanRun(run);");
    // D-377, D-378: every outcome passes it when it is written.
    expect(body("#park(run: TaskRun,").split("\n").slice(0, 6).join("\n")).toMatch(/const never = this\.#failsNow\(run\);\n\s+if \(never !== null\) return this\.#fail\(run, never\.reason\);/);
    expect(body("#setState(run: TaskRun,")).toContain('const stopped = intended === "failed" ? null : (this.#failsNow(run)?.reason ?? null);');
    // D-380: every write the runner makes into a held task's record passes it, but the record of what already happened,
    // the failure and refusals; resume, the start and the run loop end such a step as the task's failure.
    expect(body("#append(")).toContain("if (held !== undefined && !writableWhenStopped(kind, payload)) this.#requireCanRun(held);");
    expect(runner.match(/this\.#layer\.append\(/g) ?? []).toHaveLength(1);
    expect(runner.match(/this\.#write\(/g) ?? []).toHaveLength(2);
    expect(runner.match(/this\.#appendRefusal\(/g) ?? []).toHaveLength(1);
    expect(body("async #resume(")).toContain("return this.#stoppedOutcome(id, error);");
    expect(body("async #start(")).toContain("return this.#stoppedOutcome(id, error);");
    expect(body("async #continue(")).toContain("if (error instanceof NeverRunsAgain) return this.#fail(run, error.reason);");
    // D-379: the rejection-limit park, which the layer requires of its callback, ends such a run before any park.
    expect(body("#rejectionPark(run: TaskRun,").split("\n").slice(0, 5).join("\n")).toContain("this.#requireCanRun(run);");
    expect(body("#writeClosure(run: TaskRun,").split("\n").slice(0, 5).join("\n")).toContain("this.#requireCanRun(run);");
    const changes = runner.split("\n").filter((line) => line.includes("this.#setState(run, "));
    for (const line of changes) {
      if (/this\.#setState\(run, "failed",/.test(line)) continue;
      expect(line.trim(), "a state change whose recorded reason is used").toMatch(/^(return this\.#outcome\(run, this\.#setState\(|return this\.#anchoredOutcome\(id, this\.#outcome\(run, this\.#setState\(|const started = this\.#setState\()/);
    }
    // The state is set in three places: `#setState` and `#park` (both gated), and resume setting the task running, which
    // is no outcome: the turn loop's first act is the check.
    expect(runner.match(/run\.task = TaskSchema\.parse\(\{ \.\.\.run\.task, state:/g) ?? []).toHaveLength(3);
    expect(body("async #resumeChecked(")).toContain('run.task = TaskSchema.parse({ ...run.task, state: "running", runtime_substate: "active" });');
    // The shared decision: the predicate holds every reason, the runner's holder reads it first, and the offer says it
    // before anything the park says.
    const override = readFileSync(new URL("enforcement/src/override.ts", packages), "utf8");
    const runnerHolderBody = override.slice(override.indexOf("export function runnerHolder("), override.indexOf("\n}\n", override.indexOf("export function runnerHolder(")));
    expect(runnerHolderBody.split("\n").slice(1, 4).join("\n")).toContain("const never = neverRunsAgain(facts);");
    const offer = override.slice(override.indexOf("export function overrideOffer("), override.indexOf("\n}\n", override.indexOf("export function overrideOffer(")));
    expect(offer.split("\n").slice(1, 5).join("\n")).toContain("if (!holder.applies && holder.never_runs_again === true) return no(holder.why, holder.remedy, \"none\");");
    // The console's screen reads the same predicate, from the journal.
    const read = readFileSync(new URL("enforcement/src/journal-read.ts", packages), "utf8");
    expect(read).toContain("const never = neverRunsAgain(runAgainFactsOf(entries, true, this.#layer.now()));");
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
