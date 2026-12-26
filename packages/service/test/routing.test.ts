import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type LayerInput, ParameterRegistry, ParameterStore } from "../../config/src/index.js";
import { DataClass } from "../../contracts/src/index.js";
import type { SessionLayer } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/index.js";
import { CLAUDE_SDK_UNATTENDED_ALLOWED, ROUTER_FALLBACK_POLICY, ROUTER_PARAMETERS, readModelCatalogue } from "../../router/src/index.js";
import { INDEX_RECORD, type NoteEntry, type ProjectView, SERVICE_HANDOFF_SUMMARY_BYTES, SERVICE_PARAMETERS, ServiceApiServer, type ServiceClient, SessionManager, connectService, layerJournal, sessionRecord, sessionSensitivity, transcript } from "../src/index.js";
import { ScriptEngine, scriptRegistry } from "./script-engine.js";
import { ENFORCEMENT_PARAMETERS } from "../../enforcement/src/index.js";

/**
 * Phase 1 Increment 1.6 (D-539 to D-545): models, switching and routing, proven at the Service API with the scripted
 * engines (D-002). Each test names the plan item it proves.
 */

const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]);

let dir: string;
let work: string;
let socket: string;
let layer: SessionLayer;
let script: ScriptEngine;
let other: ScriptEngine;
let claude: ScriptEngine;
let server: ServiceApiServer | null;
let client: ServiceClient | null;

/**
 * The scripted engines: `script` (two models, switches in place), `other` (one model, cannot switch in place), and a
 * stand-in named `claude-sdk` (R3 binds the name). The catalogue lists `other/other-model` with a fallback to
 * `script/script-model`.
 */
const CATALOGUE = readModelCatalogue([
  {
    source: "the test's catalogue",
    text: JSON.stringify({
      schema: 1,
      models: {
        "other/other-model": { says: "Another engine's model.", ceiling: "public", fallback: ["script/script-model"] },
        "claude-sdk/claude": { says: "The stand-in for Claude.", ceiling: "internal", fallback: ["script/script-model"] },
      },
    }),
  },
]);

async function start(base: readonly LayerInput[] = []): Promise<void> {
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the Service API socket", path: socket, kind: "socket" }] });
  const store = new ParameterStore(REGISTRY, base);
  const manager = SessionManager.open({ journal: layerJournal(layer), engines: await scriptRegistry(script, other, claude), settings: () => ({}), registry: REGISTRY, base: () => base, models: () => CATALOGUE, protection: { level: "medium", how: "an account of its own holds every AI program", why: null } });
  server = new ServiceApiServer(layer, { manager, parameters: () => store.current });
  await server.listen(socket);
  client = await connectService(socket);
}

async function answer(op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  if (client === null) throw new Error("no client");
  return client.request(op, args);
}

async function ok<T = unknown>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  const answered = await answer(op, args);
  if (answered["ok"] !== true) throw new Error(`${op} failed: ${JSON.stringify(answered["error"])}`);
  return answered["result"] as T;
}

async function refusal(op: string, args: Record<string, unknown>): Promise<{ code: string; message: string }> {
  const answered = await answer(op, args);
  if (answered["ok"] !== false) throw new Error(`${op} was not refused`);
  return answered["error"] as { code: string; message: string };
}

type Session = { id: string; engine: string; model: string; state: string; attended: boolean; handoff: { from: string | null; to: string | null } };

const notes = (record: string): NoteEntry["note"][] => layerJournal(layer).read(record).map((entry) => entry.note);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-routing-"));
  work = join(dir, "work");
  mkdirSync(join(work, "app"), { recursive: true });
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  socket = join(dir, "sock", "api.sock");
  script = new ScriptEngine("script", { models: ["script-model", "script-big"], switchable: true });
  other = new ScriptEngine("other", { models: ["other-model"] });
  claude = new ScriptEngine("claude-sdk", { models: ["claude"] });
  server = null;
  client = null;
});

