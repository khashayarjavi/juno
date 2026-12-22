import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GrantStore, HostPathResolver, HostReadView, type SessionLayer, SealedWorkspace } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, openTestLayer, signed, unsealedLauncher } from "../../enforcement/test/index.js";
import { readPayload, readTrajectory } from "../../journal/src/index.js";
import type { SkillReading } from "../../service/src/index.js";
import { projectFolderReader } from "../src/project-folder.js";
import { type HookDecision, MediatedSessions, PathMap, type SessionRequest } from "../src/session.js";
import { systemFilesystemIo } from "../src/filesystem.js";

/**
 * Phase 2 Increment 2.2 item 4 (D-615, D-616): the kernel's judgement of a skill's file, whichever engine asks. The packages'
 * own answer about a path is stood in for (packages/extensions/test/skills.test.ts proves the real one).
 */

const PRINCIPAL = "alireza";
const T0 = new Date("2026-12-22T09:00:00.000Z");
const STORE = "/store/kept";
const HASH = "a".repeat(64);

let dir: string;
let work: string;
let layer: SessionLayer;
let grants: GrantStore;
let sessions: MediatedSessions;
/** What the packages answer for a path of theirs now. */
let answer: SkillReading;
let asked: [string, string][];

const reading: SkillReading = { ok: true, skill: "tidy-notes", version: "1.0.0", hash: HASH, file: "SKILL.md", sensitivity: "internal" };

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

function request(id: string, overrides: Partial<SessionRequest> = {}): SessionRequest {
  return {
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
    ...overrides,
  };
}

const open = async (): Promise<void> => {
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [], clock: () => T0 });
  sessions = new MediatedSessions({
    layer,
    grants,
    paths: new PathMap([work]),
    resolver: new HostPathResolver(work),
    view: new HostReadView(work),
    filesystem: systemFilesystemIo(),
    clock: () => T0,
    skills: (session, path) => {
      if (!path.startsWith("/store/")) return null;
      asked.push([session, path]);
      return answer;
    },
  });
};

let uses = 0;
function pre(session: string, tool: string, input: Record<string, unknown>): Record<string, unknown> {
  uses += 1;
  return { session_id: session, hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: `toolu_${String(uses)}`, cwd: join(work, "project") };
}
const read = (session: string, file = `${STORE}/${HASH}/files/SKILL.md`): Promise<HookDecision> => sessions.preToolUse(pre(session, "Read", { file_path: file }));
const notes = (session: string): Record<string, unknown>[] =>
  readTrajectory(layer.root, `session-${session}`).map((entry) => {
    const blob = readPayload(layer.root, entry.payload_ref);
    return { kind: entry.kind, class: entry.data_class, ...(blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {}) };
  });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-skills-"));
  work = join(dir, "work");
  mkdirSync(join(work, "project"), { recursive: true });
  writeFileSync(join(work, "project", "notes.txt"), "notes\n");
  grants = new GrantStore(TEST_ANCHOR);
  grants.add(grant("grant-read", ["cc.read"]));
  grants.add(grant("grant-write", ["cc.write"]));
  answer = reading;
  asked = [];
  await open();
  expect(await sessions.admit(request("s1"))).toMatchObject({ admitted: true });
});

