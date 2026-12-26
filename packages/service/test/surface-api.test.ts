import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type LayerInput, ParameterRegistry, ParameterStore } from "../../config/src/index.js";
import type { SessionLayer } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/index.js";
import { type EntryView, SERVICE_EVENT_INPUT_BYTES, SERVICE_PARAMETERS, SERVICE_VIEW_DIFF_LINES, ServiceApiServer, type ServiceClient, SessionManager, connectService, layerJournal, projectAt, toolDiff, toolTarget } from "../src/index.js";
import { ScriptEngine, scriptRegistry } from "./script-engine.js";
import { ENFORCEMENT_PARAMETERS } from "../../enforcement/src/index.js";

/**
 * Phase 1 Increment 1.5 (D-533 to D-535): what the Service API gives a surface so that the surface decides nothing. Each
 * test names the plan item it proves. The surfaces' own tests (the TUI's snapshots) test no logic; this file does.
 */

const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]);

let dir: string;
let work: string;
let socket: string;
let layer: SessionLayer;
let engine: ScriptEngine;
let server: ServiceApiServer | null;
let client: ServiceClient | null;

async function start(base: readonly LayerInput[]): Promise<void> {
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the Service API socket", path: socket, kind: "socket" }] });
  const store = new ParameterStore(REGISTRY, base);
  const manager = SessionManager.open({ journal: layerJournal(layer), engines: await scriptRegistry(engine), settings: () => ({}), registry: REGISTRY, base: () => base });
  server = new ServiceApiServer(layer, { manager, parameters: () => store.current });
  await server.listen(socket);
  client = await connectService(socket);
}

async function ok<T = unknown>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  if (client === null) throw new Error("no client");
  const answer = await client.request(op, args);
  if (answer["ok"] !== true) throw new Error(`${op} failed: ${JSON.stringify(answer["error"])}`);
  return answer["result"] as T;
}

async function session(): Promise<string> {
  await ok("projects.add", { name: "app", path: join(work, "app") });
  return (await ok<{ id: string }>("sessions.create", { project: "app", engine: "script", model: "script-model" })).id;
}

type History = { entries: { seq: number; note: { type: string }; view: EntryView | null }[] };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-surface-"));
  work = join(dir, "work");
  mkdirSync(join(work, "app", "lib"), { recursive: true });
  mkdirSync(join(work, "apple"), { recursive: true });
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  socket = join(dir, "sock", "api.sock");
  engine = new ScriptEngine();
  server = null;
  client = null;
});

afterEach(async () => {
  client?.close();
  await server?.close();
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 1.5 item 2: a turn streams while it runs (contract 1.1, D-533)", () => {
  // proves item 2 (streaming output): an engine that observes its events has each journalled, and streamed, before its turn ends
  it("journals and streams an event while the engine's turn is still running", async () => {
    await start([]);
    const id = await session();
    const streamed: (EntryView | null)[] = [];
    client?.onStream((_watch, _entry, view) => streamed.push(view as EntryView | null));
    await ok("sessions.watch", { session: id });
    const asked = engine.asked();
    const sent = ok("sessions.send", { session: id, text: "hold" });
    await asked;
    const during = await ok<History>("sessions.history", { session: id });
    expect(during.entries.map((entry) => entry.view?.kind)).toContain("text");
    expect(during.entries.at(-1)?.view).toMatchObject({ kind: "text", lines: ["thinking"] });
    expect(await ok("sessions.show", { session: id })).toMatchObject({ next: { send: false, stop: "at_safe_point" } });
    expect(streamed.some((view) => view?.kind === "text")).toBe(true);
    engine.release();
    await sent;
    expect(streamed.at(-1)).toMatchObject({ kind: "outcome", state: "ended" });
  });
});

