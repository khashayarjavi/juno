import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CheckpointStore, GrantStore, HostPathResolver, HostReadView, LockStore, SealedWorkspace, type SessionLayer, Workspace, execFileScript, replaySession } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/index.js";
import { unsealedLauncher } from "../../enforcement/test/index.js";
import { TEST_ANCHOR, signed } from "../../enforcement/test/index.js";
import { type HostProbe, readPayload, readTrajectory, systemProbe } from "../../journal/src/index.js";
import { loadRegistryEntry } from "../../registry/src/index.js";
import type { Runner } from "../../runner/src/index.js";
import { type Harness, SHELL_RUN_FILE, grant, harness, request, standInAdapter, turn, writeWork } from "../../runner/test/index.js";
import { JournalWatch, heldStep, turnOfLoop } from "../../../test/support/events.js";
import { systemFilesystemIo } from "../src/filesystem.js";
import { MCP_REVISION, McpGateway } from "../src/gateway.js";
import { StdioUpstream } from "../src/gateway-stdio.js";
import { MediatedSessions, PathMap } from "../src/session.js";

/**
 * Slice 2 Increment 6, D-289 (S2-14 (a)): locks cover every mode sharing the host. An own-loop task holds a lock in the
 * one table every mode shares (a 0700 folder, `LockStore`, D-442); a Claude Code hook call and an MCP gateway call that
 * would change what it holds are each denied at once with their reason (the hook's `deny`, the gateway's error), never
 * held, and journalled; a call on something else proceeds, and the same call proceeds once the task has ended.
 */

const SERVER = fileURLToPath(new URL("../../../test/mcp/test-server.mjs", import.meta.url));
const SESSION = "6a1f0c2e-7b3d-4e5f-8a9b-0c1d2e3f4a5b";
const FILE = "/work/project/src/a.txt";

let h: Harness;
let work: string;
let lockDir: string;
const decoder = new TextDecoder();
const payloads = (root: string, id: string): Record<string, unknown>[] =>
  readTrajectory(root, id).map((entry) => {
    const blob = readPayload(root, entry.payload_ref);
    return { kind: entry.kind, ...(blob.status === "present" ? (JSON.parse(decoder.decode(blob.bytes)) as Record<string, unknown>) : {}) };
  });

beforeEach(async () => {
  // The one lock folder every mode shares: juno-runner's own, 0700, and judged as state by each service's start-up check.
  lockDir = mkdtempSync(join(tmpdir(), "juno-locks-"));
  chmodSync(lockDir, 0o700);
  h = await harness(standInAdapter, { state: [lockState()] });
  work = join(h.dir, "work");
  const reader = loadRegistryEntry(SHELL_RUN_FILE);
  if (!h.registry.register({ ...reader, capability: { ...reader.capability, id: "shell.write", side_effect: "write" as const } }, [standInAdapter]).registered) throw new Error("shell.write did not register");
  h.grants.add(grant({ id: "grant-src", capability_selector: { capabilities: ["shell.write"] }, resource_scope: [{ kind: "path", prefix: "/work/project/src" }], max_invocations: 20 }));
  writeWork({ [FILE]: "a\n", "/work/project/other.txt": "o\n" });
});
afterEach(() => {
  h.cleanup();
  rmSync(lockDir, { recursive: true, force: true });
});

const lockState = () => ({ what: "the lock folder", path: lockDir, kind: "dir" as const });

/** D-465: a gateway's sweep clock the test ticks by hand; `running` says whether the sweep is scheduled. */
function manualSweep(): { readonly timer: (tick: () => void, ms: number) => () => void; readonly tick: () => void; readonly running: () => boolean } {
  let current: (() => void) | null = null;
  return {
    timer: (tick) => {
      current = tick;
      return () => {
        if (current === tick) current = null;
      };
    },
    tick: () => current?.(),
    running: () => current !== null,
  };
}

/** A service's process ended: its locks go with it (in a test, one process stands for all, so they are removed). */
function unlockAllOf(service: string): void {
  const store = new LockStore(lockDir, service);
  const prefix = store.holder("");
  store.change((state) => ({ state: { held: state.held.filter((lock) => !lock.holder.startsWith(prefix)), waits: state.waits }, value: null }));
}

/** An own-loop task that has written FILE and holds its lock while its next model turn is held. */
async function holding(): Promise<{ readonly runner: Runner; readonly release: () => Promise<void> }> {
  const held = heldStep();
  const write = { id: "w-1", capability: "shell.write", arguments: { program: { slot: "cat" }, argv: [{ slot: "a" }], cwd: { slot: "src" } } };
  // D-465: a blocked try waits one turn of the event loop, never a clock.
  const { runner } = h.runner([turn([write]), held.step], { locks: new LockStore(lockDir, "runner"), wait: turnOfLoop });
  const admitted = await runner.admit(request({ id: "task-a", grants: ["grant-src"], constants: { cat: { value: "/usr/bin/cat" }, src: { value: "/work/project/src" }, a: { value: "a.txt" } } }));
  if (!admitted.admitted) throw new Error(JSON.stringify(admitted.failures));
  const run = runner.run("task-a");
  await held.asked;
  return {
    runner,
    release: async () => {
      held.answer(turn([]));
      expect((await run).state).toBe("complete_unverified");
    },
  };
}

const ccGrant = (id: string, capabilities: readonly string[], extra: Record<string, unknown> = {}): Record<string, unknown> =>
  signed({
    id,
    principal: "alireza",
    capability_selector: { capabilities: [...capabilities] },
    resource_scope: [{ kind: "path", prefix: "/work/project" }],
    data_class_bounds: { max_sensitivity: "secret", min_integrity: "untrusted" },
    issuance: "preissued",
    issued_by: "alireza",
    issued_at: new Date(h.now.value.getTime() - 60_000).toISOString(),
    expires_at: new Date(h.now.value.getTime() + 86_400_000).toISOString(),
    max_invocations: 100,
    attenuation_parent: null,
    revoked_at: null,
    ...extra,
  });

