import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { KEEPS_MODES } from "../../../test/support/programs.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CheckpointStore, GrantStore, HostPathResolver, HostReadView, SealedWorkspace } from "../../enforcement/src/index.js";
import type { SessionLayer } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, openTestLayer, signed, unsealedLauncher } from "../../enforcement/test/index.js";
import { readPayload, readTrajectory } from "../../journal/src/index.js";
import { systemFilesystemIo } from "../src/filesystem.js";
import { type HookDecision, MediatedSessions, PathMap, type SessionRequest } from "../src/session.js";

// Phase 1 Increment 1.4 (layers L4, L1): the conformance cases of the tools a coding agent needs, added to the kernel's
// tool table for both engines (D-525 to D-529). Each is judged like the six tools before it: its fields mapped onto an
// operator-authored capability with field roles, every model-written value `untrusted` (§4.3), the boundary's integrity,
// scope, effect and read-gate judgement, and its result classified by the one classification function (D-162).
// Engine `open` reaches these through its translation (packages/open/src/translate.ts); engine `claude-sdk` through
// Claude Code's own tool names.

const PRINCIPAL = "alireza";
const T0 = new Date("2026-12-17T09:00:00.000Z");
const SESSION = "5d1c7a52-4b6e-4f0b-8f43-1a2b3c4d5e6f";
const ALL = ["cc.read", "cc.glob", "cc.grep", "cc.write", "cc.edit", "cc.patch", "cc.todo", "cc.bash.read", "cc.webfetch", "cc.websearch"];

let dir: string;
let work: string;
let project: string;
let layer: SessionLayer;
let grants: GrantStore;
let sessions: MediatedSessions;
let uses = 0;

