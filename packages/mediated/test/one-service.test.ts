import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SIDE_EFFECTS, type SideEffect } from "../../contracts/src/index.js";
import { DecisionQueue, GrantStore, HostPathResolver, HostReadView, type Presentation, type QueueItem, type SessionLayer, Workspace, execFileScript } from "../../enforcement/src/index.js";
import { MemoryAnchorSink, testAnchoring, testJournalKey } from "../../enforcement/test/anchoring.js";
import { openTestLayer } from "../../enforcement/test/layer.js";
import { TEST_ANCHOR, signed } from "../../enforcement/test/test-keys.js";
import { readPayload, readTrajectory } from "../../journal/src/index.js";
import { systemFilesystemIo } from "../src/filesystem.js";
import { MCP_REVISION, McpGateway } from "../src/gateway.js";
import { StdioUpstream } from "../src/gateway-stdio.js";
import { serviceSideEffect } from "../src/hook-serve.js";
import { MediatedSessions, PathMap, claudeCodeSideEffects } from "../src/session.js";

/**
 * D-457 (director ruling A, option 1), Increment 10: one JUNO service owns one journal and hosts every mode on it. A
 * gateway-mode park reaches the one decision queue, its budget and its digest exactly as a hook-mode park does, in the
 * same run and across a restart. Both modes here are the real ones (MediatedSessions for Claude Code's hook, McpGateway
 * with the test MCP server for the gateway) on the one layer, as `juno hook serve --gateway-session` wires them; the
 * queue is the service's one queue on that layer, on an injected clock.
 */

const SERVER = fileURLToPath(new URL("../../../test/mcp/test-server.mjs", import.meta.url));
const PRINCIPAL = "alireza";
const SESSION = "0b6c2f6e-1d4e-4f6a-9a51-3c2f9b7d8e10";
const T0 = Date.parse("2026-12-01T09:00:00Z");
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

let dir: string;
let work: string;
let now: number;
let layer: SessionLayer;
let sent: Presentation[];
const sink = new MemoryAnchorSink();
const journalKey = testJournalKey();

function grant(id: string, capabilities: readonly string[]): Record<string, unknown> {
  return signed({ id, principal: PRINCIPAL, capability_selector: { capabilities: [...capabilities] }, resource_scope: [{ kind: "path", prefix: "/work/project" }], data_class_bounds: { max_sensitivity: "secret", min_integrity: "untrusted" }, issuance: "preissued", issued_by: PRINCIPAL, issued_at: new Date(T0 - MIN).toISOString(), expires_at: new Date(T0 + 7 * DAY).toISOString(), max_invocations: 100, attenuation_parent: null, revoked_at: null });
}

const SOURCES = [{ id: "project", selector: { kind: "path" as const, prefix: "/work/project" }, data_class: { sensitivity: "internal" as const, integrity: "untrusted" as const } }];

/** The one service's layer on the one journal; the same anchoring each start, as one installation has. */
async function start(): Promise<SessionLayer> {
  return openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], clock: () => new Date(now), journalOptions: { clock: () => new Date(now) }, anchoring: testAnchoring({ sink, journalKey }) });
}

/** The service's one queue, judging side effects by the service's one function over its modes (D-457, D-413). */
function queue(on: SessionLayer, gateway: McpGateway): DecisionQueue {
  return new DecisionQueue(on, { notifier: { send: (presentation) => { sent.push(presentation); } }, sideEffect: serviceSideEffect({ ownLoop: null, claudeCode: claudeCodeSideEffects(), gateway }), utcOffsetMinutes: 0 });
}

/** The service's one grant store, holding the hook's grant and the gateway's, as `juno hook serve` loads them. */
function grants(): GrantStore {
  const store = new GrantStore(TEST_ANCHOR);
  store.add(grant("grant-cc", ["cc.read", "cc.write"]));
  store.add(grant("grant-gw", ["mcp.files.read"]));
  return store;
}