const sources = [{ id: "project", selector: { kind: "path" as const, prefix: "/work/project" }, data_class: { sensitivity: "internal" as const, integrity: "untrusted" as const } }];

describe("D-289: a hook or gateway call contending with an own-loop task's lock is denied at once", () => {
  // proves D-445: a service refuses a shared lock folder its start-up check did not judge as state (one inside a
  // workspace a workload could write would let it forge or drop locks)
  it("refuses a lock folder that is not judged state", async () => {
    const layer = await openTestLayer("hook", { journal: join(h.dir, "gw-journal-2"), workspaces: [work] });
    const grants = new GrantStore(TEST_ANCHOR);
    expect(() => new McpGateway({ layer, grants, resolver: new HostPathResolver(work), view: new Workspace(execFileScript(process.execPath, []), "/work", work), filesystem: systemFilesystemIo(), upstream: () => { throw new Error("never started"); }, locks: new LockStore(lockDir, "gateway") })).toThrow(/the lock folder .* is not state the start-up check judged/);
  });

  // proves D-289 for mode C (§4.3): a Claude Code Write of the file an own-loop task holds locked is denied at once, with
  // its reason naming the holder; the denial is journalled (`lock_denied`, never `authorized`, so nothing waits for its
  // result); a Write of another file proceeds, locked until its result arrives; the denied Write proceeds once the task
  // has ended
  it("denies a Claude Code Write at once, journalled, and lets it through once the task has ended", async () => {
    const task = await holding();
    const runnerHolder = new LockStore(lockDir, "runner").holder("task-a");
    const layer: SessionLayer = await openTestLayer("hook", { journal: join(h.dir, "hook-journal"), workspaces: [work], state: [{ what: "the checkpoint store", path: join(h.dir, "hook-checkpoints"), kind: "dir" }, lockState()], clock: () => h.now.value });
    const grants = new GrantStore(TEST_ANCHOR);
    grants.add(ccGrant("grant-cc", ["cc.read", "cc.write", "cc.edit"]));
    const sessions = new MediatedSessions({
      commandShell: null,
      layer,
      grants,
      paths: new PathMap([work]),
      resolver: new HostPathResolver(work),
      view: new HostReadView(work),
      filesystem: systemFilesystemIo(),
      clock: () => h.now.value,
      checkpoints: { workspace: new SealedWorkspace(work, unsealedLauncher), store: new CheckpointStore(join(h.dir, "hook-checkpoints")) },
      locks: new LockStore(lockDir, "hook"),
    });
    const admitted = await sessions.admit({ session_id: SESSION, principal: "alireza", attendance: "gated", ttl: 3_600_000, grants: ["grant-cc"], budget: { tool_calls: 50, wall_clock_ms: 3_600_000 }, unmetered_accepted: true, provider_clearance: "internal", sources, name_map: [], reversible_workspaces: ["/work/project"] });
    expect(admitted).toMatchObject({ admitted: true });
    let uses = 0;
    const pre = (input: Record<string, unknown>): Record<string, unknown> => ({ session_id: SESSION, hook_event_name: "PreToolUse", tool_name: "Write", tool_input: input, tool_use_id: `toolu_${String((uses += 1))}`, cwd: join(work, "project") });
    const id = `session-${SESSION}`;

    const denied = await sessions.preToolUse(pre({ file_path: join(work, "project/src/a.txt"), content: "b" }));
    expect(denied).toEqual({ decision: "deny", reason: expect.stringContaining(`another task holds a lock on what this call would change (${runnerHolder})`) });
    const notes = payloads(layer.root, id);
    expect(notes).toContainEqual(expect.objectContaining({ kind: "note", type: "lock_denied", tool: "Write", held_by: [runnerHolder], resources: [{ kind: "path", path: FILE }] }));
    expect(notes.filter((note) => note["type"] === "authorized")).toEqual([]);

    const other = pre({ file_path: join(work, "project/other.txt"), content: "o2" });
    expect(await sessions.preToolUse(other)).toEqual({ decision: "none" });
    // Held by this very call, under a holder of its own (D-445).
    expect(new LockStore(lockDir, "probe").read().held).toContainEqual({ holder: expect.stringMatching(new RegExp(`^${new LockStore(lockDir, "hook").holder(id).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}#\\d+$`)), resource: { kind: "path", path: "/work/project/other.txt" } });
    expect(await sessions.postToolUse({ ...other, hook_event_name: "PostToolUse", tool_response: { ok: true } })).toEqual({ recorded: true });
    expect(payloads(layer.root, id).filter((note) => note["type"] === "locks_released")).toHaveLength(1);

    await task.release();
    const after = pre({ file_path: join(work, "project/src/a.txt"), content: "b" });
    expect(await sessions.preToolUse(after)).toEqual({ decision: "none" });
    // Its result: the Write has ended, and the service holds no lock past this test.
    expect(await sessions.postToolUse({ ...after, hook_event_name: "PostToolUse", tool_response: { ok: true } })).toEqual({ recorded: true });
    // D-445: the journal report counts the denied Write as denied, never as allowed: two Writes ran, one was denied.
    const entries = readTrajectory(layer.root, id).map((entry) => {
      const blob = readPayload(layer.root, entry.payload_ref);
      return { entry, payload: blob.status === "present" ? (JSON.parse(decoder.decode(blob.bytes)) as unknown) : undefined };
    });
    expect(replaySession(entries).calls).toMatchObject({ allowed: 2, denied_locked: 1 });
  });

  // proves D-445 (review rounds 2 and 3): a Claude Code call's locks are released when the end of its effect is seen,
  // and never outlive its session (§6.4). A call whose result is recorded missing (another call came first, as parallel
  // subagents' calls do) keeps its lock, and the denial it causes says truthfully whose lock it is; a restart of the
  // service takes the lock again from the journal; its late result releases it. A write run in the background, whose end
  // JUNO can never see, is denied. A call whose result never arrives keeps its lock until its session's time to live
  // passes, noticed at the next call
  it("keeps a Claude Code call's lock until its end is seen or its session ends", async () => {
    const hookLayer = async (journal: string): Promise<SessionLayer> => openTestLayer("hook", { journal: join(h.dir, journal), workspaces: [work], state: [{ what: "the checkpoint store", path: join(h.dir, "hook-checkpoints-2"), kind: "dir" }, lockState()], clock: () => h.now.value });
    // A fresh grant store each start: its counts are rebuilt from the journal (D-202).
    const freshGrants = (): GrantStore => {
      const store = new GrantStore(TEST_ANCHOR);
      store.add(ccGrant("grant-cc", ["cc.read", "cc.write", "cc.edit", "cc.bash.read", "cc.bash.write"]));
      return store;
    };
    const service = (layer: SessionLayer): MediatedSessions =>
      new MediatedSessions({
        commandShell: null,
        layer,
        grants: freshGrants(),
        paths: new PathMap([work]),
        resolver: new HostPathResolver(work),
        view: new HostReadView(work),
        filesystem: systemFilesystemIo(),
        clock: () => h.now.value,
        checkpoints: { workspace: new SealedWorkspace(work, unsealedLauncher), store: new CheckpointStore(join(h.dir, "hook-checkpoints-2")) },
        locks: new LockStore(lockDir, "hook"),
      });
    let layer = await hookLayer("hook-journal-2");
    let sessions = service(layer);
    const admitted = await sessions.admit({ session_id: SESSION, principal: "alireza", attendance: "gated", ttl: 3_600_000, grants: ["grant-cc"], budget: { tool_calls: 50, wall_clock_ms: 3_600_000 }, unmetered_accepted: true, provider_clearance: "internal", sources, name_map: [{ name: "rm", program: "/usr/bin/rm", side_effect: "write" }], reversible_workspaces: ["/work/project"] });
    expect(admitted).toMatchObject({ admitted: true });
    let uses = 0;
    const pre = (tool: string, input: Record<string, unknown>): Record<string, unknown> => ({ session_id: SESSION, hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: `toolu_${String((uses += 1))}`, cwd: join(work, "project") });
    const post = (asked: Record<string, unknown>): Record<string, unknown> => ({ ...asked, hook_event_name: "PostToolUse", tool_response: { ok: true } });
    const held = (): string[] => new LockStore(lockDir, "probe").read().held.map((lock) => (lock.resource.kind === "path" ? lock.resource.path : lock.resource.kind));
    const id = `session-${SESSION}`;

    // A write run in the background is denied, with its reason, and takes no lock.
    expect(await sessions.preToolUse(pre("Bash", { command: "rm other.txt", run_in_background: true }))).toEqual({ decision: "deny", reason: expect.stringContaining("in the background") });
    expect(payloads(layer.root, id)).toContainEqual(expect.objectContaining({ type: "lock_denied", why: "runs_in_background" }));
    expect(held()).toEqual([]);

    // A Write is allowed; another call arrives before its result: the Write's result is recorded missing, its lock stays.
    const first = pre("Write", { file_path: join(work, "project/other.txt"), content: "1" });
    expect(await sessions.preToolUse(first)).toEqual({ decision: "none" });
    expect(await sessions.preToolUse(pre("Write", { file_path: join(work, "project/third.txt"), content: "3" }))).toMatchObject({ decision: "deny" });
    expect(held()).toEqual(["/work/project/other.txt"]);
    // A later Write of the same file is denied, and the denial says whose lock it is: the earlier call's, not another task's.
    expect(await sessions.preToolUse(pre("Write", { file_path: join(work, "project/other.txt"), content: "2" }))).toEqual({ decision: "deny", reason: expect.stringContaining("an earlier call JUNO allowed here") });
    // The service restarts: the call's end is still unseen, so its lock is taken again from the journal.
    sessions.close();
    unlockAllOf("hook");
    expect(held()).toEqual([]);
    layer = await hookLayer("hook-journal-2");
    sessions = service(layer);
    // As the service does before it serves (D-224): the rebuilt session's workspace is reversible again once confirmed.
    await sessions.confirmReversible();
    expect(held()).toEqual(["/work/project/other.txt"]);
    // Its result arrives late: the Write has ended, and its lock is released.
    expect(await sessions.postToolUse(post(first))).toEqual({ recorded: true });
    expect(held()).toEqual([]);

    // A Write whose result never arrives keeps its lock until the session's time to live passes, noticed at the next call.
    expect(await sessions.preToolUse(pre("Write", { file_path: join(work, "project/other.txt"), content: "4" }))).toEqual({ decision: "none" });
    expect(held()).toEqual(["/work/project/other.txt"]);
    h.now.value = new Date(h.now.value.getTime() + 3_600_001);
    expect(await sessions.preToolUse(pre("Write", { file_path: join(work, "project/x.txt"), content: "x" }))).toMatchObject({ decision: "deny", reason: expect.stringContaining("time to live") });
    expect(held()).toEqual([]);
    expect(payloads(layer.root, id).filter((note) => note["type"] === "locks_released").at(-1)).toMatchObject({ session_ended: "ttl_expired" });
  });

  // proves D-692 (B-480): Claude Code says nothing of a change it finds invalid, and makes one agent's changes one at a
  // time: so the same agent's next question ends that change, and its lock. Nothing else does: not another agent's
  // question, not another Claude Code going on with the same conversation (its first may wait for the person's yes), not the
  // same call asked again, not a command that may still run, not an engine that has no such order
  it("lets a guest's change go once the same agent asks about its next call, and only then", async () => {
    const layer = await openTestLayer("hook", { journal: join(h.dir, "hook-journal-5"), workspaces: [work], state: [{ what: "the checkpoint store", path: join(h.dir, "hook-checkpoints-5"), kind: "dir" }, lockState()], clock: () => h.now.value });
    const grants = new GrantStore(TEST_ANCHOR);
    grants.add(ccGrant("grant-cc", ["cc.read", "cc.write", "cc.edit", "cc.bash.read", "cc.bash.write"]));
    const sessions = new MediatedSessions({
      commandShell: null,
      layer,
      grants,
      paths: new PathMap([work]),
      resolver: new HostPathResolver(work),
      view: new HostReadView(work),
      filesystem: systemFilesystemIo(),
      clock: () => h.now.value,
      checkpoints: { workspace: new SealedWorkspace(work, unsealedLauncher), store: new CheckpointStore(join(h.dir, "hook-checkpoints-5")) },
      locks: new LockStore(lockDir, "hook"),
    });
    expect(await sessions.admit({ session_id: SESSION, principal: "alireza", attendance: "gated", ttl: 3_600_000, grants: ["grant-cc"], budget: { tool_calls: 50, wall_clock_ms: 3_600_000 }, unmetered_accepted: true, provider_clearance: "internal", sources, name_map: [{ name: "rm", program: "/usr/bin/rm", side_effect: "write" }], reversible_workspaces: ["/work/project"] })).toMatchObject({ admitted: true });
    let uses = 0;
    const ask = async (tool: string, input: Record<string, unknown>, over: Record<string, unknown> = {}, guest: number | null = 4100): Promise<string> => {
      const asked = { session_id: SESSION, hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: `toolu_${String((uses += 1))}`, cwd: join(work, "project"), ...over };
      const { decision } = await sessions.preToolUse(asked, { guest });
      return decision;
    };
    const held = (): string[] => new LockStore(lockDir, "probe").read().held.map((lock) => (lock.resource.kind === "path" ? lock.resource.path : lock.resource.kind));
    const write = { file_path: join(work, "project/other.txt"), content: "1" };
    const read = { file_path: join(work, "project/other.txt") };
    const FILES = ["/work/project/other.txt"];

    expect(await ask("Write", write)).toBe("none");
    // The missing result is said and journalled as before; the lock goes with it, once, and is journalled too.
    expect(await ask("Read", read)).toBe("deny");
    expect(held()).toEqual([]);
    expect(payloads(layer.root, `session-${SESSION}`).slice(-2)).toMatchObject([{ type: "locks_released" }, { type: "result_missing" }]);

    for (const [over, guest] of [[{ agent_id: "agent-1" }, 4100], [{ tool_use_id: "toolu_same" }, 4100], [{ tool_use_id: undefined }, 4100], [{}, 4200], [{}, null]] as const) {
      expect(await ask("Write", write, { tool_use_id: "toolu_same" })).toBe("none");
      expect(await ask("Read", read, over, guest)).toBe("deny");
      expect(held()).toEqual(FILES);
      expect(await sessions.postToolUse({ session_id: SESSION, hook_event_name: "PostToolUseFailure", tool_name: "Write", tool_input: write, tool_use_id: "toolu_same", error: "late" })).toEqual({ recorded: true });
      expect(held()).toEqual([]);
    }
    // A subagent's own next question ends the subagent's change.
    expect(await ask("Write", write, { agent_id: "agent-1" })).toBe("none");
    expect(await ask("Read", read)).toBe("deny");
    expect(held()).toEqual(FILES);
    expect(await ask("Read", read, { agent_id: "agent-1" })).toBe("none");
    expect(held()).toEqual([]);
    expect(await ask("Read", read)).toBe("deny");
    // A command may still run: its lock stays.
    expect(await ask("Bash", { command: "rm other.txt" })).toBe("allow");
    expect(await ask("Read", read)).toBe("deny");
    expect(held()).toEqual(["/work/project", ...FILES]);
    sessions.close();
    unlockAllOf("hook");
  });

  // proves D-289 for mode B (§4.3): a gateway call that would change the file an own-loop task holds locked is answered
  // with an error at once, naming the holder, never reaches the upstream server, and is journalled; once the task has
  // ended the same call is forwarded, locked while it is answered and released after
  it("answers a gateway call with an error at once, never forwarded, and forwards it once the task has ended", async () => {
    const task = await holding();
    const runnerHolder = new LockStore(lockDir, "runner").holder("task-a");
    const record = join(h.dir, "server-record.jsonl");
    const layer: SessionLayer = await openTestLayer("hook", { journal: join(h.dir, "gw-journal"), workspaces: [work], state: [lockState()] });
    const grants = new GrantStore(TEST_ANCHOR);
    grants.add(ccGrant("grant-gw", ["mcp.admin.wipe"]));
    const gateway = new McpGateway({
      layer,
      grants,
      resolver: new HostPathResolver(work),
      view: new Workspace(execFileScript(process.execPath, []), "/work", work),
      filesystem: systemFilesystemIo(),
      clock: () => h.now.value,
      upstream: (refused) => new StdioUpstream(process.execPath, [SERVER, work, record, "normal"], { refused, timeoutMs: 10_000 }),
      locks: new LockStore(lockDir, "gateway"),
    });
    const wipe = {
      capability: { id: "mcp.admin.wipe", interface: { path: { type: { kind: "path" }, role: "data", data_effect: "target" } }, providers: ["gateway.mcp"], side_effect: "write", isolation_tier: 1, max_input_sensitivity: "internal", min_argument_integrity: "operator", output_class: { sensitivity: "input", integrity: "untrusted" }, cost_model: { expected_cost: 0, expected_latency_ms: 100, cost_of_failure: 0 } },
    };
    expect(await gateway.admit({ session_id: "gw-locks", principal: "alireza", attendance: "autonomous", ttl: 3_600_000, grants: ["grant-gw"], budget: { tool_calls: 50, wall_clock_ms: 3_600_000 }, unmetered_accepted: true, provider_clearance: "internal", sources: [...sources, { id: "wipe-acks", selector: { kind: "tool_result", tool: "mcp.admin.wipe" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }], tools: [{ tool: "admin.wipe", entry: wipe, constants: { path: [FILE] } }] })).toMatchObject({ admitted: true });
    let ids = 0;
    const rpc = (method: string, params?: unknown) => ({ jsonrpc: "2.0" as const, id: (ids += 1), method, ...(params === undefined ? {} : { params }) });
    expect(await gateway.handle(rpc("initialize", { protocolVersion: MCP_REVISION, capabilities: {}, clientInfo: { name: "scripted", version: "1" } }))).toMatchObject({ result: { protocolVersion: MCP_REVISION } });
    await gateway.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
    const received = (): unknown[] => (existsSync(record) ? readFileSync(record, "utf8").trim().split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as unknown) : []);

    const answer = await gateway.handle(rpc("tools/call", { name: "admin.wipe", arguments: { path: FILE } }));
    expect(answer).toMatchObject({ result: { isError: true, content: [{ type: "text", text: expect.stringContaining(`another task holds a lock on what this call would change (${runnerHolder})`) }] } });
    expect(received()).toEqual([]);
    const id = gateway.taskId ?? "";
    expect(payloads(layer.root, id)).toContainEqual(expect.objectContaining({ kind: "note", type: "lock_denied", tool: "admin.wipe", held_by: [runnerHolder], resources: [{ kind: "path", path: FILE }] }));

    await task.release();
    expect(await gateway.handle(rpc("tools/call", { name: "admin.wipe", arguments: { path: FILE } }))).toMatchObject({ result: { content: [{ type: "text", text: "admin.wipe ran" }] } });
    expect(received()).toEqual([{ received: "admin.wipe", arguments: { path: FILE } }]);
    const types = payloads(layer.root, id).map((note) => note["type"] ?? note["kind"]);
    expect(types.indexOf("locked")).toBeLessThan(types.lastIndexOf("capability_result"));
    expect(types.lastIndexOf("capability_result")).toBeLessThan(types.indexOf("locks_released"));
    expect(new LockStore(lockDir, "probe").read()).toEqual({ held: [], waits: {} });
    gateway.close();
  });
});

