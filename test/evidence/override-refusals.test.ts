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
      // D-456: a member made async keeps its head after the `async` keyword.
      const plain = runner.indexOf(`\n  ${head}`);
      const start = plain > -1 ? plain : runner.indexOf(`\n  async ${head}`);
      expect(start, head).toBeGreaterThan(-1);
      return runner.slice(start, runner.indexOf("\n  }\n", start));
    };
    // The one plan, read in one place: no other read of a stop, a time limit or the task's runnability in the runner.
    // D-373 (PR #79): two calls, both in `#plan`: one from the task's replay (live, or held by nothing), one for a record
    // that holds no task.
    expect(runner.match(/planResume\(/g) ?? []).toHaveLength(2);
    for (const call of runner.match(/planResume\(/g) ?? []) expect(call).toBe("planResume(");
    const plan = body("#plan(id: string, fresh = true): ResumePlan {");
    expect(plan.match(/planResume\(/g) ?? []).toHaveLength(2);
    // D-410 (PR #79): a task's stop for good is read in one place, `#stopOf` (its own, else what the journal says now);
    // the plan and D-365's snapshots read it only through it.
    expect(runner.match(/\.session\.stopped\b/g) ?? []).toHaveLength(1);
    expect(body("#stopOf(run: TaskRun): string | null {")).toContain("run.session.stopped");
    expect(runner.match(/\.session\.expired\(\)/g) ?? []).toHaveLength(1);
    expect(plan).toContain("stopped_for_good: this.#stopOf(replayed),");
    expect(plan).toContain("replayed.session.expired()");
    // D-373: a task the runner does not hold is planned from its replay, held by nothing: a detached session, nothing
    // registered, written or failed.
    expect(plan).toContain("const replayed = run ?? (trajectory === null ? undefined : this.#replayDetached(id, trajectory));");
    expect(body("#replayDetached(id: string,")).toContain("this.#layer.detachedSession(id,");
    expect(body("#replayDetached(id: string,")).not.toMatch(/#append|#write|#fail\(|#load\(|#runs\.set|\.restore\(/);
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
    // D-364 (PR #79): a turn is counted only by the replay of its turn entry, written once the provider has answered, so
    // the check right before the provider is asked comes before any count of the turn; nothing else counts one.
    expect(runner).toMatch(/this\.#requireCanRun\(run\);\n\s+const started = this\.#clock\(\)\.getTime\(\);\n\s+let raw: unknown;\n\s+try \{\n\s+raw = await provider\.complete\(request\);/);
    expect(runner.match(/charge\(\{ turns: 1/g) ?? []).toHaveLength(1);
    expect(runner.match(/run\.turns \+= 1;/g) ?? []).toHaveLength(1);
    expect(body("#reduce(run: TaskRun, entry: TrajectoryEntry, payload: unknown): void {")).toMatch(/case "turn": \{\n\s+run\.turns \+= 1;\n(.*\n){1,3}\s+run\.session\.charge\(\{ turns: 1,/);
    expect(body("async #loop(")).toMatch(/for \(;;\) \{\n(\s+\/\/.*\n)*\s+this\.#requireCanRun\(run\);/);
    expect(runner.match(/this\.#boundary\.authorize\(/g) ?? []).toHaveLength(1);
    expect(runner).toMatch(/this\.#requireCanRun\(run\);\n\s+const verdict = this\.#boundary\.authorize\(context, proposal\);/);
    expect(runner.match(/this\.#boundary\.perform\(/g) ?? []).toHaveLength(1);
    expect(body("async #perform(").split("\n").slice(0, 4).join("\n")).toContain("this.#requireCanRun(run);");
    // D-380: one way into the layer; only the record of a refusal is written past the gate; a stopped step fails.
    expect(runner.match(/this\.#layer\.append\(/g) ?? []).toHaveLength(1);
    expect(runner.match(/this\.#write\(/g) ?? []).toHaveLength(2);
    // The two refusals a task's record holds whatever its state: an Override's and (PR #79) a steer's; both written by
    // one writer, into the runner's own record when the task's cannot take the note (D-409).
    expect(runner.match(/this\.#appendRefusal\(/g) ?? []).toHaveLength(1);
    expect(body("#journalRefusal(target: string | null,")).toContain("this.#appendRefusal(target, refusal);");
    expect(body("#journalRefusal(target: string | null,")).toContain('this.#append(RUNNER_RECORD, "note",');
    expect(runner.match(/this\.#journalRefusal\(/g) ?? []).toHaveLength(2);
    expect(runner).toContain('this.#journalRefusal(request.record, { type: "override_refused",');
    expect(runner).toContain('this.#journalRefusal(target, { type: "steer_refused",');
    // D-408 (round 9 of PR #79): a steer asks the plan first, and a steer whose entry the write gate refuses is refused,
    // journalled: no steer is ever lost to the gate.
    const steer = body("steer(surfaces: Surfaces, surfaceId: string, input: unknown)");
    expect(steer).toMatch(/const plan = this\.#plan\(request\.target_task\);\n\s+if \(plan\.kind === "fail" \|\| plan\.kind === "ended"\) return refuse\(plan\.why\);\n\s+const run = this\.#held\(request\.target_task\);/);
    expect(steer).toMatch(/catch \(error: unknown\) \{\n\s+if \(!\(error instanceof NeverRunsAgain\)\) throw error;[\s\S]*return refuse\(/);
    expect(body("async #resume(")).toContain("return this.#stoppedOutcome(id, error);");
    expect(body("async #start(")).toContain("return this.#stoppedOutcome(id, error);");
    expect(body("async #continue(")).toContain("if (error instanceof NeverRunsAgain) return this.#fail(run, error.reason);");
    // Every state change other than to failed returns what it recorded; the state is set in three places.
    for (const line of runner.split("\n").filter((l) => l.includes("this.#setState(run, "))) {
      if (/this\.#setState\(run, "failed",/.test(line)) continue;
      expect(line.trim(), "a state change whose recorded reason is used").toMatch(/^(return this\.#outcome\(run, this\.#setState\(|return this\.#anchoredOutcome\(id, this\.#outcome\(run, this\.#setState\(|const started = this\.#setState\(|const aborted = this\.#setState\()/);
    }
    // D-364 (PR #79): the task is changed in one place, the replay of its entries (`#reduce`); its state with it, by the
    // state note `#setState` writes (`test/evidence/live-equals-replay.test.ts` proves nothing else changes it).
    expect(runner.match(/run\.task = TaskSchema\.parse\(/g) ?? []).toHaveLength(1);
    expect(body("#reduce(run: TaskRun, entry: TrajectoryEntry, payload: unknown): void {")).toContain("run.task = TaskSchema.parse({ ...run.task, ...change });");
    // A broken journal is recorded where resume executes a plan to fail for it, or a step meets it, or a start rebuilds.
    // D-432: the runner notes it once (`#failedNoted`, written where a broken journal is met and read back at a start);
    // whether the record was found damaged is the shared layer's one memory, which the runner asks and never keeps.
    expect(runner.match(/this\.#failedNoted\.add\(/g) ?? []).toHaveLength(2);
    expect(runner).not.toMatch(/#unverifiable\b/);
    expect(runner.match(/this\.#failedNoted\.has\(/g) ?? []).toHaveLength(1);
    // The runner's screen reads the plan, and the shared decision says a plan to fail, an ended or a running task first.
    expect(body("presentPark(record: string,")).toContain("const plan = this.#plan(record);");
    const override = readFileSync(new URL("enforcement/src/override.ts", packages), "utf8");
    const holder = override.slice(override.indexOf("export function runnerHolder("), override.indexOf("\n}\n", override.indexOf("export function runnerHolder(")));
    expect(holder.split("\n").slice(1, 4).join("\n")).toContain("const planned = planHolder(facts.plan);");
    const offer = override.slice(override.indexOf("export function overrideOffer("), override.indexOf("\n}\n", override.indexOf("export function overrideOffer(")));
    expect(offer.split("\n").slice(1, 5).join("\n")).toContain('if (!holder.applies && holder.never_runs_again === true) return no(holder.why, holder.remedy, "none");');
    // The console's screen and the queue read the same plan, from the journal, by one reading (D-398); neither keeps a
    // rule of its own.
    const read = readFileSync(new URL("enforcement/src/journal-read.ts", packages), "utf8");
    const reading = read.slice(read.indexOf("export function planOfRecord("), read.indexOf("\n}\n", read.indexOf("export function planOfRecord(")));
    expect(reading.match(/planResume\(resumeFactsOf\(/g) ?? []).toHaveLength(1);
    // D-412, D-413: the stop it plans with is the one rule's (`stopFor`): its own, else what the journal says now.
    expect(reading).toContain("return planResume({ ...facts, stopped_for_good: layer.stopFor(record, facts.stopped_for_good) });");
    expect(read).toContain("const plan = planOfRecord(this.#layer, record, this.#layer.now());");
    expect(read).toContain("const planned = plan === null ? unknownHolder() : planHolder(plan);");
    const queue = readFileSync(new URL("enforcement/src/queue.ts", packages), "utf8");
    // No reader decides runnability with a rule of its own: the states, stops and time limits are read only in plan.ts.
    for (const [file, text] of [["runner", runner], ["override", override], ["journal-read", read], ["queue", queue]] as const) {
      expect(text, file).not.toMatch(/CLOSED_STATES|ENDED_TASK_STATES/);
      // D-369 (PR #79), D-419: no reader uses the rule of a session's end itself. The runner's replay (`#reduce`) folds
      // each entry into the task's session's own stop by the layer's one fold (`ownStopStep`, through `noteEntry`), as
      // the layer does; whether the task can run is then the plan's, which reads that stop through THE rule.
      expect(text.match(/sessionEnd\(|ownStopStep\(/g) ?? [], file).toEqual([]);
    }
    expect(body("#reduce(run: TaskRun, entry: TrajectoryEntry, payload: unknown): void {")).toMatch(/\n\s+run\.session\.noteEntry\(entry, payload\);\n/);
  });

  // proves D-397, D-398, D-399 (operator rulings on D-396): the decision queue keeps no model of a task's state and decides
  // none: it holds its items and the messages it sent; the one place it reads a task's state is its task's plan, asked at
  // the moment of showing by the reading every screen uses; every list and message it makes carries that answer, and an
  // interruption is spent only on an item the plan shows as needing a decision
  it("decides no task's state in the queue except through the plan, asked at the moment of showing", () => {
    const queue = readFileSync(new URL("enforcement/src/queue.ts", packages), "utf8");
    const member = (signature: string): string => {
      const at = queue.indexOf(signature);
      expect(at, signature).toBeGreaterThan(-1);
      // Its code, without its comments.
      return queue.slice(at, queue.indexOf("\n  }\n", at)).split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*\*)/.test(line)).join("\n");
    };
    // No model of task state: no per-record store, fold or summary; the class's fields are its items, what it has seen
    // and sent, and its reviews.
    expect(queue).not.toMatch(/RecordState|#records|ResumeFold|foldResumeEntry|resumeFactsOf|planResume|replaySession|sessionEnd|#settle|#ended\b/);
    const fields = [...queue.matchAll(/^ {2}(?:readonly )?#(\w+)(?::| =)/gm)].map((match) => match[1]);
    expect(fields.sort()).toEqual(["asked", "digestDay", "escalated", "feed", "items", "layer", "options", "origin", "overrides", "planReads", "presented", "record", "reviewAddressed", "reviewPresented", "reviews", "seen", "sent"].sort());
    // D-403: what was asked with nothing to send is never read to say anything: only to not ask again for a message, and
    // it is forgotten when the record grows or the item leaves.
    expect(queue.match(/this\.#asked\.get\(/g) ?? []).toHaveLength(3);
    expect(member("  #apply({ record, entry, payload }: FeedEntry): void {")).toContain("if (planReadsEntry(entry, payload)) this.#asked.delete(record);");
    // D-404: only an entry the plan reads clears it, and the plan reads no other entry.
    const planSource = readFileSync(new URL("enforcement/src/plan.ts", packages), "utf8");
    const factsOf = planSource.slice(planSource.indexOf("export function resumeFactsOf("), planSource.indexOf("\n}\n", planSource.indexOf("export function resumeFactsOf(")));
    expect(factsOf.split("\n").slice(0, 3).join("\n")).toContain("const entries = all.filter(({ entry, payload }) => planReadsEntry(entry, payload));");
    expect(factsOf).not.toMatch(/\ball\b(?!\.filter|: readonly)/);
    expect(member("  #forget(item: QueueItem): void {")).toContain("this.#asked.get(item.record)?.delete(item.id);");
    for (const shown of ["  view(now: number):", "  #digest(now: number, due: Presentation[]): void {"]) expect(member(shown)).not.toMatch(/#asked/);
    // The one reading of a task's state: its plan, by `planOfRecord`, in `#status` alone.
    expect(queue.match(/planOfRecord\(/g) ?? []).toHaveLength(1);
    expect(member("  #status(item: QueueItem, now: number): ShownStatus {")).toContain("return shownStatus(planOfRecord(this.#layer, item.record, now), item.informational);");
    // The queue reads no task state from entries: no state note, stop, resume or end is looked at anywhere in it.
    expect(queue).not.toMatch(/"state"|"stopped"|"resume"|to: "failed"|=== "failed"/);
    // A step only reads new entries (D-322) and enqueues parks; the one read of a task's record outside the plan describes
    // a park once, when it is enqueued (its call, mode, TTL and budget), and decides nothing of the task's state.
    expect(member("  #apply({ record, entry, payload }: FeedEntry): void {")).not.toMatch(/status|planOfRecord|planResume/i);
    expect(queue).not.toMatch(/verifiedRecord|journalRecords/);
    expect(queue.match(/parkFacts\(/g) ?? []).toHaveLength(1);
    expect(member("  #enqueue(record: string, seq: number, at: number, payload: unknown): void {")).toContain("const facts = parkFacts(this.#layer, record, seq, payload);");
    const reader = readFileSync(new URL("enforcement/src/journal-read.ts", packages), "utf8");
    const described = reader.slice(reader.indexOf("export function parkFacts("), reader.indexOf("\n}\n", reader.indexOf("export function parkFacts(")));
    expect(described).not.toMatch(/"state"|"stopped"|"resume"|planResume|resumeFactsOf|sessionEnd/);
    expect(member("  #enqueue(record: string, seq: number, at: number, payload: unknown): void {")).not.toMatch(/#status|plan|"park"|"state"/);
    // Every showing asks the plan: the console's list, every individual message and escalation, and the digest. An
    // ended task's item is dropped there, and only an item the plan shows as needing a decision spends an interruption.
    expect(member("  view(now: number):")).toContain("status: this.#status(item, now)");
    const decisions = member("  #decisions(now: number, due: Presentation[]): void {");
    // D-403: the budget is weighed before the plan is asked (a spent budget asks nothing); then an ended task's item is
    // dropped, an item past its own TTL leaves, and only a decision the plan shows pending is sent.
    expect(decisions).toMatch(/if \(!this\.#normalRoom\(now\)\) return;\n(.*\n){1,3}\s+const status = this\.#status\(item, now\);\n\s+if \(status\.kind === "ended"\) \{\n\s+this\.#drop\(item, status\);\n\s+continue;\n\s+\}\n\s+if \(this\.#pastTtl\(item, now\)\) \{\n\s+this\.#expire\(item, status\);\n\s+continue;\n\s+\}\n\s+if \(status\.kind !== "needs_decision"\) \{/);
    const digest = member("  #digest(now: number, due: Presentation[]): void {");
    expect(digest).toMatch(/for \(const item of this\.items\(\)\) \{\n\s+const status = this\.#status\(item, now\);\n\s+if \(status\.kind === "ended"\) this\.#drop\(item, status\);\n\s+else if \(this\.#pastTtl\(item, now\)\) this\.#expire\(item, status\);\n\s+else items\.push\(\{ \.\.\.item, status \}\);/);
    // D-319, D-403: every item has a TTL: a park whose record cannot give one is not enqueued.
    expect(described).toContain('if (!readable) return { kind: "skip", why: "unreadable" };');
    // D-403: the operator's console prints a queue item's state only in the one set of words for its status.
    const cli = readFileSync(new URL("mediated/src/console-cli.ts", packages), "utf8");
    expect(cli).not.toMatch(/"decision pending"|its remedy is a grant/);
    expect(cli).toContain("displayLine(statusWords(isShownStatus(item[\"status\"]) ? item[\"status\"] : { kind: \"unknown\", why: STATUS_UNKNOWN }))");
    // Every message is sent from those places only, and lists items with the status the plan gave.
    const sends = [...queue.matchAll(/this\.#send\(/g)].map((match) => match.index);
    expect(sends).toHaveLength(3);
    expect(queue.match(/items: \[\{ id: item\.id, reason: item\.reason, informational: false, status \}\]/g) ?? []).toHaveLength(1);
    expect(queue.match(/informational: item\.informational, status: item\.status \}\)/g) ?? []).toHaveLength(1);
    expect(queue).toMatch(/kind: "policy_review", slot: "normal", at: now, items: \[\]/);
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
      // D-456: a member made async keeps its name after the `async` keyword.
      const start = runner.search(new RegExp(`\\n  (?:async )?${name.replace(/[#$]/g, "\\$&")}\\(`));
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

