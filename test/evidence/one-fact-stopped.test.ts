import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Operator rulings D-412 and D-413 (from D-411): every fact is decided by exactly one function; a second computation of
 * the same fact is a defect even if it agrees today. This test proves it for one fact: whether a task's session is
 * stopped for good, and why. Its rule is `stopOf` (`packages/enforcement/src/session-layer.ts`): the session's own stop,
 * else the first journal-wide stop made after it was named, and every session when the journal's own record does not
 * verify. The sources of every package are read, so a second computation written anywhere fails the build.
 */

const ROOT = new URL("../../packages/", import.meta.url).pathname;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name === "dist" || name === "test" ? [] : sources(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

/** Each source file's code, without its comment lines, by its path from `packages/`. */
const code = new Map(
  sources(ROOT).map((path) => [
    relative(ROOT, path),
    readFileSync(path, "utf8")
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*\*)/.test(line))
      .join("\n"),
  ]),
);

/** Every file (by its path) whose code matches `pattern`, with how often. */
function uses(pattern: RegExp): Record<string, number> {
  const found: Record<string, number> = {};
  for (const [file, text] of code) {
    const count = text.match(new RegExp(pattern.source, "g"))?.length ?? 0;
    if (count > 0) found[file] = count;
  }
  return found;
}

describe("D-412, D-413: whether a task is stopped for good is decided by one function", () => {
  // proves D-412, D-413, D-419: the combination of a session's own stop with the journal-wide stops is made in `stopOf`
  // alone, once; `journalWideStop` (the journal-wide half) is called nowhere else; `stopOf` is called only by the layer's
  // `stopFor`, and every reader that judges or shows a task's stop asks `stopFor` (through a session's `stopped`, or
  // directly): the gate of every call, the layer's stop of every session, the own loop, and the console's plan and list
  it("combines a task's own stop with journal-wide stops in stopOf alone, once, and every reader asks it", () => {
    const layer = code.get("enforcement/src/session-layer.ts") ?? "";
    const rule = layer.slice(layer.indexOf("export function stopOf("), layer.indexOf("\n}\n", layer.indexOf("export function stopOf(")));
    // D-428: its inputs are the session's own stop, the journal-wide stops, and what the layer found damaged while a
    // service ran (the journal's own record, a session's own record, an observation that could not be kept).
    expect(rule).toContain("if (own !== null) return own;");
    expect(rule).toContain('if (wide === null || damage.journal) return "journal_record_unverifiable";');
    expect(rule).toContain('if (damage.halted) return "runner_record_unverifiable";');
    expect(rule).toContain('if (damage.records.has(recordId)) return "record_unverifiable";');
    expect(rule).toContain("return journalWideStop(wide, recordId);");
    expect(uses(/journalWideStop\(/)).toEqual({ "enforcement/src/session-layer.ts": 2 });
    expect(layer).toMatch(/export function journalWideStop\(/);
    // D-419: `stopOf` is defined once and called once, in `stopFor`; a start's replay holds the record's own stop only.
    expect(uses(/(?<![#\w])stopOf\(/)).toEqual({ "enforcement/src/session-layer.ts": 2 });
    expect(layer).toContain("return stopOf(own, wide, id, { records: this.#damaged, journal: this.#journalDamaged, halted: this.#halted });");
    expect(layer).toMatch(/export function recoveredRecord\(id: string, entries: readonly RecoveredEntry\[\]\): RecoveredRecord \{\n\s+const replay = replaySession\(entries\);/);
    // Every caller of `stopFor`: a session's `stopped`, the layer's stop of every session, and the console's plan and list.
    expect(uses(/\.stopFor\(/)).toEqual({ "enforcement/src/journal-read.ts": 2, "enforcement/src/session-layer.ts": 2 });
    expect(layer).toContain("return this.#layer.stopFor(this.id, this.#stopped);");
    expect(layer).toContain("return session === undefined ? this.stopFor(id, this.#recovered.get(id)?.replay.stop ?? null) : session.stopped;");
    // No reader combines a stop twice: nothing already decided by the rule is passed to it again.
    expect(uses(/stopFor\([^)]*\.stopped\b/)).toEqual({});
    // The layer's stop of every session decides who is already stopped by the rule, before the stop is journalled.
    expect(layer).toMatch(/const open = \[\.\.\.this\.#known\]\.sort\(\)\.filter\(\(id\) => this\.#stoppable\(id\)\);\n(\s+\/\/.*\n)*\s+if \(this\.#ownReading\(\) !== null && this\.#lastNamed > this\.#lastJournalStop\)/);
    // No reader decides a stop from a record's replay alone.
    expect(uses(/replay\.stop !== null|replay\.stop === null|\.stop !== null \?/)).toEqual({});
  });

  // proves D-418, D-419 (operator rulings on D-417): no read of a session's stop is made outside `stopFor`, in any mode.
  // A session's own stop (`GovernedSession.#stopped`) is read only as `stopFor`'s argument and by THE fold of its own
  // entries; a replay's own stop only as `stopFor`'s argument, or to rebuild a session's own stop from it; the plan's
  // facts only through `stopFor`
  it("reads a session's own stop nowhere but as stopFor's argument, in every mode", () => {
    // `GovernedSession.#stopped`: in the layer alone. With its declaration, its writes, `stopFor`'s argument and THE
    // fold's argument taken out, nothing of it is left: no other read of it exists.
    const owners = uses(/#stopped\b/);
    expect(Object.keys(owners)).toEqual(["enforcement/src/session-layer.ts"]);
    const layer = code.get("enforcement/src/session-layer.ts") ?? "";
    expect(layer.match(/this\.#stopped = /g)?.length).toBe(3);
    const rest = layer
      .replace("#stopped: string | null = null;", "")
      .replace("this.#layer.stopFor(this.id, this.#stopped)", "")
      .replace("ownStopStep(this.#stopped, entry, payload)", "")
      .replaceAll("this.#stopped = ", "");
    expect(rest).not.toMatch(/#stopped\b/);
    // A replay's own stop: as `stopFor`'s argument, or to rebuild a rebuilt session's own stop, and nowhere else.
    expect(uses(/replay\.stop\b/)).toEqual({ "enforcement/src/journal-read.ts": 1, "enforcement/src/session-layer.ts": 2 });
    expect(code.get("enforcement/src/journal-read.ts")).toContain("stopped: this.#layer.stopFor(record, replay.stop) !== null,");
    expect(layer).toContain("session.restoreStop(record.replay.stop);");
    expect(uses(/\bstop\b[^}\n]*\}\s*=\s*[\w.]*replay|\)\.stop\b/)).toEqual({});
    // The plan's facts: their own stop reaches the plan only through `stopFor`; the runner's plan asks a session's
    // `stopped`; a record that does not verify has no stop to read.
    expect(uses(/facts\.stopped_for_good/)).toEqual({ "enforcement/src/journal-read.ts": 1, "enforcement/src/plan.ts": 6 });
    expect(code.get("enforcement/src/journal-read.ts")).toContain("return planResume({ ...facts, stopped_for_good: layer.stopFor(record, facts.stopped_for_good) });");
    expect(uses(/planResume\(/)).toEqual({ "enforcement/src/journal-read.ts": 2, "enforcement/src/plan.ts": 1, "runner/src/runner.ts": 2 });
    expect(code.get("enforcement/src/journal-read.ts")).toContain("if (entries === null) return planResume(resumeFactsOf([], false, now));");
    const runner = code.get("runner/src/runner.ts") ?? "";
    expect(runner.match(/stopped_for_good: [^,]+,/g)).toEqual(["stopped_for_good: null,", "stopped_for_good: this.#stopOf(replayed),"]);
    expect(runner).toMatch(/#stopOf\(run: TaskRun\): string \| null \{\n(\s+\/\/.*\n)*\s+return run\.session\.stopped;\n\s+\}/);
  });

  // proves D-419 (D-413): a record's own stop is folded from its entries by one function, `ownStopStep`, everywhere it is
  // rebuilt: THE replay, the plan's facts and a session rebuilt entry by entry (the own loop)
  it("folds a record's own stop by ownStopStep alone", () => {
    expect(uses(/ownStopStep\(/)).toEqual({ "enforcement/src/replay.ts": 2, "enforcement/src/plan.ts": 1, "enforcement/src/session-layer.ts": 1 });
    // What a `sessionEnd` says of a stop for good is read in the fold alone.
    expect(uses(/\.stop === true|\.stop &&|&& \w+\.stop\b/)).toEqual({ "enforcement/src/replay.ts": 1 });
    expect(code.get("enforcement/src/replay.ts")).toContain("return end?.stop === true ? end.reason : null;");
    expect(code.get("runner/src/runner.ts")).toContain("run.session.noteEntry(entry, payload);");
    expect(uses(/restoreStop\(/)).toEqual({ "enforcement/src/session-layer.ts": 2 });
  });

  // proves D-413, D-423 (round 13 of PR #79): a session's stop is journalled only after THE rule found it not stopped:
  // every write of one (the layer's stop of a session, in memory or not, and a session's own stop when its anchor
  // fails) is reached only through a check of the rule, so a session already stopped is never stopped again
  it("journals a stop only for a session THE rule says is not stopped", () => {
    const layer = code.get("enforcement/src/session-layer.ts") ?? "";
    // The layer's two stops of sessions: of every session, and of each session whose own record could not be anchored.
    // D-435: and a phone "decline", through the same decision (`#stoppable`).
    expect(layer.match(/this\.#stopSession\(/g)?.length).toBe(4);
    expect(layer).toContain('if (!this.#stoppable(id)) return false;\n    this.#stopSession(id, "declined", { actor, detail });');
    expect(layer).toContain("for (const id of open) this.#stopSession(id, reason);");
    expect(layer).toContain('else for (const id of [...failed].sort().filter((id) => this.#stoppable(id))) this.#stopSession(id, "anchor_unavailable");');
    // D-424: which records a stop reaches is decided by one function, `#stoppable` (an admitted session the rule says
    // is not stopped), which both stops of sessions ask; nothing else filters them.
    // D-426: and never a record that does not verify; a session's own failed anchor asks the same function.
    expect(layer).toContain("return this.admitted(id) && this.#stopNow(id) === null && this.#verify(id).ok;");
    expect(layer.match(/this\.#stoppable\(/g)?.length).toBe(4);
    expect(layer).toContain("if (this.#stoppable(id)) this.#stopSession(id, reason);");
    expect(layer).toContain('this.#layer.stopIfOpen(this.id, "anchor_unavailable");');
    expect(layer.match(/this\.#stopNow\(/g)?.length).toBe(1);
    // A session in memory is stopped by `#stopSession` alone (its own failed anchor asks the layer, D-426).
    expect(uses(/(?<![\w#])(session|this)\.stop\(/)).toEqual({ "enforcement/src/session-layer.ts": 1 });
    expect(layer).toMatch(/#stopSession\(id: string, reason: string, by: StopBy = ANCHORING_STOP\): void \{\n\s+const session = this\.#sessions\.get\(id\);\n\s+if \(session !== undefined\) \{\n\s+session\.stop\(reason, by\);/);
    // D-425: the journal-wide stop is never written into a journal's own record that does not verify.
    expect(layer).toMatch(/if \(this\.#ownReading\(\) !== null && this\.#lastNamed > this\.#lastJournalStop\) this\.#lastJournalStop = this\.#write\(this\.#indexId,/);
    expect(layer.match(/type: "journal_stopped"/g)?.length).toBe(1);
    // The `stopped` note itself is written by those two alone.
    expect(uses(/type: "stopped"/)).toEqual({ "enforcement/src/session-layer.ts": 2 });
  });

  // proves D-418 (operator ruling on D-417): the gate of every call, in every mode, is THE rule. A hook or gateway call
  // starts only through `beginCall`, which anchors only a session `stopped` (THE rule) says may go on, and a call it
  // refuses is answered with the one text for it; the own loop's every run path asks the plan, which asks `stopped`
  it("gates every call by THE rule in hook, gateway and own-loop mode", () => {
    const layer = code.get("enforcement/src/session-layer.ts") ?? "";
    expect(layer).toMatch(/async anchor\(dataClass: DataClass, options: \{ readonly force\?: boolean \} = \{\}\): Promise<boolean> \{\n\s+if \(this\.stopped !== null\) return false;/);
    expect(layer).toMatch(/async beginCall\(dataClass: DataClass, actor: string, detail: Record<string, unknown>\): Promise<CallStart> \{\n(\s+\/\/.*\n)*\s+if \(!\(await this\.anchor\(dataClass\)\)\) return \{ ok: false, reason: "stopped", stop: this\.stopped \?\? "anchor_unavailable" \};/);
    expect(uses(/\.beginCall\(/)).toEqual({ "mediated/src/session.ts": 1, "mediated/src/gateway.ts": 1 });
    for (const file of ["mediated/src/session.ts", "mediated/src/gateway.ts"]) {
      const mode = code.get(file) ?? "";
      expect(mode, file).toMatch(/if \(!started\.ok && started\.reason === "stopped"\) \{\n\s+this\.#stopForGood\((session, )?started\.stop\);\n\s+return (deny|denied)\(stoppedCallText\(started\.stop\)\);/);
      // The admission's first anchor, refused, says why by THE rule.
      expect(mode, file).toMatch(/const stop = (governed|this\.#session)\.stopped \?\? "anchor_unavailable";/);
    }
    // The own loop: the gate before the loop, the provider call and each call asks the plan, whose stop is `stopped`.
    expect(code.get("runner/src/runner.ts")).toMatch(/#requireCanRun\(/);
  });
});

describe("D-428: a record found damaged while the service runs is a fact the layer keeps, decided in one place", () => {
  // proves D-413, D-428 (operator ruling on D-427): the layer checks whether a record verifies, while it runs, by one
  // function (`#verify`), and every append goes through one (`#appendTo`); a failure of either is observed once, by one
  // function (`#observeDamage`), the only code that changes what THE rule reads of it
  it("verifies, observes and keeps damage in one place each", () => {
    const layer = code.get("enforcement/src/session-layer.ts") ?? "";
    // Outside the start (and its repair of a torn final write), every check of a record is `#verify`.
    const run = layer.slice(layer.indexOf("  #ownReading(): JournalWide | null {"));
    expect(run.match(/verifyTrajectory\(/g)?.length).toBe(1);
    expect(run).toContain("const verdict = verifyTrajectory(this.#journal.root, id);\n    if (!verdict.ok) this.#observeDamage(id);");
    expect(run.match(/this\.#journal\.append\(/g)?.length).toBe(1);
    expect(run).toMatch(/return this\.#journal\.append\(id, draft, bytes\);\n\s+\} catch \(error: unknown\) \{\n\s+if \(error instanceof JournalIntegrityError\) this\.#observeDamage\(id\);/);
    // What THE rule reads of damage is changed by `#observeDamage` alone (and read back at a start).
    expect(layer.match(/this\.#damaged\.add\(/g)?.length).toBe(2);
    expect(layer.match(/this\.#journalDamaged = /g)?.length).toBe(1);
    expect(layer.match(/this\.#halted = /g)?.length).toBe(2);
    const observe = layer.slice(layer.indexOf("  #observeDamage(id: string): void {"), layer.indexOf("\n  }\n", layer.indexOf("  #observeDamage(id: string): void {")));
    expect(observe.match(/this\.#damaged\.add\(|this\.#journalDamaged = |this\.#halted = /g)?.length).toBe(4);
    // Its note in the runner's own record is read by one function, at a start and by every reader that reads past it.
    expect(uses(/damageNoteStops\(/)).toEqual({ "enforcement/src/session-layer.ts": 3 });
    expect(uses(/layerNote\(/)).toEqual({ "enforcement/src/session-layer.ts": 2, "runner/src/runner.ts": 2 });
    // D-432 (round 18, F1): a journal's own record that cannot be read at all is observed as one that does not verify.
    // D-433: unless this layer has neither read nor written it (a fresh journal's, not created yet).
    expect(layer).toMatch(/file = statSync\(entriesFile\(this\.#journal\.root, this\.#indexId\)\);\n\s+\} catch \{\n\s+if \(!this\.#written\.has\(this\.#indexId\)\) return \{ named: new Map\(\), stops: \[\] \};\n\s+this\.#observeDamage\(this\.#indexId\);\n\s+return null;/);
    // D-432 (round 18, F2): the own loop asks the layer's one check and one memory, and keeps none of its own.
    expect(uses(/\.recordVerifies\(/)).toEqual({ "runner/src/runner.ts": 2 });
    expect(uses(/\.foundDamaged\(/)).toEqual({ "runner/src/runner.ts": 1 });
    expect(uses(/\.observeRecordedDamage\(/)).toEqual({ "runner/src/runner.ts": 1 });
    expect(code.get("runner/src/runner.ts")).not.toMatch(/#unverifiable\b/);
    // A mode's denial note, or the gateway's failure note, is skipped only when the record does not verify; any other
    // failure to journal goes on and ends the service (D-425, D-428).
    for (const file of ["mediated/src/session.ts", "mediated/src/gateway.ts"]) {
      const mode = code.get(file) ?? "";
      expect(mode.match(/catch \(\w+: unknown\) \{\n\s+if \(!\(\w+ instanceof JournalIntegrityError\)\) throw \w+;\n\s+\}/g)?.length, file).toBe(file.endsWith("gateway.ts") ? 2 : 1);
      expect(mode, file).not.toMatch(/catch \{\n\s*\}/);
    }
  });
});