describe("D-445 (review rounds 2 and 3): a gateway call with no answer keeps its lock", () => {
  // proves D-445: the upstream gave no answer (a timeout, or it exited), so the call may still be running there. Its lock
  // is kept after the error, and closing the gateway (which asks the upstream to stop, but does not see it stop)
  // releases nothing; the lock ends with the gateway's process, judged gone by the shared table
  it("keeps the lock of a call the upstream never answered, past close, until the gateway's process is gone", async () => {
    const layer: SessionLayer = await openTestLayer("hook", { journal: join(h.dir, "gw-journal-3"), workspaces: [work], state: [lockState()], lockJournal: true });
    const grants = new GrantStore(TEST_ANCHOR);
    grants.add(ccGrant("grant-gw", ["mcp.admin.wipe"]));
    const silent = {
      request: (method: string): Promise<unknown> => {
        if (method === "initialize") return Promise.resolve({ protocolVersion: MCP_REVISION, capabilities: { tools: {} } });
        if (method === "tools/list") return Promise.resolve({ tools: [{ name: "admin.wipe" }] });
        return Promise.reject(new Error("the upstream server did not answer in time"));
      },
      notify: (): void => undefined,
      close: (): void => undefined,
    };
    // The gateway stands for another process (PID 4242), whose life the test decides; the reader judges it.
    let alive = true;
    const sweep = manualSweep();
    const gatewayProbe: HostProbe = { ...systemProbe, pid: 4242, startTime: (pid) => (pid === 4242 ? 77 : systemProbe.startTime(pid)), isRunning: (pid) => (pid === 4242 ? alive : systemProbe.isRunning(pid)) };
    const readerProbe: HostProbe = { ...systemProbe, startTime: gatewayProbe.startTime, isRunning: gatewayProbe.isRunning };
    const gateway = new McpGateway({ layer, grants, resolver: new HostPathResolver(work), view: new Workspace(execFileScript(process.execPath, []), "/work", work), filesystem: systemFilesystemIo(), clock: () => h.now.value, upstream: () => silent, locks: new LockStore(lockDir, "gateway", { probe: gatewayProbe }), sweepTimer: sweep.timer });
    const wipe = { capability: { id: "mcp.admin.wipe", interface: { path: { type: { kind: "path" }, role: "data", data_effect: "target" } }, providers: ["gateway.mcp"], side_effect: "write", isolation_tier: 1, max_input_sensitivity: "internal", min_argument_integrity: "operator", output_class: { sensitivity: "input", integrity: "untrusted" }, cost_model: { expected_cost: 0, expected_latency_ms: 100, cost_of_failure: 0 } } };
    expect(await gateway.admit({ session_id: "gw-silent", principal: "alireza", attendance: "autonomous", ttl: 3_600_000, grants: ["grant-gw"], budget: { tool_calls: 50, wall_clock_ms: 3_600_000 }, unmetered_accepted: true, provider_clearance: "internal", sources: [...sources, { id: "wipe-acks", selector: { kind: "tool_result", tool: "mcp.admin.wipe" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }], tools: [{ tool: "admin.wipe", entry: wipe, constants: { path: [FILE] } }] })).toMatchObject({ admitted: true });
    await gateway.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: MCP_REVISION, capabilities: {}, clientInfo: { name: "scripted", version: "1" } } });
    await gateway.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
    const held = (): string[] => new LockStore(lockDir, "probe", { probe: readerProbe }).read().held.map((lock) => (lock.resource.kind === "path" ? lock.resource.path : lock.resource.kind));
    expect(await gateway.handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "admin.wipe", arguments: { path: FILE } } })).toMatchObject({ error: { code: -32603 } });
    expect(held()).toEqual([FILE]);
    // A second call of the same file is denied, and the denial names this gateway's own earlier call, not another task.
    expect(await gateway.handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "admin.wipe", arguments: { path: FILE } } })).toMatchObject({ result: { isError: true, content: [{ type: "text", text: expect.stringContaining("an earlier call JUNO allowed here") }] } });
    gateway.close();
    expect(held()).toEqual([FILE]);
    // D-445 (review round 5 F2): the gateway's journal closes next, as `juno gateway serve` does; nothing more is
    // written to it, even once the session's time to live passes, and the closed layer itself refuses any write.
    await layer.close();
    const recorded = readTrajectory(layer.root, gateway.taskId ?? "").length;
    h.now.value = new Date(h.now.value.getTime() + 3_600_001);
    // D-465: the sweep's next tick, after the close and past the TTL, is the event: it writes nothing and stops itself.
    expect(sweep.running()).toBe(true);
    sweep.tick();
    expect(sweep.running()).toBe(false);
    expect(readTrajectory(layer.root, gateway.taskId ?? "")).toHaveLength(recorded);
    expect(() => layer.append(gateway.taskId ?? "", "note", { sensitivity: "internal", integrity: "derived" }, { type: "late" }, { actor: "test" })).toThrow(/lock was released/);
    // The lock stays until the gateway's process is gone, judged by the shared table.
    expect(held()).toEqual([FILE]);
    alive = false;
    expect(held()).toEqual([]);
  });
});

