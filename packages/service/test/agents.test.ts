import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { WorkFolders } from "../../contracts/src/index.js";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type LayerInput, ParameterRegistry, ParameterStore } from "../../config/src/index.js";
import { ENFORCEMENT_PARAMETERS, GrantStore, type SessionLayer, sshsigSign } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, TEST_OPERATOR_KEY, openTestLayer } from "../../enforcement/test/index.js";
import { fixedCommandRefusal } from "../../mediated/src/index.js";
import { ROUTER_PARAMETERS, readModelCatalogue } from "../../router/src/index.js";
import { type AgentDefinition, type AgentView, type DraftAnswer, type ExtensionControl, type LoadedAgent, type LoadedPackage, type LoadedProfile, type NoteEntry, type ProfileView, SERVICE_PARAMETERS, SHIPPED_TRUST_LEVELS, ServiceApiServer, type ServiceClient, SessionManager, type SessionView, connectService, layerJournal, readTrustLevels, runRequest, sessionRecord } from "../src/index.js";
import { ScriptEngine, scriptRegistry } from "./script-engine.js";

/** Phase 2 Increment 2.3, at the Service API with the scripted engines (D-002): a session that works as an agent. */

const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]);
const HASH = (digit: string): string => digit.repeat(64);
const packed = (name: string, kind: LoadedPackage["kind"], version = "1.0.0"): LoadedPackage => ({ name, title: `The ${name}`, description: `Does ${name}.`, kind, version, hash: HASH("a"), folder: join("/store", name) });
const agent = (name: string, over: Partial<AgentDefinition> = {}, version?: string): LoadedAgent => ({ ...packed(name, "agent", version), agent: { role: "Reads notes", prompt: "Read the notes, then say what they hold.", prefers: null, tools: null, skills: null, parameters: {}, ...over } });
const profile = (name: string, values: Record<string, unknown>): LoadedProfile => ({ ...packed(name, "profile"), values });

/** The packages part, scripted (packages/extensions/test/agents.test.ts proves the real one). */
let agents: LoadedAgent[];
let profiles: LoadedProfile[];
let skills: LoadedPackage[];
const extensions = {
  loaded: () => [...skills, ...agents, ...profiles],
  documents: () => [],
  agents: () => agents,
  profiles: () => profiles,
  plugins: () => [],
  skillAt: (_project: string, path: string) => {
    const skill = skills.find(({ folder }) => path.startsWith(`${folder}${sep}`));
    return skill === undefined ? null : { ok: true, skill: skill.name, version: skill.version, hash: skill.hash, file: "SKILL.md" };
  },
} as unknown as ExtensionControl;

let dir: string;
let work: string;
let base: LayerInput[];
let layer: SessionLayer;
let script: ScriptEngine;
let other: ScriptEngine;
let bare: ScriptEngine;
let manager: SessionManager;
let server: ServiceApiServer;
let client: ServiceClient;

const listed = { says: "A scripted model.", ceiling: "internal", fallback: [] };
const CATALOGUE = readModelCatalogue([{ source: "the test's catalogue", text: JSON.stringify({ schema: 1, models: { "script/one": listed, "script/two": listed, "other/three": listed, "bare/four": listed } }) }]);

async function start(): Promise<void> {
  const socket = join(dir, "sock", "api.sock");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the Service API socket", path: socket, kind: "socket" }] });
  [script, other, bare] = [new ScriptEngine("script", { models: ["one", "two"], switchable: true, instructed: true }), new ScriptEngine("other", { models: ["three"], instructed: true }), new ScriptEngine("bare", { models: ["four"] })];
  const store = new ParameterStore(REGISTRY, base);
  manager = SessionManager.open({ journal: layerJournal(layer), engines: await scriptRegistry(script, other, bare), settings: (_engine, run) => runRequest(run.protection, run.project, run.session, WorkFolders.of(work), { minutes: 30, toolCalls: 40, internet: "public" }), registry: REGISTRY, base: () => base, models: () => CATALOGUE, trust: { levels: () => readTrustLevels([{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }]), grants: new GrantStore(TEST_ANCHOR), workspace: work, checkCommand: fixedCommandRefusal }, extensions });
  server = new ServiceApiServer(layer, { manager, parameters: () => store.current, extensions });
  await server.listen(socket);
  client = await connectService(socket);
}