afterEach(async () => {
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 2.2 item 4: the kernel gives a skill's file, or does not", () => {
  // proves item 4: the read is allowed, journalled with the skill's hash, and asked of the packages for this very session
  it("allows a file of a skill that is on, and journals the skill's hash", async () => {
    expect(await read("s1")).toEqual({ decision: "none" });
    expect(asked).toEqual([["s1", `${STORE}/${HASH}/files/SKILL.md`]]);
    expect(notes("s1").filter(({ type }) => type === "skill_read")).toEqual([expect.objectContaining({ skill: "tidy-notes", version: "1.0.0", hash: HASH, file: "SKILL.md", tool: "Read", reads: "internal" })]);
  });

  // proves P2-R5: what a skill's file says is a result like any other: untrusted
  it("records what it read as untrusted", async () => {
    const asking = pre("s1", "Read", { file_path: `${STORE}/x` });
    await sessions.preToolUse(asking);
    expect(await sessions.postToolUse({ ...asking, hook_event_name: "PostToolUse", tool_response: { ok: true } })).toEqual({ recorded: true });
    expect(notes("s1").filter(({ kind }) => kind === "capability_result")).toEqual([expect.objectContaining({ tool: "Read", outcome: "succeeded", class: expect.objectContaining({ integrity: "untrusted", sensitivity: "internal" }) as unknown })]);
  });

  // proves P2-R1 and P2-R2: a file of a skill that is off, changed or not a skill's is refused with the packages' reason
  it("refuses what the packages refuse", async () => {
    answer = { ok: false, reason: "that is no file of a skill that is on in this project now" };
    expect(await read("s1")).toEqual({ decision: "deny", reason: expect.stringContaining("no file of a skill that is on") });
    expect(notes("s1").filter(({ type }) => type === "skill_read")).toEqual([]);
  });

  // proves item 2: a model does not list or search the packages; and a Read with a field the kernel does not know is refused
  it("refuses a search of the packages, and a malformed read", async () => {
    expect(await sessions.preToolUse(pre("s1", "Grep", { pattern: "x", path: STORE }))).toMatchObject({ decision: "deny", reason: expect.stringContaining("one at a time") });
    expect(await sessions.preToolUse(pre("s1", "Glob", { pattern: "**", path: STORE }))).toMatchObject({ decision: "deny" });
    // Another session: a third refusal in a row would park this one (§2.7.1 A4).
    expect(await sessions.admit(request("s2"))).toMatchObject({ admitted: true });
    expect(await sessions.preToolUse(pre("s2", "Read", { file_path: `${STORE}/x`, sudo: true }))).toMatchObject({ decision: "deny", reason: expect.stringContaining("malformed_call") });
  });

  // proves P2-R2: a skill gives no session a right to read: without a grant for reading files, its file is refused
  it("refuses a session with no grant that lets it read files", async () => {
    expect(await sessions.admit(request("s2", { grants: ["grant-write"] }))).toMatchObject({ admitted: true });
    expect(await read("s2")).toMatchObject({ decision: "deny", reason: expect.stringContaining("no grant") });
  });

  // proves §4.3 V6-7 for skills: nothing above what the session's model may be given
  it("refuses a skill above the clearance of the session's model", async () => {
    answer = { ...reading, sensitivity: "confidential" };
    expect(await read("s1")).toMatchObject({ decision: "deny", reason: expect.stringContaining("service.skills.sensitivity") });
  });

  // proves P2-R1 (only skills): a write into the packages, and an ordinary file, are judged as before
  it("judges every other call as before", async () => {
    expect(await sessions.preToolUse(pre("s1", "Write", { file_path: `${STORE}/x`, content: "x" }))).toMatchObject({ decision: "deny" });
    expect(await sessions.preToolUse(pre("s1", "Read", { file_path: join(work, "project", "notes.txt") }))).toEqual({ decision: "none" });
    expect(asked).toEqual([]);
  });

  // proves D-201 for skills: a service started again still waits for the result of a skill's read, and takes it
  it("rebuilds the read waiting for its result after a restart", async () => {
    const asking = pre("s1", "Read", { file_path: `${STORE}/x` });
    await sessions.preToolUse(asking);
    await layer.close();
    await open();
    expect(await sessions.postToolUse({ ...asking, hook_event_name: "PostToolUse", tool_response: { ok: true } })).toEqual({ recorded: true });
    expect(notes("s1").at(-1)).toMatchObject({ kind: "capability_result", tool: "Read" });
    expect(notes("s1").at(-1)).not.toHaveProperty("without_authorized_call");
  });
});

describe("Increment 2.2 item 5: a project's folder is read only in the sealed context (D-228)", () => {
  // proves D-228 for a project's skills: null when it is not there, its files when it is, a link never followed but named
  it("reads a folder's files, follows no link, and says null for none", async () => {
    const readFolder = projectFolderReader(new SealedWorkspace(work, unsealedLauncher));
    const place = join(work, "project", "skills");
    expect(await readFolder(place)).toBeNull();
    mkdirSync(join(place, "a"), { recursive: true });
    writeFileSync(join(place, "a", "SKILL.md"), "text\n");
    writeFileSync(join(dir, "outside"), "outside\n");
    symlinkSync(join(dir, "outside"), join(place, "a", "link"));
    const found = await readFolder(place);
    expect(found).toMatchObject({ ok: true, files: [{ path: "a/SKILL.md", bytes: Buffer.from("text\n") }] });
    expect(JSON.stringify(found)).not.toContain("outside\\n");
    expect(await readFolder(dir)).toMatchObject({ ok: false });
  });
});
