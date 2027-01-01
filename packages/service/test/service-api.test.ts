import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { platform } from "../../platform/src/index.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type LayerInput, ParameterRegistry, ParameterStore, defineParameter } from "../../config/src/index.js";
import type { SessionLayer } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/index.js";
import { ENTRY_PLACEMENT } from "../../enforcement/src/index.js";
import { SERVICE_OPERATIONS, SERVICE_PARAMETERS, ServiceApiServer, type ServiceClient, SessionManager, connectService, layerJournal, sessionRecord } from "../src/index.js";
import { ScriptEngine, scriptRegistry } from "./script-engine.js";
import { ENFORCEMENT_PARAMETERS } from "../../enforcement/src/index.js";

/**
 * Phase 1 Increment 1.2 (D-514 to D-517): the Service API's conformance tests. Every operation is exercised over the
 * real control socket, against the session manager on a real (test) journal and the scripted engine (D-002). Each test
 * names the plan item it proves.
 */

const FREE = defineParameter({ id: "test.service.temperature", type: "number", range: { min: 0, max: 2 }, default: 1, scope: ["operator", "project", "session", "request"], governance: "free", hot: true, owner: "service", doc: "A free test parameter." });
const OPERATOR = defineParameter({ id: "test.service.budget", type: "integer", range: { min: 1, max: 100 }, default: 5, scope: ["operator"], governance: "operator", hot: false, owner: "service", doc: "An operator test parameter." });
const KERNEL = defineParameter({ id: "test.service.limit", type: "integer", range: { min: 1, max: 100 }, default: 50, scope: ["kernel"], governance: "kernel", hot: false, owner: "service", doc: "A kernel test parameter." });
const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS, FREE, OPERATOR, KERNEL]);
const BASE: readonly LayerInput[] = [{ layer: "operator", source: "operator.jsonc", values: { [FREE.id]: 0.5 }, profiles: { careful: { [FREE.id]: 0.2 } } }];

let dir: string;
let journalDir: string;
let work: string;
let socket: string;
let layer: SessionLayer;
let engine: ScriptEngine;
let server: ServiceApiServer | null;
let client: ServiceClient | null;

async function start(): Promise<void> {
  layer = await openTestLayer("hook", { journal: journalDir, workspaces: [work], state: [{ what: "the Service API socket", path: socket, kind: "socket" }] });
  const store = new ParameterStore(REGISTRY, BASE);
  const manager = SessionManager.open({ journal: layerJournal(layer), engines: await scriptRegistry(engine), settings: (name, run) => ({ cwd: run.project.path, engine: name }), registry: REGISTRY, base: () => BASE });
  server = new ServiceApiServer(layer, { manager, parameters: () => store.current });
  await server.listen(socket);
  client = await connectService(socket);
}

async function stopService(): Promise<void> {
  client?.close();
  await server?.close();
  await layer.close();
  client = null;
  server = null;
}

async function ask(op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  if (client === null) throw new Error("no client");
  return client.request(op, args);
}

async function ok(op: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const answer = await ask(op, args);
  if (answer["ok"] !== true) throw new Error(`${op} failed: ${JSON.stringify(answer["error"])}`);
  return answer["result"];
}

async function refusal(op: string, args: Record<string, unknown> = {}): Promise<{ code: string; message: string }> {
  const answer = await ask(op, args);
  expect(answer["ok"], `${op} should be refused`).toBe(false);
  return answer["error"] as { code: string; message: string };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-service-"));
  journalDir = join(dir, "journal");
  work = join(dir, "work");
  mkdirSync(join(work, "app"), { recursive: true });
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  socket = join(dir, "sock", "api.sock");
  engine = new ScriptEngine();
  server = null;
  client = null;
  await start();
});

afterEach(async () => {
  await stopService();
  rmSync(dir, { recursive: true, force: true });
});

async function project(): Promise<void> {
  await ok("projects.add", { name: "app", path: join(work, "app") });
}

async function session(profile?: string): Promise<string> {
  await project();
  const created = (await ok("sessions.create", { project: "app", engine: "script", model: "script-model", ...(profile === undefined ? {} : { profile }) })) as { id: string; state: string };
  expect(created.state).toBe("ready");
  return created.id;
}