/** A Claude Code session whose Write outside its grant parks scope_violation: the hook mode's park. */
async function hookPark(on: SessionLayer, store: GrantStore): Promise<void> {
  const sessions = new MediatedSessions({ layer: on, grants: store, paths: new PathMap([work]), resolver: new HostPathResolver(work), view: new HostReadView(work), filesystem: systemFilesystemIo(), clock: () => new Date(now) });
  expect(await sessions.admit({ session_id: SESSION, principal: PRINCIPAL, attendance: "gated", ttl: 3 * DAY, grants: ["grant-cc"], budget: { tool_calls: 50, wall_clock_ms: 3 * DAY }, unmetered_accepted: true, provider_clearance: "internal", sources: SOURCES, name_map: [] })).toMatchObject({ admitted: true });
  const decision = await sessions.preToolUse({ session_id: SESSION, hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: join(work, "elsewhere", "x.txt"), content: "x" }, tool_use_id: "toolu_1", cwd: join(work, "project") });
  expect(decision).toMatchObject({ decision: "deny", reason: expect.stringContaining("scope_violation") });
  sessions.close();
}

const READ = { capability: { id: "mcp.files.read", interface: { path: { type: { kind: "path" }, role: "data", data_effect: "target" } }, providers: ["gateway.mcp"], side_effect: "read", isolation_tier: 1, max_input_sensitivity: "internal", min_argument_integrity: "operator", output_class: { sensitivity: "input", integrity: "untrusted" }, cost_model: { expected_cost: 0, expected_latency_ms: 100, cost_of_failure: 0 } } };
const GATEWAY_SESSION = { session_id: "gw-1", principal: PRINCIPAL, attendance: "autonomous" as const, ttl: 3 * DAY, grants: ["grant-gw"], budget: { tool_calls: 50, wall_clock_ms: 3 * DAY }, unmetered_accepted: true as const, provider_clearance: "internal" as const, sources: SOURCES, tools: [{ tool: "files.read", entry: READ, reads: "path" }] };

/** The gateway mode on the one layer, its session admitted (or, after a restart, resumed from the journal). */
async function gatewayOn(on: SessionLayer, store: GrantStore): Promise<McpGateway> {
  const gateway = new McpGateway({ layer: on, grants: store, resolver: new HostPathResolver(work), view: new Workspace(execFileScript(process.execPath, []), "/work", work), filesystem: systemFilesystemIo(), clock: () => new Date(now), upstream: (refused) => new StdioUpstream(process.execPath, [SERVER, work, join(dir, "server-record.jsonl")], { refused, timeoutMs: 10_000 }) });
  expect(await gateway.admit(GATEWAY_SESSION)).toMatchObject({ admitted: true });
  return gateway;
}

/** A gateway call reading outside its grant parks scope_violation: the gateway mode's park, never forwarded. */
async function gatewayPark(gateway: McpGateway): Promise<void> {
  await gateway.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: MCP_REVISION, capabilities: {}, clientInfo: { name: "scripted", version: "1" } } });
  await gateway.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
  expect(await gateway.handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "files.read", arguments: { path: "/work/other/x.txt" } } })).toMatchObject({ result: { isError: true, content: [{ text: expect.stringContaining("scope_violation") }] } });
}

const parksOf = (on: SessionLayer, record: string): Record<string, unknown>[] =>
  readTrajectory(on.root, record).filter((entry) => entry.kind === "park").map((entry) => {
    const blob = readPayload(on.root, entry.payload_ref);
    return blob.status === "present" ? (JSON.parse(new TextDecoder().decode(blob.bytes)) as Record<string, unknown>) : {};
  });

/** What the queue holds of an item, beside its id and record: the two modes' items must agree on all of it. */
const shape = (item: QueueItem | undefined): Partial<QueueItem> | undefined =>
  item === undefined ? undefined : Object.fromEntries(Object.entries(item).filter(([key]) => !["id", "record", "park_seq"].includes(key)));

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-one-service-"));
  work = join(dir, "work");
  mkdirSync(join(work, "project"), { recursive: true });
  mkdirSync(join(work, "elsewhere"));
  mkdirSync(join(work, "other"));
  writeFileSync(join(work, "other", "x.txt"), "elsewhere\n");
  now = T0;
  sent = [];
  layer = await start();
});

afterEach(async () => {
  await layer.close().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
});