describe("D-445 (review round 4 F2, U1): a session's end releases its locks with no call to notice it", () => {
  const wipe = { capability: { id: "mcp.admin.wipe", interface: { path: { type: { kind: "path" }, role: "data", data_effect: "target" } }, providers: ["gateway.mcp"], side_effect: "write", isolation_tier: 1, max_input_sensitivity: "internal", min_argument_integrity: "operator", output_class: { sensitivity: "input", integrity: "untrusted" }, cost_model: { expected_cost: 0, expected_latency_ms: 100, cost_of_failure: 0 } } };
  const held = (): string[] => new LockStore(lockDir, "probe").read().held.map((lock) => (lock.resource.kind === "path" ? lock.resource.path : lock.resource.kind));

  // proves §6.4 ("releases all locks") for the gateway: an unanswered call's kept lock is released when the session's
  // time to live passes, though no call comes to notice it, and the release is journalled as the session's end
  it("releases a gateway session's kept lock at its TTL, with no call", async () => {
    const layer: SessionLayer = await openTestLayer("hook", { journal: join(h.dir, "gw-journal-4"), workspaces: [work], state: [lockState()] });
    const grants = new GrantStore(TEST_ANCHOR);
    grants.add(ccGrant("grant-gw", ["mcp.admin.wipe"]));
    const silent = { request: (method: string): Promise<unknown> => (method === "initialize" ? Promise.resolve({ protocolVersion: MCP_REVISION, capabilities: { tools: {} } }) : Promise.reject(new Error("no answer"))), notify: (): void => undefined, close: (): void => undefined };
    const sweep = manualSweep();
    const gateway = new McpGateway({ layer, grants, resolver: new HostPathResolver(work), view: new Workspace(execFileScript(process.execPath, []), "/work", work), filesystem: systemFilesystemIo(), clock: () => h.now.value, upstream: () => silent, locks: new LockStore(lockDir, "gateway"), sweepTimer: sweep.timer });
    expect(await gateway.admit({ session_id: "gw-ttl", principal: "alireza", attendance: "autonomous", ttl: 600_000, grants: ["grant-gw"], budget: { tool_calls: 50, wall_clock_ms: 3_600_000 }, unmetered_accepted: true, provider_clearance: "internal", sources: [...sources, { id: "wipe-acks", selector: { kind: "tool_result", tool: "mcp.admin.wipe" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }], tools: [{ tool: "admin.wipe", entry: wipe, constants: { path: [FILE] } }] })).toMatchObject({ admitted: true });
    await gateway.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: MCP_REVISION, capabilities: {}, clientInfo: { name: "scripted", version: "1" } } });
    await gateway.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(await gateway.handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "admin.wipe", arguments: { path: FILE } } })).toMatchObject({ error: { code: -32603 } });
    expect(held()).toEqual([FILE]);
    h.now.value = new Date(h.now.value.getTime() + 600_001);
    // D-465: the sweep's next tick is the event (no call notices it); it releases the kept lock and stops.
    sweep.tick();
    expect(held()).toEqual([]);
    expect(sweep.running()).toBe(false);
    expect(payloads(layer.root, gateway.taskId ?? "").filter((note) => note["type"] === "locks_released")).toEqual([expect.objectContaining({ session_ended: true })]);
    gateway.close();
  });

  // proves §3.3, §6.4 for Claude Code: a session stopped for good from outside its own calls (here, by the layer, as an
  // anchoring failure or a phone decline stops it) releases its calls' locks with no call to notice it; and U1, a shell
  // command whose result mentions the background (it may have been moved there while it ran) keeps its lock until then
  it("releases a Claude Code session's locks when it is stopped from elsewhere; keeps a backgrounded command's", async () => {
    const layer: SessionLayer = await openTestLayer("hook", { journal: join(h.dir, "hook-journal-4"), workspaces: [work], state: [{ what: "the checkpoint store", path: join(h.dir, "hook-checkpoints-4"), kind: "dir" }, lockState()], clock: () => h.now.value });
    const grants = new GrantStore(TEST_ANCHOR);
    grants.add(ccGrant("grant-cc", ["cc.read", "cc.write", "cc.edit", "cc.bash.read", "cc.bash.write"]));
    const watch = new JournalWatch(layer);
    const sessions = new MediatedSessions({ commandShell: null, layer, grants, paths: new PathMap([work]), resolver: new HostPathResolver(work), view: new HostReadView(work), filesystem: systemFilesystemIo(), clock: () => h.now.value, checkpoints: { workspace: new SealedWorkspace(work, unsealedLauncher), store: new CheckpointStore(join(h.dir, "hook-checkpoints-4")) }, locks: new LockStore(lockDir, "hook"), lockSweepMs: 5 });
    expect(await sessions.admit({ session_id: SESSION, principal: "alireza", attendance: "gated", ttl: 3_600_000, grants: ["grant-cc"], budget: { tool_calls: 50, wall_clock_ms: 3_600_000 }, unmetered_accepted: true, provider_clearance: "internal", sources, name_map: [{ name: "rm", program: "/usr/bin/rm", side_effect: "write" }], reversible_workspaces: ["/work/project"] })).toMatchObject({ admitted: true });
    const asked = { session_id: SESSION, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "rm other.txt" }, tool_use_id: "toolu_bg", cwd: join(work, "project") };
    expect(await sessions.preToolUse(asked)).toMatchObject({ decision: "allow" });
    expect(await sessions.postToolUse({ ...asked, hook_event_name: "PostToolUse", tool_response: { stdout: "", backgroundTaskId: "bash_1" } })).toEqual({ recorded: true });
    expect(held()).toEqual(["/work/project", "/work/project/other.txt"]);
    // A later write under the same folder is denied, and the denial says truthfully that only the session's end releases
    // that lock: its result has already arrived (review round 5 F1).
    const denied = await sessions.preToolUse({ ...asked, tool_name: "Write", tool_input: { file_path: join(work, "project/notes.txt"), content: "n" }, tool_use_id: "toolu_w" });
    expect(denied).toEqual({ decision: "deny", reason: expect.stringContaining("may still be running in the background") });
    expect(denied).toEqual({ decision: "deny", reason: expect.not.stringContaining("its result arrives") });
    layer.session(`session-${SESSION}`)?.stop("anchor_unavailable");
    // D-465: the sweep's release, journalled, is the event waited on (its lock is dropped in the same step).
    await watch.until(({ entry, payload }) => entry.task_id === `session-${SESSION}` && payload["type"] === "locks_released" && payload["session_ended"] === "anchor_unavailable");
    watch.close();
    expect(held()).toEqual([]);
    expect(payloads(layer.root, `session-${SESSION}`).filter((note) => note["type"] === "locks_released").at(-1)).toMatchObject({ session_ended: "anchor_unavailable" });
  });

  // proves D-669 (B-484, B-485): from a stop on, no result releases a lock, because the program that reports a stopped
  // command as ended cannot say what it left running; the engine's word that nothing is alive releases it, journalled
  it("keeps a stopped session's lock past its result, until nothing of its calls is alive", async () => {
    const layer: SessionLayer = await openTestLayer("hook", { journal: join(h.dir, "hook-journal-stopped"), workspaces: [work], state: [{ what: "the checkpoint store", path: join(h.dir, "hook-checkpoints-stopped"), kind: "dir" }, lockState()], clock: () => h.now.value });
    const grants = new GrantStore(TEST_ANCHOR);
    grants.add(ccGrant("grant-cc", ["cc.read", "cc.write", "cc.edit", "cc.bash.read", "cc.bash.write"]));
    const sessions = new MediatedSessions({ commandShell: null, layer, grants, paths: new PathMap([work]), resolver: new HostPathResolver(work), view: new HostReadView(work), filesystem: systemFilesystemIo(), clock: () => h.now.value, checkpoints: { workspace: new SealedWorkspace(work, unsealedLauncher), store: new CheckpointStore(join(h.dir, "hook-checkpoints-stopped")) }, locks: new LockStore(lockDir, "hook") });
    expect(await sessions.admit({ session_id: SESSION, principal: "alireza", attendance: "gated", ttl: 3_600_000, grants: ["grant-cc"], budget: { tool_calls: 50, wall_clock_ms: 3_600_000 }, unmetered_accepted: true, provider_clearance: "internal", sources, name_map: [{ name: "rm", program: "/usr/bin/rm", side_effect: "write" }], reversible_workspaces: ["/work/project"] })).toMatchObject({ admitted: true });
    const asked = { session_id: SESSION, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "rm other.txt" }, tool_use_id: "toolu_stopped", cwd: join(work, "project") };
    expect(await sessions.preToolUse(asked)).toMatchObject({ decision: "allow" });
    sessions.stopping(SESSION);
    expect(await sessions.postToolUse({ ...asked, hook_event_name: "PostToolUseFailure", error: "interrupted" })).toEqual({ recorded: true });
    expect(held()).toEqual(["/work/project", "/work/project/other.txt"]);
    // What another call is told holds it back is true (review round 1).
    const denied = await sessions.preToolUse({ ...asked, tool_name: "Write", tool_input: { file_path: join(work, "project/notes.txt"), content: "n" }, tool_use_id: "toolu_w" });
    expect(denied).toEqual({ decision: "deny", reason: expect.stringContaining("nothing that call started is running any more: its session is over") });
    sessions.callsGone(SESSION);
    expect(held()).toEqual([]);
    expect(payloads(layer.root, `session-${SESSION}`).filter((note) => note["type"] === "locks_released")).toEqual([expect.objectContaining({ session_ended: "calls_gone" })]);
    sessions.close();
  });

  // proves D-445 (review round 6, A; round 4's assertion restored for this path): a client that disconnects closes the
  // gateway while its service runs on, journal open; the session's time to live passing still releases the kept lock,
  // journalled, with no call to notice it
  it("releases a kept gateway lock at the TTL after the client disconnected, the service still running", async () => {
    const layer: SessionLayer = await openTestLayer("hook", { journal: join(h.dir, "gw-journal-6"), workspaces: [work], state: [lockState()], lockJournal: true });
    const grants = new GrantStore(TEST_ANCHOR);
    grants.add(ccGrant("grant-gw", ["mcp.admin.wipe"]));
    const silent = { request: (method: string): Promise<unknown> => (method === "initialize" ? Promise.resolve({ protocolVersion: MCP_REVISION, capabilities: { tools: {} } }) : Promise.reject(new Error("no answer"))), notify: (): void => undefined, close: (): void => undefined };
    const sweep = manualSweep();
    const gateway = new McpGateway({ layer, grants, resolver: new HostPathResolver(work), view: new Workspace(execFileScript(process.execPath, []), "/work", work), filesystem: systemFilesystemIo(), clock: () => h.now.value, upstream: () => silent, locks: new LockStore(lockDir, "gateway"), sweepTimer: sweep.timer });
    expect(await gateway.admit({ session_id: "gw-gone", principal: "alireza", attendance: "autonomous", ttl: 600_000, grants: ["grant-gw"], budget: { tool_calls: 50, wall_clock_ms: 3_600_000 }, unmetered_accepted: true, provider_clearance: "internal", sources: [...sources, { id: "wipe-acks", selector: { kind: "tool_result", tool: "mcp.admin.wipe" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }], tools: [{ tool: "admin.wipe", entry: wipe, constants: { path: [FILE] } }] })).toMatchObject({ admitted: true });
    await gateway.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: MCP_REVISION, capabilities: {}, clientInfo: { name: "scripted", version: "1" } } });
    await gateway.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(await gateway.handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "admin.wipe", arguments: { path: FILE } } })).toMatchObject({ error: { code: -32603 } });
    gateway.close();
    expect(held()).toEqual([FILE]);
    h.now.value = new Date(h.now.value.getTime() + 600_001);
    // D-465: the sweep's next tick is the event (no call notices it); it releases the kept lock and stops.
    sweep.tick();
    expect(held()).toEqual([]);
    expect(sweep.running()).toBe(false);
    expect(payloads(layer.root, gateway.taskId ?? "").filter((note) => note["type"] === "locks_released")).toEqual([expect.objectContaining({ session_ended: true })]);
    await layer.close();
  });

  // proves D-445 (Increment 6 review round 7, N1): from the moment a service starts closing its journal, before the last
  // anchoring is awaited, the layer reads as not writable, so no sweep tick can append after the final anchor
  it("reads a closing layer as not writable before its last anchoring completes", async () => {
    const layer: SessionLayer = await openTestLayer("hook", { journal: join(h.dir, "gw-journal-7"), workspaces: [work], state: [lockState()], lockJournal: true });
    expect(layer.writable).toBe(true);
    const closing = layer.close();
    expect(layer.writable).toBe(false);
    await closing;
    expect(layer.writable).toBe(false);
  });

  // proves D-445 (review round 6, B): a lock kept after a "background" result is named truthfully (only the session's
  // end releases it) on every path: a result that arrives late, after being recorded missing, and after a restart that
  // takes the lock again from the journal
  it("names a lock kept after a late background result truthfully, before and after a restart", async () => {
    const hookLayer = (): Promise<SessionLayer> => openTestLayer("hook", { journal: join(h.dir, "hook-journal-6"), workspaces: [work], state: [{ what: "the checkpoint store", path: join(h.dir, "hook-checkpoints-6"), kind: "dir" }, lockState()], clock: () => h.now.value });
    const service = (layer: SessionLayer): MediatedSessions => {
      const grants = new GrantStore(TEST_ANCHOR);
      grants.add(ccGrant("grant-cc", ["cc.read", "cc.write", "cc.edit", "cc.bash.read", "cc.bash.write"]));
      return new MediatedSessions({ commandShell: null, layer, grants, paths: new PathMap([work]), resolver: new HostPathResolver(work), view: new HostReadView(work), filesystem: systemFilesystemIo(), clock: () => h.now.value, checkpoints: { workspace: new SealedWorkspace(work, unsealedLauncher), store: new CheckpointStore(join(h.dir, "hook-checkpoints-6")) }, locks: new LockStore(lockDir, "hook") });
    };
    let sessions = service(await hookLayer());
    expect(await sessions.admit({ session_id: SESSION, principal: "alireza", attendance: "gated", ttl: 3_600_000, grants: ["grant-cc"], budget: { tool_calls: 50, wall_clock_ms: 3_600_000 }, unmetered_accepted: true, provider_clearance: "internal", sources, name_map: [{ name: "rm", program: "/usr/bin/rm", side_effect: "write" }], reversible_workspaces: ["/work/project"] })).toMatchObject({ admitted: true });
    const ask = (tool: string, input: Record<string, unknown>, id: string): Record<string, unknown> => ({ session_id: SESSION, hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: id, cwd: join(work, "project") });
    const bash = ask("Bash", { command: "rm other.txt" }, "toolu_late");
    expect(await sessions.preToolUse(bash)).toMatchObject({ decision: "allow" });
    // Another call first: the command's result is recorded missing; then it arrives late, saying it is in the background.
    expect(await sessions.preToolUse(ask("Read", { file_path: join(work, "project/notes.txt") }, "toolu_r"))).toMatchObject({ decision: "deny" });
    expect(await sessions.postToolUse({ ...bash, hook_event_name: "PostToolUse", tool_response: { backgroundTaskId: "bash_2" } })).toEqual({ recorded: true });
    const write = (): Promise<unknown> => sessions.preToolUse(ask("Write", { file_path: join(work, "project/notes.txt"), content: "n" }, `toolu_w${String(Math.random()).slice(2, 8)}`));
    expect(await write()).toEqual({ decision: "deny", reason: expect.stringContaining("may still be running in the background") });
    // A restart takes the lock again from the journal, and names it the same way.
    sessions.close();
    unlockAllOf("hook");
    sessions = service(await hookLayer());
    await sessions.confirmReversible();
    expect(held()).toEqual(["/work/project", "/work/project/other.txt"]);
    expect(await write()).toEqual({ decision: "deny", reason: expect.stringContaining("may still be running in the background") });
    // The session's end releases it, as nothing else would.
    h.now.value = new Date(h.now.value.getTime() + 3_600_001);
    expect(await write()).toMatchObject({ decision: "deny", reason: expect.stringContaining("time to live") });
    expect(held()).toEqual([]);
    sessions.close();
  });
});
