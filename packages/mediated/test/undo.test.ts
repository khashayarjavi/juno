import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CheckpointStore, GrantStore, HostPathResolver, HostReadView, SealedWorkspace, checkpointLimits, enforcementDefaults, replaySession } from "../../enforcement/src/index.js";
import type { SealedLauncher, SessionLayer } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, openTestLayer, signed, unsealedLauncher } from "../../enforcement/test/index.js";
import { readPayload, readTrajectory } from "../../journal/src/index.js";
import { platform } from "../../platform/src/index.js";
import { systemFilesystemIo } from "../src/filesystem.js";
import { undoPlan } from "../src/changes.js";
import { type HookDecision, MediatedSessions, PathMap, type SessionRequest } from "../src/session.js";

// Phase 1 Increment 1.7 (layers L1, L8): every write and edit in a reversible workspace has its files kept before it is
// handed out (D-546), and the operator undoes the last change, the last N, or one file's, each undo journalled (D-547).
// The files are kept and put back by the sealed program (here run by this process's node: `unsealedLauncher`), exactly
// as a folder's checkpoint and restore are (D-228).

const PRINCIPAL = "alireza";
const T0 = new Date("2026-12-17T09:00:00.000Z");
const RUN = "run-one";
const ALL = ["cc.read", "cc.write", "cc.edit", "cc.patch"];

let dir: string;
let work: string;
let project: string;
let layer: SessionLayer;
let sessions: MediatedSessions;
let store: CheckpointStore;
let uses = 0;

const sha = (text: string | Buffer): string => createHash("sha256").update(text).digest("hex");

function grant(id: string): Record<string, unknown> {
  return signed({
    id,
    principal: PRINCIPAL,
    capability_selector: { capabilities: ALL },
    resource_scope: [{ kind: "path", prefix: "/work/project" }],
    data_class_bounds: { max_sensitivity: "secret", min_integrity: "untrusted" },
    issuance: "preissued",
    issued_by: PRINCIPAL,
    issued_at: new Date(T0.getTime() - 60_000).toISOString(),
    expires_at: new Date(T0.getTime() + 86_400_000).toISOString(),
    max_invocations: 100,
    attenuation_parent: null,
    revoked_at: null,
  });
}

function request(session: string, overrides: Partial<SessionRequest> = {}): SessionRequest {
  return {
    session_id: session,
    principal: PRINCIPAL,
    attendance: "gated",
    ttl: 3_600_000,
    grants: ["grant-all"],
    budget: { tool_calls: 50, wall_clock_ms: 3_600_000 },
    unmetered_accepted: true,
    provider_clearance: "internal",
    sources: [{ id: "project", selector: { kind: "path", prefix: "/work/project" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }],
    name_map: [],
    reversible_workspaces: ["/work/project"],
    ...overrides,
  };
}

function pre(tool: string, input: Record<string, unknown>, session = RUN): Record<string, unknown> {
  uses += 1;
  return { session_id: session, hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: `toolu_${String(uses)}`, cwd: project };
}

/** Asks; when JUNO did not deny, does what the harness would (`effect`), then reports the result. */
async function call(tool: string, input: Record<string, unknown>, effect: () => void, session = RUN): Promise<HookDecision> {
  const asked = pre(tool, input, session);
  const decision = await sessions.preToolUse(asked);
  if (decision.decision === "deny") return decision;
  effect();
  expect(await sessions.postToolUse({ ...asked, hook_event_name: "PostToolUse", tool_response: { ok: true } })).toEqual({ recorded: true });
  return decision;
}

const notes = (session = RUN): Record<string, unknown>[] =>
  readTrajectory(layer.root, `session-${session}`)
    .filter((entry) => entry.kind === "note")
    .map((entry) => {
      const blob = readPayload(layer.root, entry.payload_ref);
      return blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {};
    });
const ofType = (type: string, session = RUN) => notes(session).filter((note) => note["type"] === type);
const file = (name: string): string => readFileSync(join(project, name), "utf8");

function open(launcher: SealedLauncher = unsealedLauncher): MediatedSessions {
  return new MediatedSessions({
    layer,
    grants: (() => {
      const grants = new GrantStore(TEST_ANCHOR);
      grants.add(grant("grant-all"));
      return grants;
    })(),
    paths: new PathMap(work),
    resolver: new HostPathResolver(work),
    view: new HostReadView(work),
    filesystem: systemFilesystemIo(),
    clock: () => T0,
    checkpoints: { workspace: new SealedWorkspace(work, launcher), store },
  });
}

const openLayer = (): Promise<SessionLayer> => openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the checkpoint store", path: join(dir, "checkpoints"), kind: "dir" }], clock: () => T0 });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-undo-"));
  work = join(dir, "work");
  project = join(work, "project");
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "notes.txt"), "alpha\nbeta\n");
  writeFileSync(join(project, "src", "app.ts"), "export const a = 1;\n");
  layer = await openLayer();
  store = new CheckpointStore(join(dir, "checkpoints"));
  sessions = open();
  expect(await sessions.admit(request(RUN))).toMatchObject({ admitted: true });
});

