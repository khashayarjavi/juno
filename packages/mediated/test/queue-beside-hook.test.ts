import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DecisionQueue, GrantStore, HostPathResolver, type Notifier, type SessionLayer, Workspace, execFileScript, queueRecordId } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/index.js";
import { TEST_ANCHOR } from "../../enforcement/test/index.js";
import { readPayload, readTrajectory } from "../../journal/src/index.js";
import { systemFilesystemIo } from "../src/filesystem.js";
import { JournalWatch } from "../../../test/support/events.js";
import { runHookClient } from "../src/hook-client.js";
import { HookService } from "../src/hook-service.js";
import { MediatedSessions, PathMap } from "../src/session.js";

/**
 * D-323 (operator ruling): the decision queue never sits on the hook service's request path. Through the real hook
 * service on its socket: while a queue step reads a large journal, a step stalls, or a step fails, Claude Code's calls
 * are answered in their normal time, and the stall or failure is journalled.
 */

const NOTE = { actor: "juno.test" };
const CLS = { sensitivity: "internal", integrity: "derived" } as const;
const DAY = 24 * 60 * 60 * 1000;

let dir: string;
let layer: SessionLayer;
let service: HookService;
let socket: string;
let calls = 0;

/** A journal on a memory file system when there is one, so a large one is built within the test's limit. */
function base(): string {
  return existsSync("/dev/shm") ? "/dev/shm" : tmpdir();
}

beforeEach(async () => {
  dir = mkdtempSync(join(base(), "juno-qh-"));
  mkdirSync(join(dir, "work"));
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  socket = join(dir, "sock", "hook.sock");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [join(dir, "work")], state: [{ what: "the hook socket", path: socket, kind: "socket" }] });
  const sessions = new MediatedSessions({ layer, grants: new GrantStore(TEST_ANCHOR), paths: new PathMap([join(dir, "work")]), resolver: new HostPathResolver(join(dir, "work")), view: new Workspace(execFileScript(process.execPath, []), "/work", join(dir, "work")), filesystem: systemFilesystemIo() });
  service = new HookService(sessions);
  await service.listen(socket);
});

afterEach(async () => {
  await service.close();
  layer.releaseLock();
  rmSync(dir, { recursive: true, force: true });
});

/** One Claude Code call (its session is not admitted, so it is denied): answers how long the answer took, in ms. */
async function call(): Promise<number> {
  calls += 1;
  const started = performance.now();
  const answer = await runHookClient(JSON.stringify({ session_id: "00000000-0000-4000-8000-000000000000", hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: join(dir, "work", "x") }, tool_use_id: `toolu_${String(calls)}`, cwd: join(dir, "work") }), socket);
  expect(JSON.parse(answer.stdout)).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
  return performance.now() - started;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** `records` admitted own-loop records of `perRecord` entries; one irreversible park in the first, due at once. */
function fill(records: number, perRecord: number): void {
  for (let r = 0; r < records; r += 1) {
    const id = `task-${String(r)}`;
    layer.append(id, "note", { sensitivity: "internal", integrity: "operator" }, { type: "admission", outcome: "admitted", admitted_at: new Date().toISOString(), task: { ttl: 7 * DAY, budget: { turns: 100 } } }, NOTE);
    for (let e = 1; e < perRecord; e += 1) layer.append(id, "note", CLS, { type: "context", n: e }, NOTE);
  }
  layer.append("task-0", "park", CLS, { reason: "awaiting_grant" }, NOTE);
}

function queueNotes(): Record<string, unknown>[] {
  return readTrajectory(layer.root, queueRecordId(layer)).map((entry) => {
    const blob = readPayload(layer.root, entry.payload_ref);
    return blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {};
  });
}

const quiet: Notifier = { send: () => undefined };

describe("D-323: the queue beside the hook service", () => {
  // proves D-323: while a step reads a large journal, the hook answers in its normal time, measured against the same
  // calls with no step running
  it("answers calls in their normal time while a step reads a large journal", async () => {
    fill(40, 100);
    const baseline: number[] = [];
    for (let i = 0; i < 15; i += 1) baseline.push(await call());
    const queue = new DecisionQueue(layer, { notifier: quiet, sideEffect: () => null, utcOffsetMinutes: 0 });
    let done = false;
    const step = queue.step(() => Date.now()).then(() => {
      done = true;
    });
    const during: number[] = [];
    while (!done && during.length < 200) during.push(await call());
    await step;
    // The step really ran beside the calls: several were answered before it finished.
    expect(during.length).toBeGreaterThanOrEqual(3);
    expect(queue.feedStats).toBeDefined();
    expect(queue.items()).toHaveLength(1);
    const normal = median(baseline);
    expect(median(during)).toBeLessThanOrEqual(3 * normal + 25);
    expect(Math.max(...during)).toBeLessThanOrEqual(Math.max(...baseline) + 250);
    // The hang guard is the measured work (D-471, D-687): writing and flushing the journal of 4,000 entries, on a disk and
    // not in memory, took 21.4 s on GitHub's macOS machine (run 51358272668). Three times that is 64.2 s.
  }, 65_000);

  // proves D-323: a step that stalls (its notifier never answers) never stops the hook from answering, and the stall is
  // journalled; no second step starts while it runs
  it("keeps answering while a step stalls, and journals the stall", async () => {
    fill(2, 3);
    let sends = 0;
    const queue = new DecisionQueue(layer, { notifier: { send: () => {
      sends += 1;
      return new Promise<void>(() => undefined);
    } }, sideEffect: () => null, utcOffsetMinutes: 0 });
    const watch = new JournalWatch(layer);
    const runner = queue.run({ everyMs: 20, stallMs: 100, now: () => Date.now() });
    const baseline: number[] = [];
    for (let i = 0; i < 5; i += 1) baseline.push(await call());
    // D-465: the stall, journalled, is the event waited on (never a span of time); the step stays stalled from then on.
    await watch.note(queueRecordId(layer), "queue_step_stalled");
    watch.close();
    const during: number[] = [];
    for (let i = 0; i < 5; i += 1) during.push(await call());
    await runner.stop();
    expect(sends).toBe(1);
    expect(queueNotes().filter((note) => note["type"] === "queue_step_stalled")).toHaveLength(1);
    expect(Math.max(...during)).toBeLessThanOrEqual(Math.max(...baseline) + 250);
  });

  // proves D-323: a step that fails never stops the hook from answering, and the failure is journalled
  it("keeps answering when a step fails, and journals the failure", async () => {
    fill(2, 3);
    const queue = new DecisionQueue(layer, { notifier: { send: () => Promise.reject(new Error("the notifier is broken")) }, sideEffect: () => null, utcOffsetMinutes: 0 });
    const watch = new JournalWatch(layer);
    const baseline: number[] = [];
    for (let i = 0; i < 5; i += 1) baseline.push(await call());
    const runner = queue.run({ everyMs: 20, stallMs: 1_000, now: () => Date.now() });
    // D-465: a failed step, journalled, is the event waited on (never a span of time).
    await watch.note(queueRecordId(layer), "queue_step_failed");
    watch.close();
    // Answered in their normal time, measured as D-323 says against the same calls before the queue ran (on the same
    // machine, so it holds on a slow one too; D-465), not against a fixed 5 s.
    const during: number[] = [];
    for (let i = 0; i < 5; i += 1) during.push(await call());
    await runner.stop();
    expect(Math.max(...during)).toBeLessThanOrEqual(Math.max(...baseline) + 250);
    expect(queueNotes()).toContainEqual({ type: "queue_step_failed", why: "the notifier is broken" });
  });
});