afterEach(async () => {
  client?.close();
  await server?.close();
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 1.6 item 1: per-project defaults (D-539)", () => {
  // proves item 1: a session that names no engine or model takes its project's defaults, set in project configuration,
  // over the operator's; the profile too
  it("creates a session on the project's default engine, model and profile", async () => {
    const base: LayerInput[] = [{ layer: "operator", source: "operator.jsonc", values: { "router.default.engine": "other", "router.default.model": "other-model" }, profiles: { quick: { "service.view.diff_lines": 5 } } }];
    await start(base);
    await ok("projects.add", { name: "app", path: join(work, "app") });
    expect(await ok<Session>("sessions.create", { project: "app" })).toMatchObject({ engine: "other", model: "other-model" });
    for (const [id, value] of [["router.default.engine", "script"], ["router.default.model", "script-big"], ["router.default.profile", "quick"]]) await ok("parameters.set", { scope: "project", target: "app", id, value });
    const made = await ok<Session & { profile: string | null }>("sessions.create", { project: "app" });
    expect(made).toMatchObject({ engine: "script", model: "script-big", profile: "quick" });
    // A default is not a session's to set: the defaults live at the operator and project layers only.
    expect((await refusal("parameters.set", { scope: "session", target: made.id, id: "router.default.engine", value: "other" })).code).toBe("beyond_authority");
    // An engine without its model, or the other way round, is refused.
    expect((await refusal("sessions.create", { project: "app", engine: "script" })).code).toBe("bad_request");
  });

  // proves D-539: the shipped default (claude-sdk / claude) is refused, with the route journalled, where no such engine is
  it("refuses, and journals the route, when the default model cannot be used", async () => {
    await start();
    await ok("projects.add", { name: "app", path: join(work, "app") });
    await ok("parameters.set", { scope: "project", target: "app", id: "router.default.engine", value: "native" });
    await ok("parameters.set", { scope: "project", target: "app", id: "router.default.model", value: "own" });
    expect((await refusal("sessions.create", { project: "app" })).message).toMatch(/no engine named native is registered/);
    const routed = notes(INDEX_RECORD).filter((note) => note.type === "service_route");
    expect(routed).toEqual([expect.objectContaining({ cause: "create", project: "app", route: expect.objectContaining({ chosen: null, asked: { engine: "native", model: "own" } }) })]);
  });
});

