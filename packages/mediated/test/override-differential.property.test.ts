import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ATTENDANCES, PARK_REASONS, type ParkReason } from "../../contracts/src/index.js";
import { GrantStore, HostPathResolver, HostReadView, type OverrideSection, type SessionLayer, refusalOf } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/layer.js";
import { TEST_ANCHOR, signed } from "../../enforcement/test/test-keys.js";
import { readTrajectory } from "../../journal/src/index.js";
import { renderAnswer } from "../src/console-cli.js";
import { ConsoleService, connectConsole } from "../src/console-service.js";
import { systemFilesystemIo } from "../src/filesystem.js";
import { MediatedSessions, PathMap, type SessionRequest } from "../src/session.js";
import { NEVER } from "../../../test/support/events.js";

/**
 * Operator ruling D-348 (from D-346): the Override differential test (D-342) over Claude Code (hook) and MCP gateway
 * records, through the real console service. Each state is a real session admitted by `MediatedSessions` whose real
 * call JUNO denied and parked (a hook record), or a gateway record (the gateway has no console of its own in this
 * increment, so its records reach a console only through the journal); over its park, a park of any §6.2 reason,
 * overridable or not, recorded in full or not, may be written. For each, the console's screen and the console's
 * Override agree: no Override words, ever (D-306), and the refusal is the screen's own reason and remedy.
 */

const PRINCIPAL = "alireza";
const T0 = new Date("2026-11-05T09:00:00.000Z");

let dir: string;
let work: string;
let layer: SessionLayer;
let sessions: MediatedSessions;
let service: ConsoleService;
let socketPath: string;
let counter = 0;

