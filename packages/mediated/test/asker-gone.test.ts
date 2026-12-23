import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GrantStore, HostPathResolver, HostReadView, type SessionLayer, replaySession } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, openTestLayer, signed } from "../../enforcement/test/index.js";
import { readPayload, readTrajectory } from "../../journal/src/index.js";
import { platform } from "../../platform/src/index.js";
import { ASKER_GONE, type HookDecision, hookEngineEvents } from "../src/index.js";
import { systemFilesystemIo } from "../src/filesystem.js";
import { HookService } from "../src/hook-service.js";
import { MediatedSessions, PathMap } from "../src/session.js";

/**
 * D-700 (the director's Phase 2 field finding): a judgement whose asker has gone is never shown or journalled as a call
 * that ran, and does not cost the next call a refusal. A plugin that has not answered yet is what makes JUNO slow here.
 */

const PRINCIPAL = "alireza";
const T0 = new Date("2026-12-23T18:00:00.000Z");
let dir: string;
let project: string;
let layer: SessionLayer;
let sessions: MediatedSessions;
let uses: number;
/** Told when the plugin is asked; the plugin answers once `answer` settles. */
let asked: () => void;
let answer: Promise<null>;

const input = (name = "notes.txt"): Record<string, unknown> => ({ hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Read", tool_input: { file_path: join(project, name) }, tool_use_id: `toolu_${String((uses += 1))}`, cwd: project });
const replay = () => replaySession(readTrajectory(layer.root, "session-s1").map((entry) => {
  const blob = readPayload(layer.root, entry.payload_ref);
  return { entry, payload: blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as unknown) : null };
}));
const notes = (type: string): Record<string, unknown>[] => readTrajectory(layer.root, "session-s1").flatMap((entry) => {
  const blob = readPayload(layer.root, entry.payload_ref);
  const payload = blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {};
  return payload["type"] === type ? [payload] : [];
});
const decisions = (): string[] => readTrajectory(layer.root, "session-s1").flatMap((entry) => {
  const blob = readPayload(layer.root, entry.payload_ref);
  return blob.status === "present" ? hookEngineEvents(entry, blob.bytes).events.flatMap((event) => (event.type === "tool_decision" ? [event.decision] : [])) : [];
});
/** The plugin, held: `reached` settles when JUNO asks it, `release` lets it answer. */
function held(): { readonly reached: Promise<void>; readonly release: () => void } {
  let release = (): void => undefined;
  answer = new Promise((resolve) => (release = () => resolve(null)));
  const reached = new Promise<void>((resolve) => (asked = resolve));
  return { reached, release: () => release() };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-asker-"));
  project = join(dir, "work", "project");
  mkdirSync(project, { recursive: true });
  mkdirSync(join(dir, "run"), { mode: 0o700 });
  writeFileSync(join(project, "notes.txt"), "notes\n");
  [uses, asked, answer] = [0, () => undefined, Promise.resolve(null)];
  const grants = new GrantStore(TEST_ANCHOR);
  grants.add(signed({ id: "grant-read", principal: PRINCIPAL, capability_selector: { capabilities: ["cc.read"] }, resource_scope: [{ kind: "path", prefix: "/work/project" }], data_class_bounds: { max_sensitivity: "secret", min_integrity: "untrusted" }, issuance: "preissued", issued_by: PRINCIPAL, issued_at: new Date(T0.getTime() - 60_000).toISOString(), expires_at: new Date(T0.getTime() + 86_400_000).toISOString(), max_invocations: 9, attenuation_parent: null, revoked_at: null }));
  const work = join(dir, "work");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the hook socket", path: join(dir, "run", "hook.sock"), kind: "socket" }], clock: () => T0 });
  sessions = new MediatedSessions({
    layer, grants, paths: new PathMap([work]), resolver: new HostPathResolver(work), view: new HostReadView(work), filesystem: systemFilesystemIo(), clock: () => T0,
    restrict: () => {
      asked();
      return answer;
    },
  });
  const request = { session_id: "s1", principal: PRINCIPAL, attendance: "gated" as const, ttl: 3_600_000, grants: ["grant-read"], budget: { tool_calls: 50, wall_clock_ms: 3_600_000 }, unmetered_accepted: true, provider_clearance: "internal" as const, sources: [{ id: "project", selector: { kind: "path" as const, prefix: "/work/project" }, data_class: { sensitivity: "internal" as const, integrity: "untrusted" as const } }], name_map: [] };
  expect(await sessions.admit(request)).toMatchObject({ admitted: true });
});
afterEach(async () => {
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

/** The call after it is judged as any other: nothing of the abandoned one is waited for. */
async function nextCallWorks(): Promise<void> {
  answer = Promise.resolve(null);
  const next = input();
  expect(await sessions.preToolUse(next)).toEqual({ decision: "none" });
  expect(await sessions.postToolUse({ ...next, hook_event_name: "PostToolUse", tool_response: "notes" })).toEqual({ recorded: true });
  expect(notes("result_missing")).toEqual([]);
  expect(replay().calls).toMatchObject({ allowed: 1, denied_asker_gone: 1, denied_result_missing: 0 });
  expect(replay().turns).toBe(2);
}

describe("D-700: a call whose asker has gone", () => {
  // proves D-700: the asker goes while JUNO is still judging; nothing is allowed in its name, and the next call works
  it("is never allowed when the asker goes while JUNO judges it", async () => {
    const plugin = held();
    const asker = new AbortController();
    const judged = sessions.preToolUse(input(), { asker: asker.signal });
    await plugin.reached;
    asker.abort();
    plugin.release();
    expect(await judged).toEqual({ decision: "deny", reason: ASKER_GONE });
    expect(notes("asker_gone")).toEqual([{ type: "asker_gone", call_seq: null, tool: "Read", tool_use_id: "toolu_1" }]);
    expect(decisions()).toEqual([]);
    await nextCallWorks();
  });

  // proves D-700: the asker goes after JUNO decided and before it had the answer; the call is taken back in the journal,
  // on the screen, and in what a restarted service rebuilds
  it("is taken back when the asker goes before it had the answer", async () => {
    const call = input();
    expect(await sessions.preToolUse(call)).toEqual({ decision: "none" });
    expect(replay().pending.size).toBe(1);
    sessions.withdraw(call);
    expect(replay().pending.size).toBe(0);
    expect(replay().calls).toMatchObject({ allowed: 0, denied_asker_gone: 1 });
    expect(decisions()).toEqual(["allow", "deny"]);
    // Once: a call whose end is known is left as it is.
    sessions.withdraw(call);
    expect(notes("asker_gone")).toHaveLength(1);
    await nextCallWorks();
  });

  // proves D-700 over the guest hook's own socket: the client closes its connection while JUNO judges, as the
  // installed hook does at its time limit, and JUNO sees it go
  it("is seen when the guest hook gives up and closes its connection", async () => {
    const service = new HookService(sessions);
    const socket = join(dir, "run", "hook.sock");
    await service.listen(socket);
    let answered: Promise<HookDecision> | null = null;
    const gone = new Promise<void>((resolve) => {
      const judge = sessions.preToolUse.bind(sessions);
      sessions.preToolUse = (raw, options) => {
        options?.asker?.addEventListener("abort", () => resolve());
        return (answered = judge(raw, options));
      };
    });
    const plugin = held();
    const client = platform().channels.connect(socket);
    client.write(`${JSON.stringify({ event: "PreToolUse", input: input() })}\n`);
    await plugin.reached;
    client.destroy();
    await gone;
    plugin.release();
    expect(await answered).toEqual({ decision: "deny", reason: ASKER_GONE });
    // A client that sends more than its request is answered for its request alone.
    answer = Promise.resolve(null);
    const said = await new Promise<string>((resolve) => {
      const other = platform().channels.connect(socket);
      let text = "";
      other.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
      other.on("close", () => resolve(text));
      other.write(`${JSON.stringify({ event: "Other", input: {} })}\n${JSON.stringify({ event: "PreToolUse", input: input() })}\n`);
    });
    expect(said.trim().split("\n")).toHaveLength(1);
    await nextCallWorks();
    await service.close();
  });
});