describe("Increment 1.6 item 3: the router v1 (D-539, D-540; R3, D-508)", () => {
  // proves item 3: every route a session takes is journalled in its record, with the ceiling it was judged at
  it("journals the route of every session it creates", async () => {
    await start();
    await ok("projects.add", { name: "app", path: join(work, "app") });
    const made = await ok<Session>("sessions.create", { project: "app", engine: "script", model: "script-model" });
    expect(notes(sessionRecord(made.id))[1]).toMatchObject({ type: "service_route", cause: "create", route: { chosen: { engine: "script", model: "script-model" }, fallback: false, policy: "never", attended: true, sensitivity: "public", ceiling: "public" } });
  });

  // proves R3 at the API: an unattended session is refused claude-sdk; with the operator's parameter it is not
  it("refuses claude-sdk to an unattended session unless the operator allows it", async () => {
    await start();
    await ok("projects.add", { name: "app", path: join(work, "app") });
    expect((await refusal("sessions.create", { project: "app", engine: "claude-sdk", model: "claude", attended: false })).message).toMatch(/R3/);
    expect(await ok<Session>("sessions.create", { project: "app", engine: "claude-sdk", model: "claude" })).toMatchObject({ engine: "claude-sdk", attended: true });
    client?.close();
    await server?.close();
    await layer.close();
    await start([{ layer: "operator", source: "operator.jsonc", values: { [CLAUDE_SDK_UNATTENDED_ALLOWED.id]: true } }]);
    expect(await ok<Session>("sessions.create", { project: "app", engine: "claude-sdk", model: "claude", attended: false })).toMatchObject({ engine: "claude-sdk", attended: false });
  });

  // proves item 3 and architecture §6: a fallback happens only under the operator's policy, and its route says so
  it("falls back only under the listed policy, and journals that it did", async () => {
    await start([{ layer: "operator", source: "operator.jsonc", values: { [ROUTER_FALLBACK_POLICY.id]: "listed" } }]);
    await ok("projects.add", { name: "app", path: join(work, "app") });
    const made = await ok<Session>("sessions.create", { project: "app", engine: "claude-sdk", model: "claude", attended: false });
    expect(made).toMatchObject({ engine: "script", model: "script-model" });
    expect(notes(sessionRecord(made.id))[1]).toMatchObject({ type: "service_route", route: { asked: { engine: "claude-sdk", model: "claude" }, chosen: { engine: "script", model: "script-model" }, fallback: true, policy: "listed" } });
  });

  // proves spec §10 (D-540): a session's data is its project's grant's ceiling, and public without a grant
  it("takes a session's data from its project's signed grant", () => {
    const project: ProjectView = { id: "app", name: "app", path: "/work/app", values: {}, trust: null, grant: null, tools: [] };
    expect(sessionSensitivity(project)).toBe("public");
    const bounds = DataClass.parse({ sensitivity: "confidential", integrity: "untrusted" });
    const granted = { ...project, grant: { grant: { data_class_bounds: { max_sensitivity: bounds.sensitivity, min_integrity: bounds.integrity } }, access: {}, superseded: [] } } as unknown as ProjectView;
    expect(sessionSensitivity(granted)).toBe("confidential");
  });

  // proves item 3: models.list shows each model's ceiling and, for a project, whether the router would take it
  it("lists every model with its ceiling and the router's answer for a project", async () => {
    await start();
    await ok("projects.add", { name: "app", path: join(work, "app") });
    const listed = await ok<{ engine: string; model: string; ceiling: string; listed: boolean; refusal: string | null }[]>("models.list", { project: "app" });
    expect(listed.map((model) => `${model.engine}/${model.model} ${model.ceiling} ${String(model.listed)} ${String(model.refusal)}`)).toEqual(["claude-sdk/claude internal true null", "other/other-model public true null", "script/script-model public false null", "script/script-big public false null"]);
  });
});