describe("D-457: one service, one journal, one queue for every mode", () => {
  // proves D-457 (director ruling A's condition, D-454): a gateway-mode park and a hook-mode park, each from its real
  // mode on the one service's layer, reach the one queue as items of the same shape (informational, the call already
  // denied, D-306); the day's digest lists both, counted against the one budget; and after a restart the queue rebuilt
  // from the one journal holds the same items and the same sent messages, so the budget still holds and nothing is
  // sent twice
  it("queues a gateway park exactly as a hook park, digests both, and keeps both across a restart", async () => {
    const store = grants();
    await hookPark(layer, store);
    const gw = await gatewayOn(layer, store);
    await gatewayPark(gw);
    // Both parks are records of the one journal, each with its own mode's answer.
    expect(parksOf(layer, `session-${SESSION}`)).toMatchObject([{ reason: "scope_violation", mode: "hook", answer: "deny" }]);
    expect(parksOf(layer, "gateway-gw-1")).toMatchObject([{ reason: "scope_violation", mode: "gateway", answer: "isError" }]);

    const first = queue(layer, gw);
    first.tick(now);
    const items = first.items();
    expect(items.map((item) => item.record).toSorted()).toEqual(["gateway-gw-1", `session-${SESSION}`]);
    const hook = items.find((item) => item.record === `session-${SESSION}`);
    const gateway = items.find((item) => item.record === "gateway-gw-1");
    expect(shape(gateway)).toEqual(shape(hook));
    expect(hook).toMatchObject({ informational: true, irreversible: false, reason: "scope_violation" });
    // The console's view: the same status for each.
    const view = first.view(now);
    expect(view.find((item) => item.record === "gateway-gw-1")?.status).toEqual(view.find((item) => item.record === `session-${SESSION}`)?.status);
    // Nothing irreversible, so nothing is sent before the digest; the digest (18:00) lists both, in the reserved slot.
    expect(sent).toEqual([]);
    for (now = T0; now <= Date.parse("2026-12-01T18:00:00Z"); now += 10 * MIN) first.tick(now);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "digest", slot: "reserved" });
    expect(sent[0]?.items.map((item) => item.id).toSorted()).toEqual(items.map((item) => item.id).toSorted());
    expect(sent[0]?.items.find((item) => item.id === gateway?.id)?.informational).toBe(true);

    // The service restarts on the same journal: the rebuilt queue holds both items and the digest already sent.
    gw.close();
    await layer.close();
    layer = await start();
    const second = queue(layer, await gatewayOn(layer, grants()));
    second.tick(now);
    expect(second.items()).toEqual(first.items());
    expect(second.sent()).toEqual(first.sent());
    // The rest of that day sends nothing more: the one budget counted the digest, whichever mode's parks it held.
    for (const stop = now + 12 * 60 * MIN; now <= stop; now += 10 * MIN) second.tick(now);
    expect(sent).toHaveLength(1);
  }, 30_000);
});

describe("D-459 (review round 1 F2 of PR #89): one side effect per capability for the whole service", () => {
  const answer = fc.constantFrom<SideEffect | null>(null, ...SIDE_EFFECTS);
  // proves D-413, D-316: whatever each mode says of a capability id, the service's one answer is the most severe of
  // them, and null only when no mode knows it; a gateway tool reusing another mode's id is never shown or queued as less
  // than either says
  it("answers the most severe side effect any mode gives, for every combination", () => {
    fc.assert(
      fc.property(answer, answer, answer, (own, claude, gateway) => {
        const decide = serviceSideEffect({ ownLoop: { sideEffect: () => own }, claudeCode: new Map(claude === null ? [] : [["x.cap", claude]]), gateway: { sideEffect: () => gateway } });
        const given = [own, claude, gateway].filter((value): value is SideEffect => value !== null);
        const worst = given.length === 0 ? null : (SIDE_EFFECTS[Math.max(...given.map((value) => SIDE_EFFECTS.indexOf(value)))] ?? null);
        expect(decide("x.cap")).toBe(worst);
      }),
    );
    // The case the review named: a gateway tool declaring Claude Code's `cc.write` as irreversible.
    expect(serviceSideEffect({ ownLoop: null, claudeCode: claudeCodeSideEffects(), gateway: { sideEffect: (id) => (id === "cc.write" ? "irreversible" : null) } })("cc.write")).toBe("irreversible");
  });
});