async function stop(): Promise<void> {
  client.close();
  await server.close();
  await layer.close();
}

async function ok<T = SessionView>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  const answer = await client.request(op, args);
  if (answer["ok"] !== true) throw new Error(JSON.stringify(answer["error"]));
  return answer["result"] as T;
}
const create = (args: Record<string, unknown> = {}): Promise<SessionView> => ok("sessions.create", { project: "app", ...args });
/** The request each run was started with, newest last. */
const asked = (engine: ScriptEngine): Record<string, unknown>[] => engine.started.map(({ settings }) => settings["session"] as Record<string, unknown>);
const notes = (id: string): NoteEntry["note"][] => layerJournal(layer).read(sessionRecord(id)).map(({ note }) => note);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-service-agents-"));
  work = join(dir, "work");
  mkdirSync(join(work, "app"), { recursive: true });
  mkdirSync(join(work, "open"), { recursive: true });
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  base = [{ layer: "operator", source: "operator.jsonc", values: { "router.default.engine": "script", "router.default.model": "one" }, profiles: { careful: { "service.view.diff_lines": 7 } } }];
  [agents, profiles, skills] = [[agent("reader")], [], []];
  await start();
  const draft = await ok<DraftAnswer>("grants.draft", { name: "app", path: join(work, "app"), trust: "edit" });
  await ok("grants.sign", { draft: draft.draft, signature: sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), TEST_OPERATOR_KEY) });
});

