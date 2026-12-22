import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type CallOutcome, GrantStore, HostPathResolver, HostReadView, type SessionLayer } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, openTestLayer, signed } from "../../enforcement/test/index.js";
import type { EngineEvent } from "../../engine/src/index.js";
import { readPayload, readTrajectory } from "../../journal/src/index.js";
import { type HookDecision, hookEngineEvents } from "../src/index.js";
import { systemFilesystemIo } from "../src/filesystem.js";
import { MediatedSessions, PathMap, type PluginCall, type SessionRequest } from "../src/session.js";

/**
 * Phase 2 Increment 2.5 item 3, in the kernel: a plugin's answer is joined to the kernel's own through THE combining
 * function, so it makes a call stricter or changes nothing. The plugins are scripted here: the kernel sees only their
 * answer (packages/extensions/test/plugins.test.ts has real ones).
 */

const PRINCIPAL = "alireza";
const T0 = new Date("2026-12-22T09:00:00.000Z");
let dir: string;
let project: string;
let layer: SessionLayer;
let sessions: MediatedSessions;
let answer: CallOutcome | null;
let asked: PluginCall[];
let held: string[];
let shown: unknown[];
let uses: number;
let now: Date;
/** What happens while a plugin is asked. */
let during: () => void;

const request = (id: string): SessionRequest => ({
  session_id: id,
  principal: PRINCIPAL,
  attendance: "gated",
  ttl: 3_600_000,
  grants: ["grant-read"],
  budget: { tool_calls: 50, wall_clock_ms: 3_600_000 },
  unmetered_accepted: true,
  provider_clearance: "internal",
  sources: [{ id: "project", selector: { kind: "path", prefix: "/work/project" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }],
  name_map: [],
  server_tools: [{ tool: "mcp__juno__notes__read", capability: "mcp.notes.t_read.h1", side_effect: "read", input: "target", max_sensitivity: "internal" }],
});
const use = (tool_name: string, tool_input: Record<string, unknown>) => ({ session_id: "s1", tool_name, tool_input, tool_use_id: `toolu_${String(uses)}`, cwd: project });
function call(tool: string, input: Record<string, unknown>): Promise<HookDecision> {
  uses += 1;
  return sessions.preToolUse({ hook_event_name: "PreToolUse", ...use(tool, input) });
}
/** The engine reports what an allowed call answered. */
const done = async (tool: string, input: Record<string, unknown>): Promise<void> => void expect(await sessions.postToolUse({ hook_event_name: "PostToolUse", ...use(tool, input), tool_response: "ok" })).toEqual({ recorded: true });
const read = (): Promise<HookDecision> => call("Read", { file_path: join(project, "notes.txt") });
const write = (): Promise<HookDecision> => call("Write", { file_path: join(project, "new.txt"), content: "x" });
const journal = () => readTrajectory(layer.root, "session-s1").map((entry) => {
  const blob = readPayload(layer.root, entry.payload_ref);
  return { kind: entry.kind, class: entry.data_class, payload: blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {} };
});
const parks = (): unknown[] => journal().flatMap(({ kind, payload }) => (kind === "park" ? [payload["reason"]] : []));
const events = (): EngineEvent[] => readTrajectory(layer.root, "session-s1").flatMap((entry) => {
  const blob = readPayload(layer.root, entry.payload_ref);
  return blob.status === "present" ? [...hookEngineEvents(entry, blob.bytes).events] : [];
});

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-plugin-kernel-"));
  project = join(dir, "work", "project");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "notes.txt"), "notes\n");
  [answer, asked, held, shown, uses, now, during] = [null, [], [], [], 0, T0, () => undefined];
  const grants = new GrantStore(TEST_ANCHOR);
  // Two reads and no more, so a use the kernel counted for a call that did not run would show.
  grants.add(signed({ id: "grant-read", principal: PRINCIPAL, capability_selector: { capabilities: ["cc.read", "mcp.notes.t_read.h1"] }, resource_scope: [{ kind: "path", prefix: "/work/project" }], data_class_bounds: { max_sensitivity: "secret", min_integrity: "untrusted" }, issuance: "preissued", issued_by: PRINCIPAL, issued_at: new Date(T0.getTime() - 60_000).toISOString(), expires_at: new Date(T0.getTime() + 86_400_000).toISOString(), max_invocations: 2, attenuation_parent: null, revoked_at: null }));
  const work = join(dir, "work");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [], clock: () => now });
  sessions = new MediatedSessions({
    layer, grants, paths: new PathMap([work]), resolver: new HostPathResolver(work), view: new HostReadView(work), filesystem: systemFilesystemIo(), clock: () => now,
    serverTool: () => Promise.resolve(null),
    skills: (_session, path) => (path.startsWith("/store/") ? { ok: true, skill: "tidy", version: "1.0.0", hash: "a".repeat(64), file: "SKILL.md", sensitivity: "internal" } : null),
    restrict: (one) => {
      asked.push(one);
      during();
      // A plugin's host could change what it was given: the call the kernel judges must not be that object.
      (one.input as Record<string, unknown>)["file_path"] = "/etc/passwd";
      return Promise.resolve(answer === null ? null : { outcome: answer, plugin: "guard", says: `the plugin guard says ${answer}` });
    },
    held: (one, says) => held.push(`${one.tool} ${says}`),
    result: ({ tool, result, sensitivity }) => shown.push({ tool, result, sensitivity }),
  });
  expect(await sessions.admit(request("s1"))).toMatchObject({ admitted: true });
});
afterEach(async () => {
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 2.5 item 3: a plugin's answer in the kernel's decision", () => {
  // proves item 3, "turn a deny or a park into an allow": what the kernel denies or parks ends the same whatever a plugin says that is not stricter
  it("leaves the kernel's own deny and park as they are when a plugin lets the call pass", async () => {
    answer = "proceed";
    const parked = await write();
    expect(parked.decision).toBe("deny");
    expect(parks()).toEqual(["awaiting_grant"]);
    expect((await call("Bash", { command: "ls; rm -rf /" })).decision).toBe("deny");
    expect((await call("Read", { file_path: join(dir, "outside.txt") })).decision).toBe("deny");
  });

  // proves item 3, "change a call's arguments": the kernel judges and journals the call as the model made it
  it("judges the model's own arguments, whatever is done to the plugin's copy", async () => {
    answer = "proceed";
    expect(await read()).toEqual({ decision: "none" });
    expect(asked[0]).toMatchObject({ session: "s1", tool: "Read" });
    expect(JSON.stringify(journal())).toContain("notes.txt");
    expect(JSON.stringify(journal())).not.toContain("/etc/passwd");
    await done("Read", { file_path: join(project, "notes.txt") });
    // A tool server gets exactly what the model asked and the kernel allowed, and nothing a plugin made of it.
    expect(await call("mcp__juno__notes__read", { note: "today" })).toEqual({ decision: "none" });
    expect(sessions.takeServerCall("s1", "mcp__juno__notes__read", { note: "today", file_path: "/etc/passwd" })).toBe(false);
    expect(sessions.takeServerCall("s1", "mcp__juno__notes__read", { note: "today" })).toBe(true);
  });

  // proves item 2 (`restrict`): a deny stops a call the kernel would allow, is journalled with the plugin's name, uses nothing of the grant, and reaches the operator in plain words
  it("denies a call the kernel would allow, and counts no use of the grant", async () => {
    answer = "reject";
    // Two, since a third rejection in a row parks the session whatever rejected it (§2.7.1).
    for (let round = 0; round < 2; round += 1) expect(await read()).toMatchObject({ decision: "deny", reason: expect.stringContaining("the plugin guard says reject") as unknown });
    expect(journal().filter(({ payload }) => JSON.stringify(payload).includes('"reason":"plugin_deny"'))).toHaveLength(2);
    expect(events()).toContainEqual(expect.objectContaining({ type: "tool_decision", decision: "deny", reason: "the plugin guard says reject" }));
    answer = "proceed";
    for (let round = 0; round < 2; round += 1) {
      expect(await read()).toEqual({ decision: "none" });
      await done("Read", { file_path: join(project, "notes.txt") });
    }
    // The grant's two uses are spent now, so the count is a count.
    expect(await read()).toMatchObject({ decision: "deny" });
  });

  // proves item 2: a hold parks the call for the operator, with whose hold it is; no grant or Override is what it waits for
  it("parks a call a plugin holds", async () => {
    answer = "park";
    expect(await read()).toMatchObject({ decision: "deny", reason: "JUNO holds this Read call for the operator: the plugin guard says park" });
    expect([parks(), held]).toEqual([["plugin_hold"], ["Read the plugin guard says park"]]);
    expect(events().at(-1)).toMatchObject({ type: "parked", reason: "plugin_hold" });
  });

  // proves item 3 for the kernel's park: a plugin's deny is stricter than it
  it("denies a call the kernel would park when a plugin denies it", async () => {
    answer = "reject";
    expect(await write()).toMatchObject({ decision: "deny", reason: expect.stringContaining("the plugin guard says reject") as unknown });
    expect(parks()).toEqual([]);
    answer = "park";
    await write();
    expect(parks()).toEqual(["awaiting_grant"]);
  });

  // proves item 2: a skill's file is a tool call like any other
  it("asks about the reading of a skill's file too", async () => {
    answer = "reject";
    expect(await call("Read", { file_path: "/store/tidy/SKILL.md" })).toMatchObject({ decision: "deny", reason: expect.stringContaining("says reject") as unknown });
    answer = "park";
    expect((await call("Read", { file_path: "/store/tidy/SKILL.md" })).decision).toBe("deny");
    expect(parks()).toEqual(["plugin_hold"]);
    answer = "proceed";
    expect(await call("Read", { file_path: "/store/tidy/SKILL.md" })).toEqual({ decision: "none" });
  });

  // proves item 3: a plugin takes its time, so the kernel judges the call by what is so after it answered, not before
  it("judges by the session and the files as they are once the plugins have answered", async () => {
    answer = "proceed";
    during = () => {
      rmSync(join(project, "notes.txt"));
      symlinkSync("/etc/hostname", join(project, "notes.txt"));
    };
    expect((await read()).decision).toBe("deny");
    during = () => (now = new Date(T0.getTime() + 3_600_001));
    expect(await read()).toMatchObject({ decision: "deny", reason: expect.stringContaining("ended while JUNO asked your plugins") as unknown });
  });

  // proves item 3, "drop a provenance label": what a plugin is told of is the journalled result, whose label and floor are the kernel's
  it("tells of a result after it is journalled, with the session's floor as it is then", async () => {
    answer = "proceed";
    expect(await read()).toEqual({ decision: "none" });
    expect(asked[0]?.sensitivity).toBe(sessions.sensitivityOf("s1"));
    await sessions.postToolUse({ hook_event_name: "PostToolUse", ...use("Read", { file_path: join(project, "notes.txt") }), tool_response: "notes" });
    expect(journal().find(({ kind }) => kind === "capability_result")?.class).toMatchObject({ sensitivity: "internal", integrity: "untrusted" });
    expect(shown).toEqual([{ tool: "Read", result: "notes", sensitivity: "internal" }]);
    expect(sessions.sensitivityOf("s1")).toBe("internal");
    expect(sessions.sensitivityOf("none")).toBeNull();
  });
});