afterEach(() => {
  sessions.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 1.7: writes and edits are kept before they run (D-546)", () => {
  // proves plan item 1 (D-546): before an Edit or a Write is handed out, every file it may change is kept as it is now,
  // its bytes in the checkpoint store, and the change is journalled before the call's authorization
  it("keeps an edited file's bytes, and a new file as absent, before each call is handed out", async () => {
    await call("Edit", { file_path: join(project, "notes.txt"), old_string: "alpha", new_string: "ALPHA" }, () => writeFileSync(join(project, "notes.txt"), "ALPHA\nbeta\n"));
    await call("Write", { file_path: join(project, "src", "new.ts"), content: "export {};\n" }, () => writeFileSync(join(project, "src", "new.ts"), "export {};\n"));
    const changes = ofType("change");
    expect(changes).toEqual([
      expect.objectContaining({ tool: "Edit", files: [{ root: "/work/project", path: "/work/project/notes.txt", before: sha("alpha\nbeta\n") }] }),
      expect.objectContaining({ tool: "Write", files: [{ root: "/work/project", path: "/work/project/src/new.ts", before: null }] }),
    ]);
    expect(store.get(sha("alpha\nbeta\n")).toString("utf8")).toBe("alpha\nbeta\n");
    // The change note comes before the call's authorization, so no change is ever handed out unkept.
    const types = notes().map((note) => note["type"]);
    expect(types.indexOf("change")).toBeLessThan(types.indexOf("authorized"));
    expect(sessions.changes([RUN])).toEqual([
      { session: RUN, call_seq: expect.any(Number), tool: "Edit", files: [{ path: "/work/project/notes.txt", undone: false }] },
      { session: RUN, call_seq: expect.any(Number), tool: "Write", files: [{ path: "/work/project/src/new.ts", undone: false }] },
    ]);
  });

  // proves D-546 (fail closed): a change whose files cannot be kept (here a file past the bound, the parameter
  // checkpoint.max_bytes, D-559) is denied, journalled, its locks released, and the journal report counts it denied, not allowed
  it("denies a change whose files cannot be kept, and counts it denied", async () => {
    writeFileSync(join(project, "big.bin"), Buffer.alloc(checkpointLimits(enforcementDefaults()).bytes + 1));
    const decision = await call("Edit", { file_path: join(project, "big.bin"), old_string: "a", new_string: "b" }, () => undefined);
    expect(decision).toMatchObject({ decision: "deny", reason: expect.stringContaining("could not be kept") });
    expect(ofType("change_refused")).toEqual([expect.objectContaining({ tool: "Edit", why: expect.stringContaining("bytes") })]);
    expect(ofType("locks_released")).toHaveLength(1);
    const replayed = replaySession(readTrajectory(layer.root, `session-${RUN}`).map((entry) => {
      const blob = readPayload(layer.root, entry.payload_ref);
      return { entry, payload: blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as unknown) : null };
    }));
    expect(replayed.calls).toMatchObject({ allowed: 0, denied_unkept: 1 });
    // The next call is not blocked by a result JUNO waits for: the denied call is not pending.
    expect(await call("Read", { file_path: join(project, "notes.txt") }, () => undefined)).toEqual({ decision: "none" });
  });
});