afterEach(async () => {
  await stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 2.3 item 2: a session starts as an agent and records which", () => {
  // proves item 2: the record holds the agent whole, at its version; the model is told its words and its tools
  it("records the agent at its version, and gives the model its words", async () => {
    agents = [agent("reader", { tools: ["Read"] })];
    const made = await create({ agent: "reader" });
    expect(made.agent).toMatchObject({ name: "reader", version: "1.0.0", hash: HASH("a"), tools: ["Read"] });
    await ok("sessions.send", { session: made.id, text: "hello" });
    expect(script.told).toEqual([expect.stringMatching(/The reader[^]*Reads notes[^]*say what they hold\.[^]*only these tools[^]*Read\./)]);
    expect(script.sent).toEqual(["hello"]);
    const { entries } = await ok<{ entries: { view: unknown }[] }>("sessions.history", { session: made.id });
    expect(entries[0]?.view).toMatchObject({ kind: "created", agent: { name: "reader", title: "The reader", version: "1.0.0" } });
  });

  // proves item 2: an upgrade does not change a session that is under way, also after a restart; a new one takes it
  it("keeps its version through an upgrade and a restart of the service", async () => {
    const made = await create({ agent: "reader" });
    agents = [agent("reader", { prompt: "New words.", tools: ["Grep"] }, "2.0.0")];
    await stop();
    await start();
    expect((await ok("sessions.show", { session: made.id })).agent).toEqual(made.agent);
    await ok("sessions.resume", { session: made.id });
    await ok("sessions.send", { session: made.id, text: "go on" });
    expect(script.told.at(-1)).toContain("say what they hold");
    expect(asked(script).at(-1)).not.toHaveProperty("tools");
    expect((await create({ agent: "reader" })).agent).toMatchObject({ version: "2.0.0", tools: ["Grep"] });
  });

  // proves item 2: the list he picks from, each with why it cannot start here
  it("lists the agents on in the project, and what keeps one from starting", async () => {
    agents = [agent("reader"), agent("editor", { skills: ["tidy"], tools: ["Read"], prefers: { engine: "other", model: "three" } })];
    const { agents: list } = await ok<{ agents: AgentView[] }>("agents.list", { project: "app" });
    expect(list).toEqual([
      { package: "editor", title: "The editor", description: "Does editor.", version: "1.0.0", hash: HASH("a"), role: "Reads notes", prefers: { engine: "other", model: "three" }, tools: ["Read"], skills: ["tidy"], refusal: expect.stringContaining("tidy") },
      expect.objectContaining({ package: "reader", refusal: null }),
    ]);
    await expect(create({ agent: "editor" })).rejects.toThrow(/turn them on first/);
    await expect(create({ agent: "none" })).rejects.toThrow(/no agent named none is on/);
    expect(await ok("sessions.list")).toEqual([]);
  });

  // proves item 1: his own choice of a model comes first, then the agent's, then the project's
  it("starts on the operator's model, else the agent's, else the project's", async () => {
    expect(await create({ agent: "reader" })).toMatchObject({ engine: "script", model: "one" });
    agents = [agent("reader", { prefers: { engine: "other", model: "three" } })];
    expect(await create({ agent: "reader" })).toMatchObject({ engine: "other", model: "three" });
    expect(await create({ agent: "reader", engine: "script", model: "two" })).toMatchObject({ engine: "script", model: "two" });
  });

  // an agent whose words never reach the model would be no agent
  it("refuses an engine that gives its model no instructions, also on a switch", async () => {
    await expect(create({ agent: "reader", engine: "bare", model: "four" })).rejects.toThrow(/does not run agents/);
    const made = await create({ agent: "reader" });
    await expect(ok("sessions.switch", { session: made.id, engine: "bare", model: "four" })).rejects.toThrow(/does not run agents/);
  });

  it("stays the same agent when the model is switched to another engine", async () => {
    const made = await create({ agent: "reader" });
    const next = await ok("sessions.switch", { session: made.id, engine: "other", model: "three" });
    expect(next).toMatchObject({ agent: made.agent, handoff: { from: made.id } });
    await ok("sessions.send", { session: next.id, text: "go on" });
    expect(other.told.at(-1)).toContain("say what they hold");
  });

  // proves architecture §5.4 with item 1: turning an agent off ends its use at once
  it("takes no more input once the agent is off", async () => {
    const made = await create({ agent: "reader" });
    agents = [];
    await expect(ok("sessions.send", { session: made.id, text: "go on" })).rejects.toThrow(/no agent named reader is on/);
    await expect(ok("sessions.switch", { session: made.id, engine: "other", model: "three" })).rejects.toThrow(/no agent named reader is on/);
    await ok("sessions.stop", { session: made.id });
    await expect(ok("sessions.resume", { session: made.id })).rejects.toThrow(/no agent named reader is on/);
    expect(script.sent).toEqual([]);
  });

  // proves §4.3 V6-7 for an agent's words: nothing above what the project's models may be given
  it("starts no agent whose words are above the project's models", async () => {
    await ok("projects.add", { name: "open", path: join(work, "open") });
    await expect(create({ project: "open", agent: "reader" })).rejects.toThrow(/service\.skills\.sensitivity/);
  });
});

