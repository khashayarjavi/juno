import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Operator ruling D-364 (from D-363), its structural half: the running task keeps no state of its own. Every change to a
 * held task's state is made in one place, `#reduce`, which applies one journal entry; the running loop changes it only
 * by writing entries, which the journal hands to `#reduce` as they are written. The runner's source is read, as D-342's
 * test does, so a state change written anywhere else fails the build.
 */

const runner = readFileSync(new URL("../../packages/runner/src/runner.ts", import.meta.url), "utf8");

/** Anything that changes a held task's state: an assignment to one of its fields, a change to one of its collections, or a change to its session's spend, clock, rejection count, anchoring or stop. */
const MUTATION =
  /\brun\.(task|waiver|steers|turns|pinFiles|lastResultSeq|closing|park|context|checkpoints|executingActors|session)\s*(=[^=]|\+=|-=|\+\+|--)|\.(context|steers)\.(push|splice|pop|shift|unshift|length\s*=)|\bexecutingActors\.(add|delete|clear)\(|\bcheckpoints\.(set|delete|clear)\(|\.session\.(charge|setSpent|startClock|stopClock|clearRejections|noteRejection|reject|setRejections|noteAnchoring|restoreStop)\(/;

/** The body of the class member whose declaration starts with `head`, up to its closing brace at member indentation. */
function member(head: string): { readonly start: number; readonly end: number; readonly text: string } {
  // D-456: a member made async keeps its head after the `async` keyword.
  const plain = runner.indexOf(`\n  ${head}`);
  const start = plain > -1 ? plain : runner.indexOf(`\n  async ${head}`);
  expect(start, head).toBeGreaterThan(-1);
  const end = runner.indexOf("\n  }\n", start);
  expect(end, head).toBeGreaterThan(start);
  return { start, end, text: runner.slice(start, end) };
}

describe("D-364: the running task's state changes only by the replay of a journal entry", () => {
  // proves D-364: the pattern catches each kind of state change it is meant to (a planted change of each), so the test
  // below cannot pass vacuously
  it("recognises every kind of state change", () => {
    for (const planted of [
      "run.task = TaskSchema.parse({ ...run.task, grants });",
      "run.waiver = undefined;",
      "run.steers.splice(index, 1);",
      "run.context.push(item);",
      "run.turns += 1;",
      "run.executingActors.add(provider.profile.model);",
      "run.checkpoints.set(root, checkpoint);",
      "run.lastResultSeq = seq;",
      "run.closing = true;",
      "run.pinFiles = { files, data_class };",
      "run.session.charge({ turns: 1 });",
      "run.session.startClock();",
      "run.session.clearRejections();",
      "run.session.reject(mark, park);",
    ]) {
      expect(MUTATION.test(planted), planted).toBe(true);
    }
    // Reading the state is not changing it.
    for (const read of ["run.task.state === \"parked\"", "run.steers.some((p) => p.seq > 1)", "run.session.spent()", "run.session.atRejectionLimit((marks) => park(marks))"]) {
      expect(MUTATION.test(read), read).toBe(false);
    }
  });

  // proves D-364: in the runner's source, every state change of a held task is inside `#reduce` (the one replay of one
  // entry) or `#initialRun` (the task as its admission entry records it); none is anywhere else
  it("changes a held task's state only in #reduce", () => {
    const reduce = member("#reduce(run: TaskRun, entry: TrajectoryEntry, payload: unknown): void {");
    const initial = member("#initialRun(");
    const lines = runner.split("\n");
    let offset = 0;
    const outside: string[] = [];
    for (const [index, line] of lines.entries()) {
      const at = offset;
      offset += line.length + 1;
      const trimmed = line.trim();
      if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;
      if (!MUTATION.test(line)) continue;
      const inside = (at >= reduce.start && at < reduce.end) || (at >= initial.start && at < initial.end);
      if (!inside) outside.push(`${String(index + 1)}: ${trimmed}`);
    }
    expect(outside, "a state change outside the replay").toEqual([]);
    // Not vacuous: the replay itself makes them.
    expect(reduce.text.split("\n").filter((line) => MUTATION.test(line)).length).toBeGreaterThanOrEqual(20);
  });

  // proves D-364: the replay is applied to every entry written to a held task, whoever writes it, and the rebuild, the
  // fresh replay and admission all start a task the same way and replay it by the same function
  it("applies the one replay live, on a rebuild and on a fresh replay", () => {
    expect(runner).toMatch(/this\.#unobserve = this\.#layer\.observeEntries\(\(entry, bytes\) => this\.#observe\(entry, bytes\)\);/);
    expect(member("#observe(").text).toContain("this.#reduce(run, entry,");
    expect(member("#replay(").text).toContain("this.#reduce(run, entry,");
    expect(member("#load(").text).toContain("this.#replay(id, entries,");
    expect(member("replayState(").text).toContain("this.#replay(id, entries,");
    expect(member("admit(").text).toContain("this.#initialRun(");
    // A task held is made in one place: no TaskRun literal outside #initialRun.
    expect(runner.match(/executingActors: new Set\(/g) ?? []).toHaveLength(1);
    expect(member("#initialRun(").text).toContain("executingActors: new Set(");
    // `#reduce` is called from nowhere else.
    expect(runner.match(/this\.#reduce\(/g) ?? []).toHaveLength(2);
  });

  // proves D-364, D-369 (round 6 of PR #79): the session a rebuild or a fresh replay starts from holds nothing of the
  // task: the layer's `restore` and `detachedSession` only construct it (and `restore` registers it); everything the
  // session holds of the task (spend, rejections, anchoring, a stop for good) is derived by `#reduce`, and a stop for
  // good by the layer's own rule for it (`sessionEnd`), so the layer and the own loop cannot judge one differently
  it("starts every rebuilt session empty, and judges a stop for good by the layer's one rule", () => {
    const layer = readFileSync(new URL("../../packages/enforcement/src/session-layer.ts", import.meta.url), "utf8");
    const body = (head: string): string => {
      const start = layer.indexOf(`\n  ${head}`);
      expect(start, head).toBeGreaterThan(-1);
      return layer.slice(start, layer.indexOf("\n  }\n", start));
    };
    for (const head of ["restore(taskId: string,", "detachedSession(taskId: string,"]) {
      const text = body(head);
      expect(text, head).toContain("new GovernedSession(");
      expect(text, head).not.toMatch(/restoreStop|noteAnchoring|setSpent|setRejections|#recovered|#noted|#stoppedIn|\.stopped\b|anchoringNoted|record\(|append\(/);
    }
    // The own loop's rebuild and fresh replay start from exactly these.
    expect(member("#load(").text).toContain("this.#layer.restore(id,");
    expect(member("replayState(").text).toContain("this.#layer.detachedSession(id,");
    // A stop for good, in the replay, only by the layer's rule: D-419, THE fold of a record's own stop (`ownStopStep`,
    // through the session's `noteEntry`); the runner restores no stop of its own.
    const reduce = member("#reduce(run: TaskRun, entry: TrajectoryEntry, payload: unknown): void {").text;
    expect(reduce).toContain("run.session.noteEntry(entry, payload);");
    expect(runner.match(/noteEntry\(/g) ?? []).toHaveLength(1);
    expect(runner.match(/restoreStop\(/g) ?? []).toHaveLength(0);
    // D-373, D-410 (round 11's make verify of PR #79): a task's state is the replay of its own entries plus every
    // journal-wide entry that applies to it. A journal-wide fact is never held in a task's state: its stop for good is
    // read in one place, `#stopOf`: its own (the replay's), else what the journal says now, by the layer's one rule
    // (`journalWideStop`), or every task stopped when the journal's own record does not verify (§3.4.5). No other runner
    // code reads a journal-wide fact, and the plan and both snapshots (the live task's and its replay's) read the stop
    // only through it, so a held task and its replay can never differ by a journal-wide fact, whenever it arrives.
    const stopOf = member("#stopOf(run: TaskRun): string | null {").text;
    // D-412, D-413, D-419: by the layer's one rule (`stopFor` → `stopOf`, which the session's `stopped` asks), from the
    // stop the replay of its own entries derived, combined once.
    expect(stopOf).toContain("return run.session.stopped;");
    expect(runner.match(/journalWide\(|journalWideStop\(|journalWideOf\(|journalRecord\b|stopFor\(/g) ?? []).toEqual([]);
    expect(runner.match(/this\.#stopOf\(/g) ?? []).toHaveLength(3);
    expect(member("#plan(id: string, fresh = true): ResumePlan {").text).toContain("stopped_for_good: this.#stopOf(replayed),");
    expect(member("derivedState(id: string, at?: number)").text).toContain("snapshotOf(run, this.#stopOf(run), at)");
    expect(member("replayState(id: string, at?: number)").text).toContain("snapshotOf(run, this.#stopOf(run), at)");
    // D-408 (round 9 of PR #79, note a): the only other records the runner reads are its own record (the tasks whose
    // journal is recorded broken, D-056) and the registry's quarantines (D-064): each read once, at the runner's start,
    // for every task alike, so a restarted runner and one that never stopped read them the same. Neither is a fact a
    // replay of a task derives: a task recorded broken has no record that replays (§3.4.5).
    expect(runner.match(/readTrajectory\(this\.#layer\.root, [A-Z_]+\)/g) ?? []).toEqual(["readTrajectory(this.#layer.root, RUNNER_RECORD)", "readTrajectory(this.#layer.root, REGISTRY_RECORD)"]);
    expect(member("#rebuildRunnerRecord(").text).toContain("readTrajectory(this.#layer.root, RUNNER_RECORD)");
    expect(member("#reapplyQuarantines(").text).toContain("readTrajectory(this.#layer.root, REGISTRY_RECORD)");
    expect(runner.match(/this\.#rebuildRunnerRecord\(\)|this\.#reapplyQuarantines\(\)/g) ?? []).toHaveLength(2);
    expect(runner).not.toMatch(/journalRecords\(|verifiedRecord\(/);
  });

  // proves D-370 (round 7 of PR #79): a held task's time limit runs from the admission time its journal records, and from
  // nothing else: admission opens the session at the very time it journals, and the one start of every replay refuses a
  // session timed otherwise, whoever opened it
  it("times every held task from the admission time its journal records", () => {
    const admit = member("admit(input: unknown,").text;
    expect(admit).toContain("const now = this.#clock();");
    expect(admit).toContain("admitted_at: now.toISOString(),");
    expect(admit).toContain("admittedAt: now.getTime(),");
    expect(member("#initialRun(").text).toMatch(/if \(opened\.admittedAt !== Date\.parse\(record\.admitted_at\)\) throw new RunnerError\(/);
    // The rebuild and the fresh replay open theirs from the journal's admission time too.
    for (const head of ["#load(", "replayState("]) expect(member(head).text, head).toContain("admittedAt: Date.parse(record.admitted_at)");
  });
});