describe("Increment 1.5 item 2: tool calls with the kernel's decision, and file diffs (D-534)", () => {
  // proves item 2: the view shows the proposed call with its diff, then the kernel's decision, then the result
  it("gives each note its view: the call's diff, the decision and the result", async () => {
    await start([]);
    const id = await session();
    await ok("sessions.send", { session: id, text: "edit /work/app/settings.txt" });
    const { entries } = await ok<History>("sessions.history", { session: id });
    const views = entries.map((entry) => entry.view).filter((view): view is EntryView => view !== null);
    expect(views.map((view) => view.kind)).toEqual(["created", "run", "input", "text", "tool_call", "decision", "tool_result", "usage", "text", "outcome"]);
    expect(views[4]).toEqual({ seq: expect.any(Number), kind: "tool_call", call: "e1", tool: "Edit", target: "/work/app/settings.txt", input_omitted: false, diff: { file: "/work/app/settings.txt", hidden: 0, lines: [{ op: "-", text: "colour = red" }, { op: "-", text: "size = 1" }, { op: "+", text: "colour = blue" }, { op: "+", text: "size = 1" }] } });
    expect(views[5]).toMatchObject({ kind: "decision", tool: "Edit", decision: "allow", reason: null });
  });

  // proves item 2: a denied call shows the kernel's reason
  it("shows a denied call with the kernel's reason", async () => {
    await start([]);
    const id = await session();
    await ok("sessions.send", { session: id, text: "deny" });
    const { entries } = await ok<History>("sessions.history", { session: id });
    expect(entries.map((entry) => entry.view)).toContainEqual(expect.objectContaining({ kind: "decision", tool: "Bash", decision: "deny", reason: "the command is not on the project's allowlist" }));
  });

  // proves D-534: the diff is cut at the session's effective `service.view.diff_lines`, and the rest counted
  it("cuts a diff at the effective diff lines and counts the rest", async () => {
    await start([{ layer: "operator", source: "operator.jsonc", values: { [SERVICE_VIEW_DIFF_LINES.id]: 3 } }]);
    const id = await session();
    await ok("sessions.send", { session: id, text: "edit /work/app/a.txt" });
    const { entries } = await ok<History>("sessions.history", { session: id });
    expect(entries.map((entry) => entry.view).find((view) => view?.kind === "tool_call")).toMatchObject({ diff: { hidden: 1, lines: [{ op: "-" }, { op: "-" }, { op: "+" }] } });
  });

  // proves D-534: an input above `service.event.input_bytes` is journalled without its fields, and shown so
  it("journals an input above the operator's limit without its fields", async () => {
    await start([{ layer: "operator", source: "operator.jsonc", values: { [SERVICE_EVENT_INPUT_BYTES.id]: 16 } }]);
    const id = await session();
    await ok("sessions.send", { session: id, text: "edit /work/app/a.txt" });
    const { entries } = await ok<History>("sessions.history", { session: id });
    const call = entries.find((entry) => entry.view?.kind === "tool_call");
    expect(call?.note).not.toHaveProperty("event.input");
    expect(call?.note).toMatchObject({ event: { input_omitted: true } });
    expect(call?.view).toMatchObject({ diff: null, input_omitted: true, target: "/work/app/a.txt".slice(0, 16) });
  });

  // proves D-534 with D-249: nothing a model writes reaches a screen as a control character
  it("escapes every character a terminal may act on, in text and in diffs", () => {
    const diff = toolDiff({ tool: "Write", fields: { file_path: "/work/x\u001b[2J", content: "ok\u001b]0;pwned\u0007\nnext" } }, 10);
    expect(diff).toEqual({ file: "/work/x\\u{1b}[2J", hidden: 0, lines: [{ op: "+", text: "ok\\u{1b}]0;pwned\\u{7}" }, { op: "+", text: "next" }] });
    expect(toolDiff({ tool: "Patch", fields: { patch_text: "*** Begin Patch\n*** Update File: a.txt\n@@\n-old\n+new\n same\n*** End Patch" } }, 10)).toEqual({ file: null, hidden: 0, lines: [{ op: "@", text: "*** Update File: a.txt" }, { op: "@", text: "@@" }, { op: "-", text: "old" }, { op: "+", text: "new" }] });
    expect(toolDiff({ tool: "Read", fields: { file_path: "/work/a" } }, 10)).toBeNull();
    expect(toolDiff(undefined, 10)).toBeNull();
  });

  // proves Increment 2.9 item 7 (D-664): each call names its file or command, whatever engine asked for it, escaped as
  // any text a model wrote
  it("says what each tool call is about", () => {
    const about = (tool: string, fields: unknown): string | null => toolTarget({ tool, fields });
    expect(about("Read", { file_path: "/work/a.txt", limit: 5 })).toBe("/work/a.txt");
    expect(about("Bash", { command: "make\u001b[2J\nls", description: "x" })).toBe("make\\u{1b}[2J\\nls");
    expect(about("Grep", { pattern: "colour", path: "/work/src" })).toBe("colour  /work/src");
    expect(about("Patch", { patch_text: "*** Begin Patch\n*** Update File: a.txt\n@@\n-old\n+new\n*** Add File: b.txt\n+x\n*** End Patch" })).toBe("a.txt, b.txt");
    expect(about("mcp__juno__notebook__send_note", { to: "a friend" })).toBe('{"to":"a friend"}');
    for (const [tool, fields] of [["mcp__juno__notebook__read_note", {}], ["TodoWrite", { todos: [] }], ["constructor", { command: "x" }], ["Read", null]] as const) expect(about(tool, fields)).toBeNull();
    expect(toolTarget(undefined)).toBeNull();
  });

  // proves the same item: a call another guard blocked is shown as the kernel's denials are, with that guard's reason
  it("shows a call that any guard blocked as denied, with the reason", async () => {
    await start([]);
    const id = await session();
    await ok("sessions.send", { session: id, text: "blocked" });
    const views = (await ok<History>("sessions.history", { session: id })).entries.map((entry) => entry.view);
    expect(views).toContainEqual(expect.objectContaining({ kind: "tool_call", tool: "Bash", target: "make test" }));
    expect(views).toContainEqual(expect.objectContaining({ kind: "decision", tool: "Bash", decision: "deny", reason: "a company rule blocks it" }));
  });
});

