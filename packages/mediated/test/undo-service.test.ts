import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ParameterRegistry, ParameterStore } from "../../config/src/index.js";
import type { EngineEvent, EngineOutcome, EngineSession, EngineSessionSpec } from "../../engine/src/index.js";
import { CheckpointStore, GrantStore, HostPathResolver, HostReadView, SealedWorkspace, type SessionLayer } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, openTestLayer, signed, unsealedLauncher } from "../../enforcement/test/index.js";
import { readPayload, readTrajectory } from "../../journal/src/index.js";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { SERVICE_PARAMETERS, SHIPPED_TRUST_LEVELS, ServiceApiServer, type ServiceClient, SessionManager, connectService, layerJournal, readTrustLevels } from "../../service/src/index.js";
import { ScriptEngine, scriptModels, scriptRegistry } from "../../service/test/index.js";
import { systemFilesystemIo } from "../src/filesystem.js";
import { MediatedSessions, PathMap, fixedCommandRefusal } from "../src/index.js";

// Phase 1 Increment 1.7 (layers L1, L8; D-546, D-547), end to end through the Service API: a session's engine run writes
// through mode C's kernel (the files kept before each write), and the operator lists the changes and undoes them over the
// API (`sessions.changes`, `sessions.undo`). The kernel decides what is undone and journals it in the run; the service
// journals the outcome in the session's record, which a surface shows as an entry.

const T0 = new Date("2026-12-17T09:00:00.000Z");
const REGISTRY = new ParameterRegistry([...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]);

let dir: string;
let work: string;
let socket: string;
let layer: SessionLayer;
let kernel: MediatedSessions;
let server: ServiceApiServer;
let client: ServiceClient;
let engine: KernelEngine;

/**
 * The scripted engine, its runs judged by mode C's real kernel: each run is admitted as a mode C session, and
 * `write <file> <text>` asks the kernel for a Write in the project, then writes the file as a harness would and reports
 * the result. `hold <file> <text>` waits for the test's release between the kernel's answer and the result.
 */