describe("Increment 1.6 item 2: switching (D-542, D-544)", () => {
  // proves item 2: within an engine that can, the model changes in place: same session, its live run switched
  it("switches the model in place within an engine, the session and its run going on", async () => {
    await start();
    await ok("projects.add", { name: "app", path: join(work, "app") });
    const made = await ok<Session>("sessions.create", { project: "app", engine: "script", model: "script-model" });
    await ok("sessions.send", { session: made.id, text: "hello" });
    const switched = await ok<Session>("sessions.switch", { session: made.id, model: "script-big" });
    expect(switched).toMatchObject({ id: made.id, engine: "script", model: "script-big", state: "ended" });
    expect(script.switched).toEqual([`${made.id}-r1 script-big`]);
    expect(notes(sessionRecord(made.id)).slice(-2)).toEqual([expect.objectContaining({ type: "service_route", cause: "switch" }), { type: "service_switched", model: "script-big", live: true }]);
    expect((await refusal("sessions.switch", { session: made.id, model: "script-big" })).code).toBe("bad_request");
  });

  // proves item 2: across engines a new session in the same project continues the earlier one, seeded with its
  // transcript summary and a reference to it, and the handoff is journalled in both
  it("switches across engines to a new session seeded with the earlier one's summary", async () => {
    await start();
    await ok("projects.add", { name: "app", path: join(work, "app") });
    const made = await ok<Session>("sessions.create", { project: "app", engine: "script", model: "script-model" });
    await ok("sessions.send", { session: made.id, text: "make the button blue" });
    const next = await ok<Session>("sessions.switch", { session: made.id, engine: "other", model: "other-model" });
    expect(next).toMatchObject({ engine: "other", model: "other-model", state: "ready", handoff: { from: made.id, to: null } });
    expect(next.id).not.toBe(made.id);
    expect(await ok("sessions.show", { session: made.id })).toMatchObject({ state: "stopped", handoff: { from: null, to: next.id } });
    expect(notes(sessionRecord(next.id))).toContainEqual({ type: "service_handoff", from: made.id });
    await ok("sessions.send", { session: next.id, text: "and the border" });
    const seeded = other.sent[0] ?? "";
    expect(seeded).toContain(made.id);
    expect(seeded).toContain("operator: make the button blue\nmodel: done");
    expect(seeded.endsWith("and the border")).toBe(true);
    // Only the first input is seeded; the operator's own words are what the session journals.
    await ok("sessions.send", { session: next.id, text: "thanks" });
    expect(other.sent[1]).toBe("thanks");
    expect(notes(sessionRecord(next.id)).filter((note) => note.type === "service_input")).toEqual([{ type: "service_input", text: "and the border" }, { type: "service_input", text: "thanks" }]);
    // The operator decided a switch, not a stop (Increment 2.9 item 7, D-665): the journal names no stop of his.
    expect(notes(sessionRecord(made.id)).filter((note) => note.type === "service_decision")).toEqual([]);
    // The earlier session is continued: it switches no more.
    expect((await refusal("sessions.switch", { session: made.id, engine: "script", model: "script-big" })).message).toMatch(/goes on as/);
    // proves D-766 item 8: nor does it take a word or a new run. The other holds their conversation, and may have read
    // what the model here may not have; its changes can still be undone.
    expect(await ok("sessions.show", { session: made.id })).toMatchObject({ next: { send: false, steer: false, resume: false, switch: false, undo: true } });
    expect((await refusal("sessions.resume", { session: made.id })).message).toContain(`goes on as ${next.id}`);
    expect((await refusal("sessions.send", { session: made.id, text: "are you there?" })).message).toContain(`goes on as ${next.id}`);
  });

  // proves item 2: an engine that cannot switch a live run in place continues on a new session, and a switch the router
  // refuses is journalled and changes nothing
  it("refuses a switch the router refuses, and journals it", async () => {
    await start();
    await ok("projects.add", { name: "app", path: join(work, "app") });
    const made = await ok<Session>("sessions.create", { project: "app", engine: "script", model: "script-model" });
    expect((await refusal("sessions.switch", { session: made.id, engine: "claude-sdk", model: "none" })).message).toMatch(/has no model none/);
    expect(notes(sessionRecord(made.id)).at(-1)).toMatchObject({ type: "service_route", cause: "switch", route: { chosen: null } });
    expect(await ok("sessions.show", { session: made.id })).toMatchObject({ model: "script-model", state: "ready" });
  });

  // proves D-544 and D-766: a conversation is handed over with its tools, the newest lines kept whole, and what is left out
  // is counted; one line longer than the room keeps its end
  it("keeps the newest lines within the bytes it is given", () => {
    const entries: NoteEntry[] = ["one", "two", "three"].map((text, index) => ({ seq: index + 1, note: { type: "service_input", text } }));
    expect(transcript(entries, 1_000)).toBe("operator: one\noperator: two\noperator: three");
    expect(transcript(entries, 32)).toBe("(1 earlier line(s) left out)\noperator: two\noperator: three");
    expect(transcript(entries, 6)).toBe("(2 earlier line(s) left out)\n(...)  three");
    expect(transcript(entries, 0)).toBe("(3 earlier line(s) left out)");
    const said: NoteEntry[] = [{ seq: 1, note: { type: "service_event", event: { type: "tool_call", call: "c", tool: "Bash", input: { tool: "Bash", fields: { command: "npm test" } } } } }, { seq: 2, note: { type: "service_event", event: { type: "text", text: "\u{1F600}\u{1F600}" } } }];
    expect(transcript(said, 1_000)).toBe("tool: Bash npm test\nmodel: \u{1F600}\u{1F600}");
    expect(transcript(said, 6)).toBe("(1 earlier line(s) left out)\n(...) \u{1F600}");
  });
});