describe("Increment 1.5 items 1 and 3: what `juno` and its commands ask (D-535)", () => {
  // proves item 1: the project a folder belongs to is the deepest whose folder holds it; a sibling with a shared prefix is not
  it("finds the project of the current folder", async () => {
    await start([]);
    await ok("projects.add", { name: "app", path: join(work, "app") });
    expect(await ok("projects.find", { path: join(work, "app", "lib") })).toMatchObject({ project: { id: "app" } });
    expect(await ok("projects.find", { path: join(work, "apple") })).toEqual({ project: null });
    expect(await ok("projects.find", { path: `${join(work, "app")}/../apple` })).toEqual({ project: null });
    const inner = { id: "lib", name: "lib", path: join(work, "app", "lib"), values: {}, trust: null, grant: null, tools: [] };
    const outer = { ...inner, id: "app", path: join(work, "app") };
    expect(projectAt([outer, inner], join(work, "app", "lib", "x"))?.id).toBe("lib");
    expect(projectAt([outer, inner], "relative/path")).toBeNull();
  });

  // proves item 3 (`/profile`, `/sessions`): the operator's profiles, and a project's sessions
  it("lists the operator's profiles and a project's sessions", async () => {
    await start([{ layer: "operator", source: "operator.jsonc", values: {}, profiles: { careful: { [SERVICE_VIEW_DIFF_LINES.id]: 10 }, bold: {} } }]);
    expect(await ok("profiles.list")).toEqual([{ name: "bold", title: "bold", values: {}, package: null }, { name: "careful", title: "careful", values: { [SERVICE_VIEW_DIFF_LINES.id]: 10 }, package: null }]);
    const id = await session();
    await ok("projects.add", { name: "apple", path: join(work, "apple") });
    await ok("sessions.create", { project: "apple", engine: "script", model: "script-model" });
    expect((await ok<{ id: string }[]>("sessions.list", { project: "app" })).map((view) => view.id)).toEqual([id]);
    expect(await ok("sessions.list")).toHaveLength(2);
  });

  // proves item 2 (a park with its reason and remedy, the decision taken in place): sessions.show carries THE offer
  it("shows a parked session with what it may do next and what its park offers", async () => {
    await start([]);
    const id = await session();
    await ok("sessions.send", { session: id, text: "need cc.bash.fixed command=make deploy" });
    expect(await ok("sessions.show", { session: id })).toMatchObject({ next: { send: false, resume: "park", stop: "now" }, offer: { session: id, reason: "awaiting_grant", decisions: ["resume", "decline", "stop"] } });
    await ok("queue.decide", { session: id, decision: "stop" });
    expect(await ok("sessions.show", { session: id })).toMatchObject({ offer: null, next: { resume: "new_run" } });
  });
});