class KernelEngine extends ScriptEngine {
  #release: (() => void) | null = null;
  #holding: (() => void) | null = null;
  holding = new Promise<void>((resolve) => (this.#holding = resolve));

  override release(): void {
    this.#release?.();
  }

  override start(spec: EngineSessionSpec): Promise<EngineSession> {
    const events: EngineEvent[] = [];
    const listeners = new Set<() => void>();
    const emit = (event: EngineEvent): void => {
      events.push(event);
      for (const listener of listeners) listener();
    };
    let admitted = false;
    let uses = 0;
    const done = (state: EngineOutcome["state"]): EngineOutcome => {
      emit({ type: "done", state, reason: null });
      return { session: spec.id, state, reason: null };
    };
    const session: EngineSession = {
      id: spec.id,
      send: async (input) => {
        if (!admitted) {
          expect(await kernel.admit(modeC(spec.id))).toMatchObject({ admitted: true });
          admitted = true;
        }
        const asked = /^(write|hold) (\S+) (.+)$/.exec(input);
        if (asked === null) return done("ended");
        const [, verb, name = "", text = ""] = asked;
        uses += 1;
        const hook = { session_id: spec.id, hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: join(work, "app", name), content: `${text}\n` }, tool_use_id: `t${String(uses)}`, cwd: join(work, "app") };
        emit({ type: "tool_call", call: hook.tool_use_id, tool: "Write", input: { tool: "Write", fields: hook.tool_input } });
        const decision = await kernel.preToolUse(hook);
        emit({ type: "tool_decision", tool: "Write", decision: decision.decision === "deny" ? "deny" : "allow", reason: decision.decision === "deny" ? decision.reason : null });
        if (decision.decision === "deny") return done("ended");
        if (verb === "hold") {
          const released = new Promise<void>((resolve) => (this.#release = resolve));
          this.#holding?.();
          await released;
        }
        writeFileSync(join(work, "app", name), `${text}\n`);
        await kernel.postToolUse({ ...hook, hook_event_name: "PostToolUse", tool_response: { ok: true } });
        emit({ type: "tool_result", tool: "Write" });
        return done("ended");
      },
      events: () => [...events],
      observe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      stop: () => Promise.resolve({ session: spec.id, state: "stopped", reason: "stopped" }),
      resume: () => Promise.resolve(done("ended")),
      usage: () => ({ tokens: 0, currency: 0, turns: 0 }),
    };
    return Promise.resolve(session);
  }
}

function modeC(session: string): Record<string, unknown> {
  return {
    session_id: session,
    principal: "alireza",
    attendance: "gated",
    ttl: 3_600_000,
    grants: ["grant-all"],
    budget: { tool_calls: 50, wall_clock_ms: 3_600_000 },
    unmetered_accepted: true,
    provider_clearance: "internal",
    sources: [{ id: "app", selector: { kind: "path", prefix: "/work/app" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }],
    name_map: [],
    reversible_workspaces: ["/work/app"],
  };
}

async function ok<T = unknown>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  const answer = await client.request(op, args);
  if (answer["ok"] !== true) throw new Error(`${op} failed: ${JSON.stringify(answer["error"])}`);
  return answer["result"] as T;
}

async function refusal(op: string, args: Record<string, unknown>): Promise<{ code: string; message: string }> {
  const answer = await client.request(op, args);
  expect(answer["ok"]).toBe(false);
  return answer["error"] as { code: string; message: string };
}

const app = (name: string): string => readFileSync(join(work, "app", name), "utf8");

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-undo-api-"));
  work = join(dir, "work");
  mkdirSync(join(work, "app"), { recursive: true });
  writeFileSync(join(work, "app", "notes.txt"), "zero\n");
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  socket = join(dir, "sock", "api.sock");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the checkpoint store", path: join(dir, "checkpoints"), kind: "dir" }, { what: "the Service API socket", path: socket, kind: "socket" }], clock: () => T0 });
  const grants = new GrantStore(TEST_ANCHOR);
  grants.add(signed({ id: "grant-all", principal: "alireza", capability_selector: { capabilities: ["cc.read", "cc.write", "cc.edit"] }, resource_scope: [{ kind: "path", prefix: "/work/app" }], data_class_bounds: { max_sensitivity: "secret", min_integrity: "untrusted" }, issuance: "preissued", issued_by: "alireza", issued_at: new Date(T0.getTime() - 60_000).toISOString(), expires_at: new Date(T0.getTime() + 86_400_000).toISOString(), max_invocations: 100, attenuation_parent: null, revoked_at: null }));
  kernel = new MediatedSessions({ layer, grants, paths: new PathMap([work]), resolver: new HostPathResolver(work), view: new HostReadView(work), filesystem: systemFilesystemIo(), clock: () => T0, checkpoints: { workspace: new SealedWorkspace(work, unsealedLauncher), store: new CheckpointStore(join(dir, "checkpoints")) } });
  engine = new KernelEngine();
  const store = new ParameterStore(REGISTRY, []);
  let next = 0;
  const manager = SessionManager.open({
    journal: layerJournal(layer),
    engines: await scriptRegistry(engine),
    settings: () => ({}),
    registry: REGISTRY,
    base: () => [],
    newId: () => `s${String((next += 1))}`,
    trust: { levels: () => readTrustLevels([{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }]), grants: new GrantStore(TEST_ANCHOR), workspace: work, checkCommand: fixedCommandRefusal },
    clock: () => T0,
    models: scriptModels("public"),
    changes: kernel,
  });
  server = new ServiceApiServer(layer, { manager, parameters: () => store.current });
  await server.listen(socket);
  client = await connectService(socket);
  await ok("projects.add", { name: "app", path: join(work, "app") });
});

afterEach(async () => {
  client.close();
  await server.close();
  kernel.close();
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 1.7 over the Service API (D-546, D-547)", () => {
  // proves plan items 1 and 2 end to end: a run's writes are kept by the kernel; the operator lists them and undoes the
  // last, then one file's; the files are put back; the outcome is in the session's history with its view, and the
  // kernel's own undo note is in the run's record
  it("lists a session's changes and undoes the last, and one file's", async () => {
    const { id, runs } = await ok<{ id: string; runs: string[] }>("sessions.create", { project: "app", engine: "script", model: "script-model" });
    await ok("sessions.send", { session: id, text: "write notes.txt one" });
    await ok("sessions.send", { session: id, text: "write fresh.txt new" });
    await ok("sessions.send", { session: id, text: "write notes.txt two" });
    expect(app("notes.txt")).toBe("two\n");
    expect(await ok("sessions.changes", { session: id })).toEqual({
      changes: [
        { run: runs[0], call: expect.any(Number), tool: "Write", files: [{ path: "notes.txt", undone: false }] },
        { run: runs[0], call: expect.any(Number), tool: "Write", files: [{ path: "fresh.txt", undone: false }] },
        { run: runs[0], call: expect.any(Number), tool: "Write", files: [{ path: "notes.txt", undone: false }] },
      ],
      seen: expect.any(String),
    });
    expect(await ok("sessions.undo", { session: id })).toMatchObject({ outcome: "undone", reason: null, files: [{ path: "notes.txt", removed: false }], session: { id, state: "ended" } });
    expect(app("notes.txt")).toBe("one\n");
    expect(await ok("sessions.undo", { session: id, file: "notes.txt" })).toMatchObject({ outcome: "undone", files: [{ path: "notes.txt", removed: false }] });
    expect(app("notes.txt")).toBe("zero\n");
    expect(await ok("sessions.undo", { session: id, count: 5 })).toMatchObject({ outcome: "undone", files: [{ path: "fresh.txt", removed: true }] });
    expect(await ok("sessions.undo", { session: id })).toMatchObject({ outcome: "refused", reason: expect.stringContaining("no change left"), files: [] });
    // Every undo, the refused one too, is in the session's history, with its view.
    const history = await ok<{ entries: { note: { type: string }; view: { kind: string; outcome?: string } | null }[] }>("sessions.history", { session: id });
    expect(history.entries.filter((entry) => entry.note.type === "service_undo").map((entry) => entry.view)).toEqual([
      expect.objectContaining({ kind: "undo", outcome: "undone" }),
      expect.objectContaining({ kind: "undo", outcome: "undone" }),
      expect.objectContaining({ kind: "undo", outcome: "undone" }),
      expect.objectContaining({ kind: "undo", outcome: "refused" }),
    ]);
    // The kernel journalled each undo in the run's own record.
    const kernelNotes = readTrajectory(layer.root, `session-${runs[0] ?? ""}`).flatMap((entry) => {
      const blob = readPayload(layer.root, entry.payload_ref);
      return entry.kind === "note" && blob.status === "present" ? [JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>] : [];
    });
    expect(kernelNotes.filter((note) => note["type"] === "change_undo").map((note) => note["outcome"])).toEqual(["undone", "undone", "undone", "refused"]);
  });

  // proves D-547 (fail closed): while the session runs a turn, a change may be under way: the undo is refused by THE
  // rule (`continuation`), and nothing changes; once the turn ends it is allowed
  it("refuses an undo while the session is running", async () => {
    const { id } = await ok<{ id: string }>("sessions.create", { project: "app", engine: "script", model: "script-model" });
    await ok("sessions.send", { session: id, text: "write notes.txt one" });
    const running = ok("sessions.send", { session: id, text: "hold notes.txt two" });
    await engine.holding;
    expect(await ok("sessions.show", { session: id })).toMatchObject({ state: "running", next: { undo: false }, at_work: true, wants: null });
    expect(await refusal("sessions.undo", { session: id })).toMatchObject({ code: "refused", message: expect.stringContaining("running") });
    engine.release();
    await running;
    expect(app("notes.txt")).toBe("two\n");
    expect(await ok("sessions.show", { session: id })).toMatchObject({ next: { undo: true } });
    expect(await ok("sessions.undo", { session: id })).toMatchObject({ outcome: "undone" });
    expect(app("notes.txt")).toBe("one\n");
  });

  // proves D-1013 (Service API 1.18): an undo that names what he was shown undoes that and nothing else, also "anyway"
  it("undoes nothing he was not shown", async () => {
    const { id } = await ok<{ id: string }>("sessions.create", { project: "app", engine: "script", model: "script-model" });
    await ok("sessions.send", { session: id, text: "write notes.txt one" });
    const { seen } = await ok<{ seen: string }>("sessions.changes", { session: id });
    await ok("sessions.send", { session: id, text: "write fresh.txt new" });
    expect(await refusal("sessions.undo", { session: id, seen })).toMatchObject({ code: "refused", message: expect.stringContaining("look at it again") });
    expect(app("fresh.txt")).toBe("new\n");
    const now = await ok<{ seen: string }>("sessions.changes", { session: id });
    expect(await ok("sessions.undo", { session: id, seen: now.seen })).toMatchObject({ outcome: "undone", files: [{ path: "fresh.txt" }] });
    // He changed the file himself: he is shown that, changes it again, and "anyway" is not for what he has now.
    writeFileSync(join(work, "app", "notes.txt"), "mine\n");
    const asked = await ok<{ seen: string }>("sessions.undo", { session: id, screen: "page" });
    expect(asked).toMatchObject({ outcome: "refused", since: [{ path: "notes.txt", shown: "notes.txt", lines: { now: ["mine"] } }] });
    writeFileSync(join(work, "app", "notes.txt"), "mine, later\n");
    const again = await ok<{ seen: string }>("sessions.undo", { session: id, anyway: true, seen: asked.seen });
    expect(again).toMatchObject({ outcome: "refused", since: [{ lines: { now: ["mine, later"] } }] });
    expect(app("notes.txt")).toBe("mine, later\n");
    expect(await ok("sessions.undo", { session: id, anyway: true, seen: again.seen })).toMatchObject({ outcome: "undone", since: [] });
    expect(app("notes.txt")).toBe("zero\n");
  });

  // proves D-1013 (review of #157): "anyway" is for the question he was shown, not for a change made after it, nor a wider one
  it("undoes nothing made after the question, nor more than it asked", async () => {
    const { id } = await ok<{ id: string }>("sessions.create", { project: "app", engine: "script", model: "script-model" });
    await ok("sessions.send", { session: id, text: "write fresh.txt new" });
    await ok("sessions.send", { session: id, text: "write notes.txt one" });
    writeFileSync(join(work, "app", "notes.txt"), "mine\n");
    const { seen } = await ok<{ seen: string }>("sessions.undo", { session: id });
    expect(await ok("sessions.undo", { session: id, count: 2, anyway: true, seen })).toMatchObject({ outcome: "refused", since: [{ path: "notes.txt" }] });
    await ok("sessions.send", { session: id, text: "write later.txt new" });
    expect(await refusal("sessions.undo", { session: id, anyway: true, seen })).toMatchObject({ code: "refused", message: expect.stringContaining("look at it again") });
    expect([app("fresh.txt"), app("notes.txt"), app("later.txt")]).toEqual(["new\n", "mine\n", "new\n"]);
  });

  // proves D-547: a file outside the service's workspace is refused as a bad request, before the kernel is asked
  it("refuses a file outside the workspace", async () => {
    const { id } = await ok<{ id: string }>("sessions.create", { project: "app", engine: "script", model: "script-model" });
    expect(await refusal("sessions.undo", { session: id, file: "/etc/passwd" })).toMatchObject({ code: "bad_request" });
    expect(await refusal("sessions.undo", { session: id, count: 0 })).toMatchObject({ code: "bad_request" });
  });
});