describe("D-766: a conversation goes on (the operator's first use, fault 2)", () => {
  const conversing = async (): Promise<Session> => {
    script = new ScriptEngine("script", { models: ["script-model"], conversations: true });
    other = new ScriptEngine("other", { models: ["other-model"], conversations: true });
    await start();
    await ok("projects.add", { name: "app", path: join(work, "app") });
    return ok<Session>("sessions.create", { project: "app", engine: "script", model: "script-model" });
  };
  const say = (session: string, text: string): Promise<unknown> => ok("sessions.send", { session, text });
  const to = (session: string, name: "script" | "other"): Promise<Session> => ok<Session>("sessions.switch", { session, engine: name, model: `${name}-model` });

  // proves D-766: a model is handed all it has not heard, and only that: on the way there the whole conversation, on the way
  // back what was said meanwhile, while its engine goes on with the first conversation
  it("hands a model what it has not heard, there and back", async () => {
    const first = await conversing();
    await say(first.id, "make the button blue");
    const there = await to(first.id, "other");
    await say(there.id, "and the border");
    expect(other.sent[0]).toContain("operator: make the button blue\nmodel: done");
    const back = await to(there.id, "script");
    await say(back.id, "thanks");
    expect(script.sent.at(-1)).toContain("operator: and the border\nmodel: done");
    expect(script.sent.at(-1)).not.toContain("make the button blue");
    expect(script.started.map(({ conversation }) => conversation)).toEqual([first.id, first.id]);
    expect(other.started.map(({ conversation }) => conversation)).toEqual([there.id]);
    // Were its engine's own record gone, JUNO's holds what came before; what this input carries is not in it twice.
    expect(script.started.at(-1)?.earlier?.()).toContain("make the button blue");
    await say(back.id, "more");
    expect(script.sent.at(-1)).toBe("more");
    const all = script.started.at(-1)?.earlier?.() ?? "";
    for (const text of ["make the button blue", "and the border", "thanks"]) expect(all).toContain(`operator: ${text}`);
    expect(all).not.toContain("operator: more");
  });

  // proves D-766: a switch in which nothing was said loses nothing: the next model is handed all of it all the same
  it("loses nothing by a switch he wrote nothing in", async () => {
    const first = await conversing();
    await say(first.id, "make the button blue");
    const there = await to((await to((await to(first.id, "other")).id, "script")).id, "other");
    await say(there.id, "go on");
    expect(other.sent).toEqual([expect.stringContaining("operator: make the button blue")]);
  });

  // proves D-766: what a model did not take is handed to it again with his next input, also on the way back
  it("hands over again what an input that failed did not bring", async () => {
    const first = await conversing();
    await say(first.id, "make the button blue");
    const there = await to(first.id, "other");
    await say(there.id, "and the border");
    const back = await to(there.id, "script");
    await say(back.id, "silent");
    await ok("sessions.resume", { session: back.id });
    await say(back.id, "thanks");
    expect(script.sent.at(-1)).toContain("operator: and the border\nmodel: done");
    expect(script.sent.at(-1)).not.toContain("make the button blue");
    await say(back.id, "more");
    expect(script.sent.at(-1)).toBe("more");
  });

  // proves D-766: a new run is given the engine's own name for its record, as it last said it
  it("gives the engine back the name of its own record", async () => {
    const first = await conversing();
    await say(first.id, "kept as record-1");
    await ok("sessions.stop", { session: first.id });
    await ok("sessions.resume", { session: first.id });
    const back = await to((await to(first.id, "other")).id, "script");
    expect(back.id).not.toBe(first.id);
    expect(script.started.map(({ kept }) => kept)).toEqual([undefined, "record-1", "record-1"]);
    expect(other.started.map(({ kept }) => kept)).toEqual([undefined]);
  });

  // proves D-766: what is handed over fits the model it goes to
  it("hands over no more than the model has room for", async () => {
    const first = await conversing();
    await say(first.id, `begin ${"x".repeat(3_000)} end`);
    await ok("parameters.set", { scope: "session", target: first.id, id: SERVICE_HANDOFF_SUMMARY_BYTES.id, value: 1_000 });
    const there = await to(first.id, "other");
    await say(there.id, "go on");
    expect(other.sent[0]).not.toContain("begin");
    expect(other.sent[0]).toContain("xxx end\nmodel: done");
  });
});