function grant(): Record<string, unknown> {
  return signed({
    id: "grant-cc",
    principal: PRINCIPAL,
    capability_selector: { capabilities: ["cc.read", "cc.write"] },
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

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-override-diff-"));
  work = join(dir, "work");
  mkdirSync(join(work, "project"), { recursive: true });
  mkdirSync(join(work, "elsewhere"), { recursive: true });
  writeFileSync(join(work, "project", "notes.txt"), "notes\n");
  writeFileSync(join(work, "elsewhere", "x.txt"), "x\n");
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  socketPath = join(dir, "sock", "console.sock");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the console socket", path: socketPath, kind: "socket" }], clock: () => T0 });
  const grants = new GrantStore(TEST_ANCHOR);
  grants.add(grant());
  sessions = new MediatedSessions({ layer, grants, paths: new PathMap([work]), resolver: new HostPathResolver(work), view: new HostReadView(work), filesystem: systemFilesystemIo(), clock: () => T0 });
  service = new ConsoleService(layer, { challengeTimeoutMs: 1_000, challengeTimer: NEVER });
  await service.listen(socketPath);
});

afterAll(async () => {
  await service.close();
  layer.releaseLock();
  rmSync(dir, { recursive: true, force: true });
});

type State = {
  readonly mode: "hook" | "gateway";
  readonly attendance: (typeof ATTENDANCES)[number];
  /** A park written over the record's own, of any reason, overridable or not, recorded in full or not. */
  readonly written: { readonly reason: ParkReason; readonly overridable: boolean; readonly full: boolean } | null;
};

function sessionRequest(id: string, attendance: State["attendance"]): SessionRequest {
  return {
    session_id: id,
    principal: PRINCIPAL,
    attendance,
    ttl: 3_600_000,
    grants: ["grant-cc"],
    budget: { tool_calls: 50, wall_clock_ms: 3_600_000 },
    unmetered_accepted: true,
    provider_clearance: "internal",
    sources: [{ id: "project", selector: { kind: "path", prefix: "/work/project" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }],
    name_map: [{ name: "cat", program: "/usr/bin/cat", side_effect: "read" }],
  } as SessionRequest;
}

/** Builds the record, presents its last park at the console, sends an Override; answers what was shown and what came back. */
async function attempt(state: State): Promise<{ screen: string; section: OverrideSection; error: string; journalled: boolean } | null> {
  counter += 1;
  const sessionId = `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
  const record = state.mode === "hook" ? `session-${sessionId}` : `gateway-${String(counter)}`;
  if (state.mode === "hook") {
    const admitted = await sessions.admit(sessionRequest(sessionId, state.attendance));
    if (!admitted.admitted) throw new Error(`not admitted: ${JSON.stringify(admitted.failures)}`);
    // A real call JUNO denies and parks: a read outside the session's grant.
    await sessions.preToolUse({ session_id: sessionId, hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: join(work, "elsewhere", "x.txt") }, tool_use_id: `toolu_${String(counter)}`, cwd: join(work, "project") });
  } else {
    layer.append(record, "note", { sensitivity: "internal", integrity: "operator" }, { type: "admission", outcome: "admitted", mode: "gateway", admitted_at: T0.toISOString(), request: { attendance: state.attendance } }, { actor: "juno.gateway" });
    layer.append(record, "park", { sensitivity: "internal", integrity: "derived" }, { reason: "awaiting_grant", overridable: true, mode: "gateway" }, { actor: "juno.gateway" });
  }
  if (state.written !== null) {
    const full = state.written.full ? (state.written.reason === "scope_violation" ? { untrusted: [], grants: [{ grant: "grant-cc", scope: [{ kind: "path", prefix: "/work/project" }], outside: [{ argument: "file_path", path: "/work/elsewhere/x.txt" }] }] } : { aggregate: "confidential", ceiling: "internal", grants: [] }) : {};
    layer.append(record, "park", { sensitivity: "internal", integrity: "derived" }, { reason: state.written.reason, overridable: state.written.overridable, call_point: "executing", mode: state.mode, ...full }, { actor: "juno.test" });
  }
  const seq = readTrajectory(layer.root, record).filter((entry) => entry.kind === "park").at(-1)?.seq;
  if (seq === undefined) return null;
  const consoleSession = await connectConsole(socketPath);
  try {
    const shown = await consoleSession.ask({ view: "present", record, park_seq: seq });
    const presentation = shown["presentation"] as { override: OverrideSection } | undefined;
    if (presentation === undefined) throw new Error(`no presentation: ${JSON.stringify(shown)}`);
    const before = readTrajectory(layer.root, record).length;
    const answer = await consoleSession.ask({ override: { record, park_seq: seq, risk_hash: presentation.override.offered ? presentation.override.risk_hash : "sha256:no-code-is-shown", justification: "the operator's reason" } });
    const journalled = readTrajectory(layer.root, record).length > before;
    return { screen: renderAnswer(shown), section: presentation.override, error: String(answer["error"] ?? ""), journalled };
  } finally {
    consoleSession.close();
  }
}

const state: fc.Arbitrary<State> = fc.record({
  mode: fc.constantFrom("hook" as const, "gateway" as const),
  attendance: fc.constantFrom(...ATTENDANCES),
  written: fc.option(fc.record({ reason: fc.constantFrom(...PARK_REASONS), overridable: fc.boolean(), full: fc.boolean() }), { freq: 2 }),
});

describe("D-348: the screen and the console's Override agree for hook and gateway records", () => {
  // proves D-306, D-334, D-342, D-348: for random hook and gateway records, of every §6.2 reason, overridable or not,
  // recorded in full or not, the console's screen shows no Override words and the console refuses an Override, with
  // the screen's own reason and remedy, journalled in the record
  it("shows no Override words and refuses with the screen's own reason", async () => {
    const modes = new Set<string>();
    await fc.assert(
      fc.asyncProperty(state, async (s) => {
        const result = await attempt(s);
        if (result === null) throw new Error(`no park: ${JSON.stringify(s)}`);
        modes.add(s.mode);
        const label = JSON.stringify(s);
        expect(/risk:|risk hash:|responsibility|none pre-selected|override </.test(result.screen), label).toBe(false);
        expect(result.section.offered, label).toBe(false);
        if (!result.section.offered) {
          expect(result.screen, label).toContain("cannot be overridden");
          expect(result.screen, label).toContain(`why: ${result.section.why}`);
          expect(result.error, label).toBe(`the Override is refused: ${refusalOf(result.section)}`);
        }
        expect(result.journalled, label).toBe(true);
      }),
      { numRuns: 40, examples: [[{ mode: "hook", attendance: "gated", written: null }], [{ mode: "gateway", attendance: "autonomous", written: null }]] },
    );
    expect([...modes].sort()).toEqual(["gateway", "hook"]);
  }, 120_000);
});
