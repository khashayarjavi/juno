import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GrantStore, HostPathResolver, HostReadView, type SessionLayer } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, openTestLayer, signed } from "../../enforcement/test/index.js";
import { type HookDecision, MediatedSessions, PathMap, type SessionRequest } from "../src/session.js";
import { systemFilesystemIo } from "../src/filesystem.js";

/**
 * Phase 2 Increment 2.3 item 1: a session's own list of tools (its agent's) only narrows what its grant allows, whichever
 * engine asks. A call it leaves out is rejected; a call it holds is judged by the grant as before.
 */

const PRINCIPAL = "alireza";
const T0 = new Date("2026-12-22T09:00:00.000Z");
let dir: string;
let project: string;
let layer: SessionLayer;
let grants: GrantStore;
let sessions: MediatedSessions;

const request = (id: string, tools?: string[]): SessionRequest => ({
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
  ...(tools === undefined ? {} : { tools }),
});

const open = async (): Promise<void> => {
  const work = join(dir, "work");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [], clock: () => T0 });
  sessions = new MediatedSessions({ layer, grants, paths: new PathMap([work]), resolver: new HostPathResolver(work), view: new HostReadView(work), filesystem: systemFilesystemIo(), clock: () => T0, skills: (_session, path) => (path.startsWith("/store/") ? { ok: true, skill: "tidy", version: "1.0.0", hash: "a".repeat(64), file: "SKILL.md", sensitivity: "internal" } : null) });
};

let uses = 0;
function call(session: string, tool: string, input: Record<string, unknown>): Promise<HookDecision> {
  uses += 1;
  return sessions.preToolUse({ session_id: session, hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: `toolu_${String(uses)}`, cwd: project });
}
const read = (session: string, path = join(project, "notes.txt")): Promise<HookDecision> => call(session, "Read", { file_path: path });
const write = (session: string): Promise<HookDecision> => call(session, "Write", { file_path: join(project, "new.txt"), content: "x" });
const LEFT_OUT = { decision: "deny", reason: expect.stringContaining("agent does not have this tool") as unknown };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-agent-tools-"));
  project = join(dir, "work", "project");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "notes.txt"), "notes\n");
  grants = new GrantStore(TEST_ANCHOR);
  grants.add(signed({ id: "grant-read", principal: PRINCIPAL, capability_selector: { capabilities: ["cc.read"] }, resource_scope: [{ kind: "path", prefix: "/work/project" }], data_class_bounds: { max_sensitivity: "secret", min_integrity: "untrusted" }, issuance: "preissued", issued_by: PRINCIPAL, issued_at: new Date(T0.getTime() - 60_000).toISOString(), expires_at: new Date(T0.getTime() + 86_400_000).toISOString(), max_invocations: 100, attenuation_parent: null, revoked_at: null }));
  await open();
});

afterEach(async () => {
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 2.3 item 1: an agent's tools are a limit, never a permission", () => {
  it("rejects a tool the agent does not name, though the grant allows it", async () => {
    expect(await sessions.admit(request("s1", ["Grep"]))).toMatchObject({ admitted: true });
    expect(await read("s1")).toEqual(LEFT_OUT);
    // A skill's file is a read like any other, and so is a tool server's tool a tool.
    expect(await read("s1", "/store/x")).toEqual(LEFT_OUT);
    expect(await sessions.admit(request("s2", []))).toMatchObject({ admitted: true });
    expect(await call("s2", "mcp__files__read", {})).toEqual(LEFT_OUT);
  });

  // proves "an agent asking for a tool beyond the grant gains nothing": the same call ends the same with the claim or without
  it("gives nothing for a tool it names beyond the grant", async () => {
    expect(await sessions.admit(request("plain"))).toMatchObject({ admitted: true });
    expect(await sessions.admit(request("claims", ["Read", "Write", "Bash", "WebFetch", "mcp__files__read"]))).toMatchObject({ admitted: true });
    for (const ask of [write, (session: string) => call(session, "Bash", { command: "ls" }), (session: string) => call(session, "WebFetch", { url: "https://example.com", prompt: "x" }), (session: string) => call(session, "mcp__files__read", {})]) {
      const without = await ask("plain");
      expect(without.decision).toBe("deny");
      expect(await ask("claims")).toEqual(without);
    }
  });

  it("lets a call it names through to the grant's judgement", async () => {
    expect(await sessions.admit(request("s1", ["Read"]))).toMatchObject({ admitted: true });
    expect(await read("s1")).toEqual({ decision: "none" });
  });

  // A patch writes and edits, so only an agent with both may send one.
  it("takes a patch only from an agent that writes and edits", async () => {
    const patch = { patch: "*** Begin Patch\n*** Add File: a.txt\n+x\n*** End Patch" };
    expect(await sessions.admit(request("one", ["Edit"]))).toMatchObject({ admitted: true });
    expect(await call("one", "Patch", patch)).toEqual(LEFT_OUT);
    expect(await sessions.admit(request("both", ["Edit", "Write"]))).toMatchObject({ admitted: true });
    expect(await call("both", "Patch", patch)).not.toEqual(LEFT_OUT);
  });

  // proves D-201 for the limit: it is the journal's, so a restart keeps it
  it("keeps the limit across a restart", async () => {
    expect(await sessions.admit(request("s1", ["Grep"]))).toMatchObject({ admitted: true });
    await layer.close();
    await open();
    expect(await read("s1")).toEqual(LEFT_OUT);
  });
});