describe("Increment 1.7: undo (D-547)", () => {
  async function threeChanges(): Promise<void> {
    await call("Edit", { file_path: join(project, "notes.txt"), old_string: "alpha", new_string: "one" }, () => writeFileSync(join(project, "notes.txt"), "one\nbeta\n"));
    await call("Write", { file_path: join(project, "src", "new.ts"), content: "export {};\n" }, () => writeFileSync(join(project, "src", "new.ts"), "export {};\n"));
    await call("Edit", { file_path: join(project, "notes.txt"), old_string: "one", new_string: "two" }, () => writeFileSync(join(project, "notes.txt"), "two\nbeta\n"));
  }

  // proves plan item 2 (D-547): /undo reverts the last change; the file as it stood is kept in the store, so the undo
  // loses nothing; the undo is journalled with what it put back
  it("undoes the last change, keeping what it replaced", async () => {
    await threeChanges();
    const answer = await sessions.undo([RUN], { count: 1, file: null }, "operator");
    expect(answer).toMatchObject({ outcome: "undone", reason: null, restored: [{ path: "/work/project/notes.txt", to: sha("one\nbeta\n"), replaced: sha("two\nbeta\n") }] });
    expect(file("notes.txt")).toBe("one\nbeta\n");
    expect(store.get(sha("two\nbeta\n")).toString("utf8")).toBe("two\nbeta\n");
    expect(ofType("change_undo")).toEqual([expect.objectContaining({ by: "operator", asked: { count: 1, file: null }, outcome: "undone", parts: [{ call_seq: expect.any(Number), path: "/work/project/notes.txt" }] })]);
    // The next undo goes one further back: the new file is removed.
    expect(await sessions.undo([RUN], { count: 1, file: null }, "operator")).toMatchObject({ outcome: "undone", restored: [{ path: "/work/project/src/new.ts", to: null, replaced: sha("export {};\n") }] });
    expect(existsSync(join(project, "src", "new.ts"))).toBe(false);
  });

  // proves plan item 2 (D-547): the last N changes at once; a file several of them touched goes back to before the oldest
  it("undoes the last N changes", async () => {
    await threeChanges();
    expect(await sessions.undo([RUN], { count: 3, file: null }, "operator")).toMatchObject({ outcome: "undone" });
    expect(file("notes.txt")).toBe("alpha\nbeta\n");
    expect(existsSync(join(project, "src", "new.ts"))).toBe(false);
    expect(sessions.changes([RUN]).every((change) => change.files.every((entry) => entry.undone))).toBe(true);
    expect(await sessions.undo([RUN], { count: 1, file: null }, "operator")).toMatchObject({ outcome: "refused", reason: expect.stringContaining("no change left") });
    // A refusal is journalled too.
    expect(ofType("change_undo").at(-1)).toMatchObject({ outcome: "refused", parts: [] });
  });

  // proves plan item 2 (D-547): one file: only that file's last change is undone, even inside a change that touched two
  it("undoes one file, and only that file", async () => {
    const patch = "*** Begin Patch\n*** Update File: notes.txt\n@@\n-alpha\n+ALPHA\n*** Update File: src/app.ts\n@@\n-export const a = 1;\n+export const a = 2;\n*** End Patch";
    await call("Patch", { patch_text: patch }, () => {
      writeFileSync(join(project, "notes.txt"), "ALPHA\nbeta\n");
      writeFileSync(join(project, "src", "app.ts"), "export const a = 2;\n");
    });
    expect(ofType("change")[0]).toMatchObject({ files: [{ path: "/work/project/notes.txt" }, { path: "/work/project/src/app.ts" }] });
    expect(await sessions.undo([RUN], { count: 1, file: "/work/project/src/app.ts" }, "operator")).toMatchObject({ outcome: "undone", restored: [{ path: "/work/project/src/app.ts" }] });
    expect(file("src/app.ts")).toBe("export const a = 1;\n");
    expect(file("notes.txt")).toBe("ALPHA\nbeta\n");
    // The rest of that change is still the last change.
    expect(await sessions.undo([RUN], { count: 1, file: null }, "operator")).toMatchObject({ outcome: "undone", restored: [{ path: "/work/project/notes.txt" }] });
    expect(file("notes.txt")).toBe("alpha\nbeta\n");
    expect(await sessions.undo([RUN], { count: 1, file: "/work/project/src/app.ts" }, "operator")).toMatchObject({ outcome: "refused", reason: expect.stringContaining("no change to /work/project/src/app.ts") });
  });

  // proves D-547 (fail closed): while a call's result has not arrived a change may still be running: the undo is
  // refused and nothing changes
  it("refuses while a call has not reported its result", async () => {
    await threeChanges();
    expect(await sessions.preToolUse(pre("Edit", { file_path: join(project, "notes.txt"), old_string: "two", new_string: "three" }))).toEqual({ decision: "none" });
    expect(await sessions.undo([RUN], { count: 1, file: null }, "operator")).toMatchObject({ outcome: "refused", reason: expect.stringContaining("has not reported its result") });
    expect(file("notes.txt")).toBe("two\nbeta\n");
  });

  // proves D-547 with D-228: an undo never follows a link the agent put where a kept file was; it is refused, and the
  // link's target is untouched
  it("refuses to put a file back through a link", async () => {
    await threeChanges();
    const outside = join(dir, "outside.txt");
    writeFileSync(outside, "outside\n");
    rmSync(join(project, "notes.txt"));
    (await import("node:fs")).symlinkSync(outside, join(project, "notes.txt"));
    expect(await sessions.undo([RUN], { count: 1, file: null }, "operator")).toMatchObject({ outcome: "refused", reason: expect.stringContaining("symbolic link") });
    expect(readFileSync(outside, "utf8")).toBe("outside\n");
  });

  // proves P3A-R4 (D-685): a file the operator changed after JUNO did is never put back unasked: the undo is refused,
  // names the file and the lines that differ, and changes nothing; his own yes undoes it, and what he wrote is kept
  it("never takes away what the operator changed since, unasked", async () => {
    await threeChanges();
    writeFileSync(join(project, "notes.txt"), "two\nmine\nbeta\n");
    const asked = await sessions.undo([RUN], { count: 3, file: null }, "operator");
    expect(asked).toMatchObject({ outcome: "refused", restored: [], reason: expect.stringContaining("somebody changed /work/project/notes.txt after JUNO did"), since: [{ path: "/work/project/notes.txt", known: true, removed: false, lines: { from: 2, left: [], now: ["mine"] } }] });
    expect(file("notes.txt")).toBe("two\nmine\nbeta\n");
    expect(existsSync(join(project, "src", "new.ts"))).toBe(true);
    // A change to a file he did not touch is undone as before.
    expect(await sessions.undo([RUN], { count: 1, file: "/work/project/src/new.ts" }, "operator")).toMatchObject({ outcome: "undone" });
    expect(await sessions.undo([RUN], { count: 1, file: null, anyway: true }, "operator")).toMatchObject({ outcome: "undone" });
    expect(file("notes.txt")).toBe("one\nbeta\n");
    expect(store.get(sha("two\nmine\nbeta\n")).toString()).toBe("two\nmine\nbeta\n");
    expect(ofType("change_undo").at(-1)).toMatchObject({ asked: { anyway: true }, outcome: "undone" });
  });

  // proves B-594: his yes to undo a file he changed never costs him his bytes. A file JUNO cannot keep (here over the
  // bound), or a store that takes nothing (a full disk), refuses the undo, and every file stays as it is
  it("changes nothing when it cannot keep what the operator's files hold", async () => {
    await threeChanges();
    const his = Buffer.alloc(checkpointLimits(enforcementDefaults()).bytes + 1, "x");
    writeFileSync(join(project, "notes.txt"), his);
    const all = { count: 3, file: null, anyway: true } as const;
    expect(await sessions.undo([RUN], all, "operator")).toMatchObject({ outcome: "refused", restored: [], reason: expect.stringContaining("changed nothing") });
    expect(readFileSync(join(project, "notes.txt")).equals(his)).toBe(true);
    expect(file("src/new.ts")).toBe("export {};\n");

    writeFileSync(join(project, "notes.txt"), "mine alone\n");
    vi.spyOn(store, "put").mockImplementation(() => {
      throw new Error("ENOSPC: no space left on device");
    });
    expect(await sessions.undo([RUN], all, "operator")).toMatchObject({ outcome: "refused", restored: [], reason: expect.stringContaining("no space left") });
    expect(file("notes.txt")).toBe("mine alone\n");
    expect(file("src/new.ts")).toBe("export {};\n");
  });

  // proves B-594: his bytes are in the store before the first file changes, so an undo whose program changes the files and
  // whose answer never arrives loses nothing; and what he writes after JUNO kept them is not taken away
  it("keeps the operator's bytes before anything is changed", async () => {
    await threeChanges();
    writeFileSync(join(project, "notes.txt"), "mine\n");
    sessions.close();
    expect(await layer.close()).toEqual([]);
    layer = await openLayer();
    let before: () => void = () => undefined;
    let answers = false;
    const launcher = async (request: Parameters<SealedLauncher>[0]): ReturnType<SealedLauncher> => {
      if (request.op === "put") before();
      const answer = await unsealedLauncher(request);
      return request.op === "put" && !answers ? { exitCode: null, stdout: "", stderr: "the program was lost" } : answer;
    };
    sessions = open(Object.assign(launcher, unsealedLauncher.refusals === undefined ? {} : { refusals: unsealedLauncher.refusals }));
    await sessions.confirmReversible();
    // What he writes in the moment between JUNO's keeping and the change: the undo leaves it, and says so.
    before = () => writeFileSync(join(project, "notes.txt"), "mine, later\n");
    answers = true;
    expect(await sessions.undo([RUN], { count: 1, file: null, anyway: true }, "operator")).toMatchObject({ outcome: "refused", restored: [], reason: expect.stringContaining("changed since JUNO's change") });
    expect(file("notes.txt")).toBe("mine, later\n");
    // The program changes the file, and its answer is lost.
    before = () => undefined;
    answers = false;
    expect(await sessions.undo([RUN], { count: 1, file: null, anyway: true }, "operator")).toMatchObject({ outcome: "failed", reason: expect.stringContaining("JUNO keeps what /work/project/notes.txt held before") });
    // Its name in the store is the journal's, never his to read (D-767).
    const [last] = ofType("change_undo").slice(-1);
    expect(last).toMatchObject({ kept: [{ path: "/work/project/notes.txt", held: sha("mine, later\n") }] });
    expect(last?.["reason"]).not.toMatch(/[0-9a-f]{64}/);
    expect(file("notes.txt")).toBe("one\nbeta\n");
    expect(store.get(sha("mine, later\n")).toString()).toBe("mine, later\n");
  });

  // proves D-767: a file another program has open is named with that program, nothing is changed, and he can ask again
  it("says which program holds a file, and puts it back once he closed it", async () => {
    await threeChanges();
    sessions.close();
    expect(await layer.close()).toEqual([]);
    layer = await openLayer();
    let held = true;
    const launcher = async (request: Parameters<SealedLauncher>[0]): ReturnType<SealedLauncher> => (request.op === "put" && held ? { exitCode: 0, stdout: JSON.stringify({ refused: ['"notes.txt" could not be put back (EPERM); nothing was changed'], held: ["notes.txt"] }), stderr: "" } : unsealedLauncher(request));
    sessions = open(Object.assign(launcher, unsealedLauncher.refusals === undefined ? {} : { refusals: unsealedLauncher.refusals }));
    await sessions.confirmReversible();
    const names = vi.spyOn(platform().files, "whoHolds").mockResolvedValueOnce(["Notepad"]).mockResolvedValueOnce([]);
    const ask = { count: 1, file: null } as const;
    expect(await sessions.undo([RUN], ask, "operator")).toMatchObject({ outcome: "refused", restored: [], reason: "notes.txt is open in Notepad. JUNO changed no file. Close it there, then undo again" });
    expect(names).toHaveBeenCalledWith(join(project, "notes.txt"));
    expect(await sessions.undo([RUN], ask, "operator")).toMatchObject({ outcome: "refused", reason: expect.stringContaining("notes.txt is open in another program, or you may not change it. JUNO changed no file") });
    held = false;
    expect(await sessions.undo([RUN], ask, "operator")).toMatchObject({ outcome: "undone" });
  });

  // proves D-685: what he changed between two of JUNO's changes is not taken away either when both are undone at once
  it("asks when the operator changed the file between two changes", async () => {
    await call("Edit", { file_path: join(project, "notes.txt"), old_string: "alpha", new_string: "one" }, () => writeFileSync(join(project, "notes.txt"), "one\nbeta\n"));
    writeFileSync(join(project, "notes.txt"), "one\nmine\n");
    await call("Edit", { file_path: join(project, "notes.txt"), old_string: "one", new_string: "two" }, () => writeFileSync(join(project, "notes.txt"), "two\nmine\n"));
    expect(await sessions.undo([RUN], { count: 2, file: null }, "operator")).toMatchObject({ outcome: "refused", since: [{ path: "/work/project/notes.txt" }] });
    expect(await sessions.undo([RUN], { count: 1, file: null }, "operator")).toMatchObject({ outcome: "undone" });
    expect(file("notes.txt")).toBe("one\nmine\n");
    expect(await sessions.undo([RUN], { count: 1, file: null }, "operator")).toMatchObject({ outcome: "refused" });
    expect(file("notes.txt")).toBe("one\nmine\n");
  });

  // proves D-685: a file he deleted is shown as gone, never made again unasked
  it("asks before it makes again a file the operator deleted", async () => {
    await threeChanges();
    rmSync(join(project, "notes.txt"));
    expect(await sessions.undo([RUN], { count: 1, file: null }, "operator")).toMatchObject({ outcome: "refused", since: [{ removed: true }] });
    expect(existsSync(join(project, "notes.txt"))).toBe(false);
  });

  // proves D-547 across runs: a service session's runs are undone newest first, and each undo is journalled in the run
  // whose change it undid
  it("undoes across a session's runs, newest run first", async () => {
    await call("Edit", { file_path: join(project, "notes.txt"), old_string: "alpha", new_string: "one" }, () => writeFileSync(join(project, "notes.txt"), "one\nbeta\n"));
    expect(await sessions.admit(request("run-two"))).toMatchObject({ admitted: true });
    await call("Edit", { file_path: join(project, "notes.txt"), old_string: "one", new_string: "two" }, () => writeFileSync(join(project, "notes.txt"), "two\nbeta\n"), "run-two");
    expect(await sessions.undo([RUN, "run-two"], { count: 1, file: null }, "operator")).toMatchObject({ outcome: "undone", parts: [{ session: "run-two" }] });
    expect(file("notes.txt")).toBe("one\nbeta\n");
    expect(ofType("change_undo", "run-two")).toHaveLength(1);
    expect(ofType("change_undo", RUN)).toHaveLength(0);
    expect(await sessions.undo([RUN, "run-two"], { count: 1, file: null }, "operator")).toMatchObject({ outcome: "undone", parts: [{ session: RUN }] });
    expect(file("notes.txt")).toBe("alpha\nbeta\n");
  });

  // proves D-546, D-547 with D-201: a service that starts again reads every change and undo back from the journal, by
  // the same fold, and the next undo goes on from there
  it("reads changes and undos back after a restart", async () => {
    await threeChanges();
    expect(await sessions.undo([RUN], { count: 1, file: null }, "operator")).toMatchObject({ outcome: "undone" });
    const before = sessions.changes([RUN]);
    sessions.close();
    expect(await layer.close()).toEqual([]);
    layer = await openLayer();
    sessions = open();
    await sessions.confirmReversible();
    expect(sessions.changes([RUN])).toEqual(before);
    expect(await sessions.undo([RUN], { count: 1, file: null }, "operator")).toMatchObject({ outcome: "undone", restored: [{ path: "/work/project/src/new.ts", to: null }] });
  });
});