describe("Increment 1.2 item 4: the control socket serves only the principal (spec §3.6, D-300, D-514)", () => {
  // proves item 4: an unauthenticated connection is refused, and nothing it sends is read or answered
  it("refuses a connection that does not answer the challenge, and answers nothing it sent", async () => {
    const lines = await new Promise<string[]>((resolve) => {
      const raw = platform().channels.connect(socket);
      let text = "";
      raw.on("data", (chunk: Buffer) => {
        text += chunk.toString("utf8");
        if (text.split("\n").length === 2) raw.write(`${JSON.stringify({ v: 1, id: "x", op: "projects.add", args: { name: "evil", path: work } })}\n`);
      });
      raw.on("close", () => resolve(text.trim().split("\n")));
    });
    expect(JSON.parse(lines[0] ?? "{}")).toHaveProperty("challenge");
    expect(JSON.parse(lines[1] ?? "{}")).toEqual({ refused: expect.stringMatching(/not answered by the runner's own user/) });
    expect(lines).toHaveLength(2);
    expect(await ok("projects.list")).toEqual([]);
    expect(readdirSync(join(dir, "sock")).filter((name) => name.startsWith(".juno-api-challenge-"))).toEqual([]);
  });

  // proves item 1: the greeting names the version and every operation; another major is refused; so is an unknown op
  it("greets with its version and operations, and refuses another major version and an unknown operation", async () => {
    expect(client?.api).toEqual({ version: "1.30.0", operations: SERVICE_OPERATIONS });
    expect(SERVICE_OPERATIONS).toEqual(["agents.list", "attachments.add", "attachments.drop", "attachments.finish", "attachments.start", "engines.check", "engines.list", "extensions.back", "extensions.decide", "extensions.disable", "extensions.enable", "extensions.install", "extensions.list", "extensions.remove", "extensions.show", "grants.draft", "grants.held", "grants.levels", "grants.sign", "models.list", "parameters.effective", "parameters.schema", "parameters.set", "profiles.list", "projects.add", "projects.closed", "projects.find", "projects.list", "projects.serve", "projects.served", "projects.show", "projects.unserve", "providers.add", "providers.custom", "providers.key_add", "providers.key_remove", "providers.key_rename", "providers.key_use", "providers.list", "providers.offer", "providers.remove", "providers.test", "queue.decide", "queue.list", "service.stop", "sessions.changes", "sessions.create", "sessions.delete", "sessions.history", "sessions.list", "sessions.next", "sessions.rename", "sessions.resume", "sessions.send", "sessions.show", "sessions.stop", "sessions.switch", "sessions.undo", "sessions.unwatch", "sessions.watch", "skills.found", "skills.list", "tools.draft", "tools.draft_call", "tools.key", "tools.list", "tools.look"]);
    const other = await client?.request("projects.list", {}, 2);
    expect(other).toMatchObject({ ok: false, error: { code: "bad_request", message: expect.stringMatching(/speaks Service API 1/) } });
    expect((await refusal("sessions.destroy")).message).toMatch(/no operation sessions\.destroy/);
    expect((await refusal("projects.add", { name: "x" })).code).toBe("bad_request");
  });
});

describe("Increment 1.2 item 1: projects, engines and parameters", () => {
  // proves item 1 (projects: add, list, show settings)
  it("adds, lists and shows projects, refusing a duplicate and a path that is not a folder", async () => {
    await project();
    expect(await ok("projects.list")).toEqual([{ id: "app", name: "app", path: join(work, "app"), values: {}, trust: null, grant: null, grant_status: null, tools: [] }]);
    expect(await ok("projects.show", { project: "app" })).toMatchObject({ project: { id: "app" }, effective: { [FREE.id]: { value: 0.5, layer: "operator" } } });
    expect((await refusal("projects.add", { name: "app", path: work })).message).toMatch(/already exists/);
    expect((await refusal("projects.add", { name: "other", path: join(work, "missing") })).code).toBe("refused");
    expect((await refusal("projects.show", { project: "nope" })).code).toBe("not_found");
  });

  // proves item 1 (engines and models: list, with their parameters)
  it("lists the registered engines with their models and parameters", async () => {
    expect(await ok("engines.list")).toEqual([{ name: "script", version: "1.0.0", contract: "1.10.0", models: ["script-model"], parameters: [] }]);
  });

  // proves item 1 (parameters: the schema, the effective values) and architecture §5.2's descriptor fields
  it("answers the schema and the effective values of each scope", async () => {
    const schema = (await ok("parameters.schema")) as { id: string; governance: string }[];
    expect(schema.map((parameter) => parameter.id)).toEqual(REGISTRY.all().map((parameter) => parameter.id));
    expect(schema.find((parameter) => parameter.id === FREE.id)).toEqual({ id: FREE.id, type: "number", default: 1, scope: ["operator", "project", "session", "request"], governance: "free", hot: true, owner: "service", doc: "A free test parameter.", range: { min: 0, max: 2 } });
    expect(await ok("parameters.effective", { scope: "service" })).toMatchObject({ [FREE.id]: { value: 0.5 }, [OPERATOR.id]: { value: 5, layer: "defaults" } });
    expect((await refusal("parameters.effective", { scope: "project" })).message).toMatch(/needs a target/);
  });

  // proves item 1 (set within the caller's authority) and item 4 (a client asking beyond its authority is refused): the
  // API writes the project and session layers only (D-517), never an operator or kernel parameter, nor the operator layer
  it("sets a free parameter at a project and a session, and refuses what is beyond the caller's authority", async () => {
    const id = await session();
    expect(await ok("parameters.set", { scope: "project", target: "app", id: FREE.id, value: 1.5 })).toMatchObject({ [FREE.id]: { value: 1.5, layer: "project" } });
    expect(await ok("parameters.set", { scope: "session", target: id, id: FREE.id, value: 0.1 })).toMatchObject({ [FREE.id]: { value: 0.1, layer: "session" } });
    expect(await ok("parameters.effective", { scope: "session", target: id })).toMatchObject({ [FREE.id]: { value: 0.1 } });
    expect(await refusal("parameters.set", { scope: "operator", target: "app", id: FREE.id, value: 1 })).toMatchObject({ code: "beyond_authority", message: expect.stringMatching(/project and session layers only/) });
    expect(await refusal("parameters.set", { scope: "kernel", target: "app", id: KERNEL.id, value: 1 })).toMatchObject({ code: "beyond_authority" });
    expect(await refusal("parameters.set", { scope: "project", target: "app", id: OPERATOR.id, value: 9 })).toMatchObject({ code: "beyond_authority", message: expect.stringMatching(/only at the operator layer/) });
    expect(await refusal("parameters.set", { scope: "session", target: id, id: KERNEL.id, value: 9 })).toMatchObject({ code: "beyond_authority", message: expect.stringMatching(/kernel parameter/) });
    expect(await refusal("parameters.set", { scope: "project", target: "app", id: FREE.id, value: 7 })).toMatchObject({ code: "refused", message: expect.stringMatching(/at most 2/) });
    // Nothing refused took effect.
    expect(await ok("parameters.effective", { scope: "project", target: "app" })).toMatchObject({ [FREE.id]: { value: 1.5 }, [OPERATOR.id]: { value: 5 } });
  });
});

describe("Increment 1.2 item 1: sessions over the API", () => {
  // proves item 1 (sessions: create, list, send, history) and architecture §5.2 (a session journals its parameters)
  it("creates a session with a profile, sends input, lists it and answers its history", async () => {
    const id = await session("careful");
    expect(engine.started).toEqual([{ id: `${id}-r1`, conversation: id, model: "script-model", settings: { cwd: join(work, "app"), engine: "script" }, parameters: expect.anything() }]);
    // Contract 1.2 (D-541): the run is given the session's own effective parameters, its profile's value among them.
    expect(engine.started[0]?.parameters?.read(FREE)).toBe(0.2);
    const sent = (await ok("sessions.send", { session: id, text: "hello" })) as { state: string };
    expect(sent.state).toBe("ended");
    expect(await ok("sessions.list")).toEqual([expect.objectContaining({ id, project: "app", engine: "script", model: "script-model", profile: "careful", state: "ended", runs: [`${id}-r1`] })]);
    const history = (await ok("sessions.history", { session: id })) as { entries: { note: { type: string } }[] };
    expect(history.entries.map((entry) => entry.note.type)).toEqual(["service_session", "service_route", "service_run", "service_input", "service_event", "service_event", "service_event", "service_outcome"]);
    expect(history.entries[0]?.note).toMatchObject({ effective: { [FREE.id]: { value: 0.2, layer: "session", profile: "careful" } } });
    const page = (await ok("sessions.history", { session: id, from: 3, limit: 2 })) as { entries: { seq: number }[] };
    expect(page.entries.map((entry) => entry.seq)).toEqual([3, 4]);
    expect((await refusal("sessions.create", { project: "app", engine: "script", model: "script-model", profile: "unknown" })).message).toMatch(/no profile named unknown/);
    // D-539: the router refuses an engine that is not registered, with its reason, and journals the route (D-545).
    expect(await refusal("sessions.create", { project: "app", engine: "missing", model: "x" })).toMatchObject({ code: "refused", message: expect.stringMatching(/no engine named missing is registered/) });
    expect((await refusal("sessions.create", { project: "app", engine: "script", model: "other" })).message).toMatch(/has no model other/);
  });

  // proves item 1 (a live event stream): a watch receives every note the session journals, in order, until unwatched
  it("streams a session's notes to a watch, and stops on unwatch", async () => {
    const id = await session();
    const seen: string[] = [];
    client?.onStream((_stream, entry) => seen.push((entry as { note: { type: string } }).note.type));
    const { watch } = (await ok("sessions.watch", { session: id })) as { watch: string };
    await ok("sessions.send", { session: id, text: "hello" });
    expect(seen).toEqual(["service_input", "service_event", "service_event", "service_event", "service_outcome"]);
    await ok("sessions.unwatch", { watch });
    await ok("sessions.send", { session: id, text: "again" });
    expect(seen).toHaveLength(5);
    expect((await refusal("sessions.unwatch", { watch })).code).toBe("not_found");
  });

  // proves item 3 (whether a session can continue, one function): a running session refuses input; stop ends it
  it("refuses input while a turn runs, and stops a running session at its next safe point", async () => {
    const id = await session();
    const running = ask("sessions.send", { session: id, text: "hold" });
    await engine.asked();
    expect(await ok("sessions.show", { session: id })).toMatchObject({ state: "running" });
    expect((await refusal("sessions.send", { session: id, text: "more" })).message).toMatch(/running: it takes input once its turn ends/);
    expect(await ok("sessions.stop", { session: id })).toMatchObject({ state: "running" });
    engine.release();
    expect(await running).toMatchObject({ ok: true, result: { state: "stopped" } });
    expect((await refusal("sessions.send", { session: id, text: "x" })).message).toMatch(/stopped/);
    expect((await refusal("sessions.stop", { session: id })).code).toBe("refused");
  });

  // proves item 1 (stop, resume): a stopped session resumes with a new engine run and takes input again
  it("resumes a stopped session with a new engine run", async () => {
    const id = await session();
    expect(await ok("sessions.stop", { session: id })).toMatchObject({ state: "stopped" });
    expect(await ok("sessions.resume", { session: id })).toMatchObject({ state: "ready", runs: [`${id}-r1`, `${id}-r2`] });
    expect(await ok("sessions.send", { session: id, text: "hi" })).toMatchObject({ state: "ended" });
    expect((await refusal("sessions.resume", { session: id })).message).toMatch(/takes input/);
  });

  // proves Increment 2.9 item 5 (D-663): a turn the model gave no answer to is failed, says why, and the same run takes the
  // next message; stopped by the service's end, it is interrupted as any live session is
  it("goes on in the same run after a turn that failed", async () => {
    const id = await session();
    const failed = (await ok("sessions.send", { session: id, text: "no answer" })) as { runs: string[] };
    expect(failed).toMatchObject({ state: "failed", reason: "the model needs payment", goes_on: true });
    expect(await ok("sessions.send", { session: id, text: "hello" })).toMatchObject({ state: "ended", goes_on: false, runs: failed.runs });
    await ok("sessions.send", { session: id, text: "no answer" });
    await stopService();
    engine = new ScriptEngine();
    await start();
    expect(await ok("sessions.show", { session: id })).toMatchObject({ state: "interrupted", goes_on: false });
  });

  // proves item 1: an engine that throws leaves the session failed, journalled, and resumable
  it("records an engine failure, and resumes after it", async () => {
    const id = await session();
    expect(await ok("sessions.send", { session: id, text: "fail" })).toMatchObject({ state: "failed", reason: expect.stringMatching(/scripted model failed/) });
    expect(await ok("sessions.resume", { session: id })).toMatchObject({ state: "ready" });
  });
});

describe("Increment 1.2 item 1: the queue (parks waiting, the operator's decisions)", () => {
  // proves item 1 (queue) and item 3 (what a park offers, one function)
  it("lists a park with what it offers, resumes it with a grant, and refuses a decision on a session not parked", async () => {
    const id = await session();
    expect(await ok("sessions.send", { session: id, text: "park" })).toMatchObject({ state: "parked", reason: "awaiting_grant" });
    expect(await ok("queue.list")).toEqual([{ session: id, project: "app", reason: "awaiting_grant", decisions: ["resume", "decline", "stop"], resume_takes: expect.any(String), remedy: null }]);
    expect((await refusal("sessions.send", { session: id, text: "x" })).message).toMatch(/parked/);
    expect(await ok("queue.decide", { session: id, decision: "resume", grants: ["grant-1"] })).toMatchObject({ state: "ended" });
    expect(await ok("queue.list")).toEqual([]);
    expect((await refusal("queue.decide", { session: id, decision: "stop" })).message).toMatch(/not parked/);
    const history = (await ok("sessions.history", { session: id })) as { entries: { note: Record<string, unknown> }[] };
    expect(history.entries.map((entry) => entry.note)).toContainEqual({ type: "service_decision", decision: "resume", grants: ["grant-1"] });
  });

  // proves item 1 (queue): the operator's stop decision ends a parked session
  it("stops a parked session on the operator's decision", async () => {
    const id = await session();
    await ok("sessions.send", { session: id, text: "park" });
    expect(await ok("queue.decide", { session: id, decision: "stop" })).toMatchObject({ state: "stopped" });
    expect(await ok("queue.list")).toEqual([]);
  });
});

describe("Increment 1.2 item 2: sessions are journalled; a restart loses nothing (spec §0.7)", () => {
  // proves item 2: after a restart every project and session is listed as it was, a live one is interrupted, and each
  // resumes; the projects, values and history read back are the journal's
  it("lists and resumes every session after the service restarts", async () => {
    const parked = await session();
    await ok("sessions.send", { session: parked, text: "park" });
    const ended = ((await ok("sessions.create", { project: "app", engine: "script", model: "script-model" })) as { id: string }).id;
    await ok("sessions.send", { session: ended, text: "hello" });
    await ok("parameters.set", { scope: "project", target: "app", id: FREE.id, value: 1.25 });
    const stopped = ((await ok("sessions.create", { project: "app", engine: "script", model: "script-model" })) as { id: string }).id;
    await ok("sessions.stop", { session: stopped });
    const before = (await ok("sessions.history", { session: ended })) as { entries: unknown[] };

    await stopService();
    engine = new ScriptEngine();
    await start();

    expect(await ok("projects.list")).toEqual([{ id: "app", name: "app", path: join(work, "app"), values: { [FREE.id]: 1.25 }, trust: null, grant: null, grant_status: null, tools: [] }]);
    const listed = (await ok("sessions.list")) as { id: string; state: string }[];
    expect(Object.fromEntries(listed.map((view) => [view.id, view.state]))).toEqual({ [parked]: "interrupted", [ended]: "interrupted", [stopped]: "stopped" });
    expect(await ok("queue.list")).toEqual([]);
    const after = (await ok("sessions.history", { session: ended })) as { entries: unknown[] };
    expect(after.entries.slice(0, before.entries.length)).toEqual(before.entries);
    expect((await refusal("sessions.send", { session: ended, text: "x" })).message).toMatch(/interrupted/);
    for (const id of [parked, ended, stopped]) expect(await ok("sessions.resume", { session: id })).toMatchObject({ state: "ready" });
    expect(await ok("sessions.send", { session: parked, text: "hello" })).toMatchObject({ state: "ended", runs: [`${parked}-r1`, `${parked}-r2`] });
    // A second restart interrupts nothing that is not live, and writes nothing to a stopped session.
    await ok("sessions.stop", { session: stopped });
    const stoppedSeq = ((await ok("sessions.show", { session: stopped })) as { seq: number }).seq;
    await stopService();
    await start();
    expect(await ok("sessions.show", { session: stopped })).toMatchObject({ state: "stopped", seq: stoppedSeq });
  });

  // proves item 2: the service's notes are placed for `juno journal report` (D-266), and land in each session's record
  it("writes only placed notes, in the session's own record", async () => {
    const id = await session();
    await ok("sessions.send", { session: id, text: "hello" });
    expect(layer.journalRecords()).toEqual(expect.arrayContaining(["juno.service.index", sessionRecord(id)]));
    for (const type of ["service_listed", "service_project", "service_values", "service_session", "service_run", "service_input", "service_event", "service_outcome", "service_decision", "service_interrupted"]) expect(ENTRY_PLACEMENT, type).toHaveProperty(`note:${type}`);
  });
});