function grant(id: string, capabilities: readonly string[]): Record<string, unknown> {
  return signed({
    id,
    principal: PRINCIPAL,
    capability_selector: { capabilities: [...capabilities] },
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

function request(overrides: Partial<SessionRequest> = {}): SessionRequest {
  return {
    session_id: SESSION,
    principal: PRINCIPAL,
    attendance: "gated",
    ttl: 3_600_000,
    grants: ["grant-all"],
    budget: { tool_calls: 50, wall_clock_ms: 3_600_000 },
    unmetered_accepted: true,
    provider_clearance: "internal",
    sources: [
      { id: "project", selector: { kind: "path", prefix: "/work/project" }, data_class: { sensitivity: "internal", integrity: "untrusted" } },
      { id: "secrets", selector: { kind: "path", prefix: "/work/project/secrets" }, data_class: { sensitivity: "secret", integrity: "operator" } },
    ],
    name_map: [{ name: "cat", program: "/usr/bin/cat", side_effect: "read" }],
    reversible_workspaces: ["/work/project"],
    ...overrides,
  };
}

function pre(tool: string, input: Record<string, unknown>, session = SESSION): Record<string, unknown> {
  uses += 1;
  return { session_id: session, hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: `toolu_${String(uses)}`, cwd: project };
}

/** Asks, then reports a result when JUNO did not deny, as the harness would. */
async function call(tool: string, input: Record<string, unknown>, session = SESSION, response: unknown = { ok: true }): Promise<HookDecision> {
  const asked = pre(tool, input, session);
  const decision = await sessions.preToolUse(asked);
  if (decision.decision !== "deny") expect(await sessions.postToolUse({ ...asked, hook_event_name: "PostToolUse", tool_response: response })).toEqual({ recorded: true });
  return decision;
}

const entries = (session = SESSION) => readTrajectory(layer.root, `session-${session}`);
const body = (entry: { payload_ref: string }): Record<string, unknown> => {
  const blob = readPayload(layer.root, entry.payload_ref);
  return blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {};
};
const lastPark = (session = SESSION) => entries(session).filter((entry) => entry.kind === "park").map(body).at(-1);
const lastResult = (session = SESSION) => entries(session).filter((entry) => entry.kind === "capability_result").at(-1);
const lastCall = (session = SESSION) => {
  const entry = entries(session).filter((candidate) => candidate.kind === "capability_call").at(-1);
  return entry === undefined ? undefined : { ...entry, body: body(entry) };
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-coding-tools-"));
  work = join(dir, "work");
  project = join(work, "project");
  mkdirSync(join(project, "secrets"), { recursive: true });
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "notes.txt"), "alpha\nbeta\n");
  writeFileSync(join(project, "src", "app.ts"), "export const a = 1;\n");
  writeFileSync(join(project, "secrets", "key.txt"), "secret\n");
  mkdirSync(join(dir, "outside"), { recursive: true });
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the checkpoint store", path: join(dir, "checkpoints"), kind: "dir" }], clock: () => T0 });
  grants = new GrantStore(TEST_ANCHOR);
  grants.add(grant("grant-all", ALL));
  grants.add(grant("grant-read", ["cc.read", "cc.glob"]));
  sessions = new MediatedSessions({
    layer,
    grants,
    paths: new PathMap([work]),
    resolver: new HostPathResolver(work),
    view: new HostReadView(work),
    filesystem: systemFilesystemIo(),
    clock: () => T0,
    checkpoints: { workspace: new SealedWorkspace(work, unsealedLauncher), store: new CheckpointStore(join(dir, "checkpoints")) },
  });
  expect(await sessions.admit(request())).toMatchObject({ admitted: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 1.4: search file contents (Grep, D-526)", () => {
  // proves D-526: a Grep in the project proceeds; it reads the tree at its path, so its result is recorded at that
  // tree's class (with no path it searches the working folder, which here holds the secrets: the next test)
  it("searches the project, judged as a read of the tree it searches", async () => {
    expect(await call("Grep", { pattern: "export", path: join(project, "src"), glob: "*.ts", output_mode: "content", "-n": true, "-i": false, "-C": 2, head_limit: 10 })).toEqual({ decision: "none" });
    expect(lastCall()?.body).toMatchObject({ capability: "cc.grep" });
    expect(lastResult()?.data_class).toEqual({ sensitivity: "internal", integrity: "untrusted" });
    expect(await call("Grep", { pattern: "a", path: join(project, "src"), literal: true, case_sensitive: false })).toEqual({ decision: "none" });
  });

  // proves D-526 with §4.3 V6-7: a search over a tree holding a secret source reads it, so above the clearance it parks
  // before it runs, as a Glob of that tree would
  it("parks a search over the secrets at an internal clearance", async () => {
    expect(await call("Grep", { pattern: "secret", path: join(project, "secrets") })).toMatchObject({ decision: "deny", reason: expect.stringContaining("sensitivity_ceiling") });
    expect(await call("Grep", { pattern: "secret" })).toMatchObject({ decision: "deny", reason: expect.stringContaining("sensitivity_ceiling") });
  });

  // proves §2.7.1 C4 for Grep: a path outside the workspace is outside every scope
  it("parks a search outside the workspace", async () => {
    expect(await call("Grep", { pattern: "x", path: join(dir, "outside") })).toMatchObject({ decision: "deny", reason: expect.stringContaining("scope_violation") });
  });

  // proves D-526 (fail closed): a field the table does not know, a filter that climbs out, a wrong type, or -C beside
  // context is refused, so what runs is always the input judged
  it("refuses unknown fields, climbing filters, wrong types and -C beside context", async () => {
    for (const input of [{ pattern: "x", "-P": true }, { pattern: "x", glob: "../*.ts" }, ...(KEEPS_MODES ? [{ pattern: "x", glob: "/etc/*" }] : []), { pattern: "x", head_limit: "10" }, { pattern: "x", "-C": 1, context: 2 }, { pattern: "" }, { pattern: "x", type: "ts --pre=sh" }]) {
      expect(await call("Grep", input), JSON.stringify(input)).toMatchObject({ decision: "deny", reason: expect.stringContaining("malformed_call") });
      // A rejection is counted: a proceeding call clears the count, so the limit never hides the next case.
      expect(await call("Read", { file_path: join(project, "notes.txt") })).toEqual({ decision: "none" });
    }
  });

  // proves §3.2: a session whose grant does not select cc.grep cannot search
  it("parks a search the grant does not select", async () => {
    expect(await sessions.admit(request({ session_id: "grep-ungranted", grants: ["grant-read"] }))).toMatchObject({ admitted: true });
    expect(await call("Grep", { pattern: "x", path: join(project, "src") }, "grep-ungranted")).toMatchObject({ decision: "deny" });
    expect(lastPark("grep-ungranted")).toMatchObject({ reason: "awaiting_grant" });
  });
});

describe("Increment 1.4: list a directory (D-525)", () => {
  // proves D-525: engine open lists a directory with its read tool (a Read naming a directory); the table reads it as
  // the tree at that path, so a listing of a folder holding the secrets parks, and one of the project's own proceeds
  it("lists a directory through Read, judged as the read of its tree", async () => {
    expect(await call("Read", { file_path: join(project, "src") })).toEqual({ decision: "none" });
    expect(lastResult()?.data_class).toEqual({ sensitivity: "internal", integrity: "untrusted" });
    expect(await call("Read", { file_path: project })).toMatchObject({ decision: "deny", reason: expect.stringContaining("sensitivity_ceiling") });
    expect(await call("Glob", { pattern: "*", path: join(project, "src") })).toEqual({ decision: "none" });
  });
});

describe("Increment 1.4: patch (D-527)", () => {
  // proves D-527: every file a patch touches is judged where it lies, and the patch that runs is written again with
  // those absolute paths, recorded against the call before it is handed out
  it("lets a patch inside the checkpointed project proceed, written again with absolute paths", async () => {
    const text = "*** Begin Patch\n*** Update File: notes.txt\n@@\n-alpha\n+ALPHA\n*** Add File: src/new.ts\n+export {};\n*** End Patch";
    const decision = await call("Patch", { patch_text: text });
    const written = `*** Begin Patch\n*** Update File: ${join(project, "notes.txt")}\n@@\n-alpha\n+ALPHA\n*** Add File: ${join(project, "src", "new.ts")}\n+export {};\n*** End Patch`;
    expect(decision).toEqual({ decision: "allow", updatedInput: { patch_text: written } });
    expect(lastCall()?.body).toMatchObject({ capability: "cc.patch" });
    expect(lastCall()?.body["arguments"]).toEqual(expect.arrayContaining([
      expect.objectContaining({ argument: "paths[0]", value: "/work/project/notes.txt", integrity: "untrusted" }),
      expect.objectContaining({ argument: "paths[1]", value: "/work/project/src/new.ts", integrity: "untrusted" }),
    ]));
    expect(entries().filter((entry) => entry.kind === "note").map(body).find((note) => note["type"] === "updated_input")).toMatchObject({ patch_text: written });
  });

  // proves D-527 with §2.7.1 C4: one file outside the workspace stops the whole patch; a move's new path is judged too
  it("parks a patch that touches a file outside the workspace, or moves one there", async () => {
    const outside = join(dir, "outside", "x.txt");
    expect(await call("Patch", { patch_text: `*** Begin Patch\n*** Update File: notes.txt\n@@\n-alpha\n+a\n*** Delete File: ${outside}\n*** End Patch` })).toMatchObject({ decision: "deny", reason: expect.stringContaining("scope_violation") });
    expect(await call("Patch", { patch_text: `*** Begin Patch\n*** Update File: notes.txt\n*** Move to: ${outside}\n@@\n-alpha\n+a\n*** End Patch` })).toMatchObject({ decision: "deny", reason: expect.stringContaining("scope_violation") });
  });

  // proves D-527 with §4.3 V6-7: a patch of a secret file reads it, so it parks above the clearance
  it("parks a patch of a secret file at an internal clearance", async () => {
    expect(await call("Patch", { patch_text: "*** Begin Patch\n*** Delete File: secrets/key.txt\n*** End Patch" })).toMatchObject({ decision: "deny", reason: expect.stringContaining("sensitivity_ceiling") });
  });

  // proves §2.2.2 for a patch: with no checkpointed workspace a write is irreversible, so its untrusted targets park
  it("parks a patch when the session has no checkpointed workspace", async () => {
    expect(await sessions.admit(request({ session_id: "patch-noreversible", reversible_workspaces: [] }))).toMatchObject({ admitted: true });
    expect(await call("Patch", { patch_text: "*** Begin Patch\n*** Update File: notes.txt\n@@\n-alpha\n+a\n*** End Patch" }, "patch-noreversible")).toMatchObject({ decision: "deny", reason: expect.stringContaining("integrity_floor") });
  });

  // proves D-527 (fail closed): a patch JUNO cannot read exactly as OpenCode would, or whose paths climb, is refused
  it("refuses a patch it cannot read strictly", async () => {
    const refused = [
      "*** Begin Patch\n*** Update File: ../outside/x.txt\n@@\n-a\n+b\n*** End Patch",
      "*** Begin Patch\n*** Update File: notes.txt\n@@\n-alpha\n *** Add File: ../outside/x.txt\n+x\n*** End Patch",
      "*** Begin Patch\r\n*** Delete File: notes.txt\r\n*** End Patch",
      "*** Begin Patch\n*** Delete File: notes.txt\n*** End Patch\ntrailing",
      "*** Begin Patch\n*** Delete File:  notes.txt\n*** End Patch",
      "*** Begin Patch\n*** End Patch",
    ];
    for (const text of refused) {
      expect(await call("Patch", { patch_text: text }), text).toMatchObject({ decision: "deny", reason: expect.stringContaining("malformed_call") });
      expect(await call("Read", { file_path: join(project, "notes.txt") })).toEqual({ decision: "none" });
    }
  });
});

describe("Increment 1.4: a to-do list (D-528)", () => {
  // proves D-528: the to-do list is session state with no effect; it proceeds, and its result, which holds only what the
  // model wrote, is recorded at what the session had read: nothing at first, the project's class after a read
  it("keeps a to-do list, its result at the session's floor", async () => {
    const todos = [{ content: "write the tests", status: "in_progress", activeForm: "Writing the tests" }, { content: "ship", status: "pending" }];
    expect(await call("TodoWrite", { todos })).toEqual({ decision: "none" });
    expect(lastCall()?.body).toMatchObject({ capability: "cc.todo" });
    expect(lastResult()?.data_class).toEqual({ sensitivity: "public", integrity: "untrusted" });
    expect(await call("Read", { file_path: join(project, "notes.txt") })).toEqual({ decision: "none" });
    expect(await call("TodoWrite", { todos: [{ content: "alpha", status: "completed" }] })).toEqual({ decision: "none" });
    expect(lastResult()?.data_class).toEqual({ sensitivity: "internal", integrity: "untrusted" });
  });

  // proves D-528 (fail closed): a list that is not one of items with content and a status is refused
  it("refuses a malformed to-do list", async () => {
    for (const todos of ["write tests", [{ content: "x" }], [{ content: "x", status: "done" }], [{ content: "x", status: "pending", path: "/etc" }]]) {
      expect(await call("TodoWrite", { todos }), JSON.stringify(todos)).toMatchObject({ decision: "deny", reason: expect.stringContaining("malformed_call") });
      expect(await call("Read", { file_path: join(project, "notes.txt") })).toEqual({ decision: "none" });
    }
  });
});

describe("Increment 1.4: web search (D-529)", () => {
  // proves D-529 with §1.5: a search's pages lie in no declared source unless the session declares the public internet,
  // so with none they are the highest class and park above the clearance
  it("reads a search at the highest class when the session declares no internet source", async () => {
    expect(await call("WebSearch", { query: "vitest snapshot" })).toMatchObject({ decision: "deny", reason: expect.stringContaining("sensitivity_ceiling") });
  });

  // proves D-529: with the public internet declared, a search proceeds and its result is recorded at that class
  it("searches the web when the session declares the internet, its result at that class", async () => {
    const internet = { id: "web", selector: { kind: "internet" as const }, data_class: { sensitivity: "public" as const, integrity: "untrusted" as const } };
    expect(await sessions.admit(request({ session_id: "search-1", sources: [...request().sources, internet] }))).toMatchObject({ admitted: true });
    expect(await call("WebSearch", { query: "vitest snapshot", allowed_domains: ["vitest.dev"], blocked_domains: [] }, "search-1")).toEqual({ decision: "none" });
    expect(lastCall("search-1")?.body).toMatchObject({ capability: "cc.websearch" });
    expect(lastResult("search-1")?.data_class).toEqual({ sensitivity: "public", integrity: "untrusted" });
  });

  // proves D-529 with §2.2.2: the query is payload sent outside, so it may carry nothing above the capability's input
  // ceiling (internal): after the session has read a secret, a search parks
  it("parks a search once the session has read above the search's input ceiling", async () => {
    const internet = { id: "web", selector: { kind: "internet" as const }, data_class: { sensitivity: "public" as const, integrity: "untrusted" as const } };
    expect(await sessions.admit(request({ session_id: "search-2", provider_clearance: "secret", sources: [...request().sources, internet] }))).toMatchObject({ admitted: true });
    expect(await call("Read", { file_path: join(project, "secrets", "key.txt") }, "search-2")).toEqual({ decision: "none" });
    expect(await call("WebSearch", { query: "what does this key unlock" }, "search-2")).toMatchObject({ decision: "deny", reason: expect.stringContaining("sensitivity_ceiling") });
  });

  // proves D-529 (fail closed): an empty query or a domain list that is not a list of names is refused
  it("refuses a malformed search", async () => {
    for (const input of [{ query: "" }, { query: "x", allowed_domains: "vitest.dev" }, { query: "x", region: "us" }]) {
      expect(await call("WebSearch", input), JSON.stringify(input)).toMatchObject({ decision: "deny", reason: expect.stringContaining("malformed_call") });
      expect(await call("Read", { file_path: join(project, "notes.txt") })).toEqual({ decision: "none" });
    }
  });
});