describe("Increment 1.7: THE undo plan (D-413, D-547)", () => {
  const change = (call_seq: number, ...paths: string[]) => ({ call_seq, tool: "Edit", files: paths.map((path, index) => ({ root: "/work/p", path, before: sha(`${String(call_seq)}${String(index)}`), undone: false })) });

  // proves D-547: newest first; a file several chosen changes touched goes back to the oldest one's `before`
  it("chooses the newest changes, and the oldest before of each file", () => {
    const plan = undoPlan([{ session: "a", changes: [change(1, "/work/p/x"), change(2, "/work/p/y")] }, { session: "b", changes: [change(3, "/work/p/x")] }], { count: 2, file: null });
    expect(plan).toMatchObject({ ok: true, parts: [{ session: "b", call_seq: 3, root: "/work/p", path: "/work/p/x" }, { session: "a", call_seq: 2, root: "/work/p", path: "/work/p/y" }], files: [{ root: "/work/p", path: "/work/p/x", to: sha("30") }, { root: "/work/p", path: "/work/p/y", to: sha("20") }] });
    const all = undoPlan([{ session: "a", changes: [change(1, "/work/p/x"), change(2, "/work/p/y")] }, { session: "b", changes: [change(3, "/work/p/x")] }], { count: 9, file: null });
    expect(all.ok && all.files.find((entry) => entry.path === "/work/p/x")?.to).toBe(sha("10"));
  });

  // proves D-547: a file filter takes only that file's parts, and an undone part is never chosen again
  it("filters by file and skips what is undone", () => {
    const log = [change(1, "/work/p/x", "/work/p/y"), change(2, "/work/p/y")];
    const second = log[1]?.files[0];
    if (second !== undefined) second.undone = true;
    expect(undoPlan([{ session: "a", changes: log }], { count: 1, file: "/work/p/y" })).toMatchObject({ ok: true, parts: [{ call_seq: 1, path: "/work/p/y" }] });
    expect(undoPlan([{ session: "a", changes: log }], { count: 1, file: "/work/p/z" })).toEqual({ ok: false, reason: "there is no change to /work/p/z left to undo in this session" });
  });
});