describe("Increment 2.3 item 1: an agent only narrows", () => {
  // proves item 1: what the kernel is asked for is the same with an agent, but for its limit on tools
  it("changes nothing in the kernel's request but a limit on tools", async () => {
    agents = [agent("reader", { tools: ["Read", "Bash"] }), agent("free")];
    await create();
    await create({ agent: "free" });
    await create({ agent: "reader" });
    const [plain, free, narrowed] = asked(script);
    expect(plain).not.toHaveProperty("tools");
    expect(free).toEqual(plain);
    expect(narrowed).toEqual({ ...plain, tools: ["Read", "Bash"] });
  });

  // proves item 1: its values sit at the agent's layer, below the session's; an unknown one fails closed
  it("applies its parameter values below the session's own", async () => {
    agents = [agent("reader", { parameters: { "service.skills.list_bytes": 100 } })];
    const made = await create({ agent: "reader" });
    expect(await ok("parameters.effective", { scope: "session", target: made.id })).toMatchObject({ "service.skills.list_bytes": { value: 100, layer: "agent", source: "the agent reader 1.0.0" } });
    expect(await ok("parameters.set", { scope: "session", target: made.id, id: "service.view.diff_lines", value: 3 })).toMatchObject({ "service.skills.list_bytes": { value: 100 }, "service.view.diff_lines": { value: 3 } });
    agents = [agent("reader", { parameters: { "none.such": 1 } })];
    await expect(create({ agent: "reader" })).rejects.toThrow(/none\.such/);
  });

  // proves item 1: its skills are the only ones its session has: in the list, by name, and by a file's path
  it("has only the skills it names", async () => {
    skills = [packed("tidy", "skill"), packed("count", "skill")];
    agents = [agent("reader", { skills: ["tidy"] })];
    const made = await create({ agent: "reader" });
    await expect(ok("sessions.send", { session: made.id, text: "", skill: "count" })).rejects.toThrow(/does not work with the skill count/);
    await ok("sessions.send", { session: made.id, text: "", skill: "tidy" });
    expect(script.told.at(-1)).toContain(join("/store", "tidy", "SKILL.md"));
    expect(script.told.at(-1)).not.toContain(join("/store", "count"));
    const [run = ""] = (await ok("sessions.show", { session: made.id })).runs;
    expect(manager.skillRead(run, join("/store", "tidy", "SKILL.md"))).toMatchObject({ ok: true });
    expect(manager.skillRead(run, join("/store", "count", "SKILL.md"))).toMatchObject({ ok: false });
  });
});

describe("Increment 2.3 item 3: a profile from a package", () => {
  // proves item 3: it is listed in its project, applies with the session's authority, and is journalled whole
  it("applies to the session that names it, and to no other", async () => {
    profiles = [profile("brief", { "service.view.diff_lines": 2 })];
    expect(await ok<ProfileView[]>("profiles.list")).toEqual([{ name: "careful", title: "careful", values: { "service.view.diff_lines": 7 }, package: null }]);
    expect(await ok<ProfileView[]>("profiles.list", { project: "app" })).toEqual([{ name: "brief", title: "The brief", values: { "service.view.diff_lines": 2 }, package: { version: "1.0.0", hash: HASH("a") } }, expect.objectContaining({ name: "careful" })]);
    const made = await create({ profile: "brief" });
    expect(await ok("parameters.effective", { scope: "session", target: made.id })).toMatchObject({ "service.view.diff_lines": { value: 2, layer: "session" } });
    expect(await ok("parameters.effective", { scope: "project", target: "app" })).not.toMatchObject({ "service.view.diff_lines": { value: 2 } });
    expect(notes(made.id)[0]).toMatchObject({ type: "service_session", profile: "brief", packaged: { name: "brief", version: "1.0.0", values: { "service.view.diff_lines": 2 } } });
  });

  // proves item 3: the session keeps the values it was started with when the package changes or goes, across a restart
  it("keeps its values when the package goes, and leaves the operator's own of that name alone", async () => {
    profiles = [profile("brief", { "service.view.diff_lines": 2 }), profile("careful", { "service.view.diff_lines": 1 })];
    const made = await create({ profile: "brief" });
    expect((await create({ profile: "careful" })).packaged).toBeNull();
    profiles = [];
    // He now has one of that name too.
    base = [{ layer: "operator", source: "operator.jsonc", profiles: { brief: { "service.view.diff_lines": 9 } } }];
    await stop();
    await start();
    expect(await ok("parameters.effective", { scope: "session", target: made.id })).toMatchObject({ "service.view.diff_lines": { value: 2 } });
    await ok("sessions.resume", { session: made.id });
    expect((await ok("sessions.send", { session: made.id, text: "hello" })).state).toBe("ended");
  });

  it("refuses a value the session's layer may not set", async () => {
    profiles = [profile("greedy", { "service.run.minutes": 9 })];
    await expect(create({ profile: "greedy" })).rejects.toThrow(/service\.run\.minutes/);
  });
});
