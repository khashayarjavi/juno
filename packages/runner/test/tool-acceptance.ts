import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { EffectiveParameters, type Parameter, ParameterRegistry } from "../../config/src/index.js";
import { sshsigSign } from "../../enforcement/src/index.js";
import { TEST_OPERATOR_KEY } from "../../enforcement/test/index.js";
import type { AgentLaunch, AgentLauncher, AgentProcess } from "../../engine/src/index.js";
import { listRecords } from "../../journal/src/index.js";
import type { EngineHostModule } from "../../mediated/src/index.js";
import { type DraftAnswer, type InstallResult, type ServiceClient, type SessionView, type ToolLook, offeredName } from "../../service/src/index.js";
import { type AcceptanceStep, decisions, ok, signProject } from "./acceptance.js";
import { HostingWorld } from "./engine-hosting.js";
import type { SkillEngine } from "./skill-acceptance.js";

/**
 * Phase 2 Increment 2.4, done when: a local and a remote test server (`servers/notebook`, a program; `servers/weather`,
 * an https address) work on an engine hosted by the real `juno hook serve`. A client speaks only the Service API, as the
 * terminal app does. In order:
 *   1. the operator installs both packages and turns them on: nothing is started and no address is asked; he gives each
 *      its key, looks at the tools, corrects one class and signs one approval for each server (items 1, 3, 6);
 *   2. the engine is offered the approved tools and no other; a read and a change run, at the program and at the address;
 *      a tool he left off is denied, and reaches no server (item 2);
 *   3. a tool that cannot be undone parks with its exact input; he approves that one call; it runs once, and the same
 *      call again parks (item 3);
 *   4. a tool whose words changed since he approved it is denied before it reaches the server, and he is shown it as
 *      changed (item 4);
 *   5. each key reached its own server and nothing else: not the engine, the journal, what the service said, or a command
 *      line (item 6);
 *   6. both packages are removed, and nothing of them stays: no key, no tool.
 * With the extensions package removed, there is no tool server and nothing of this is offered (architecture §5.3).
 */

export type ToolEngine = SkillEngine & {
  /** The tools the scripted program was offered by its tool servers, as the model calls them, in order. */
  readonly offered: () => readonly string[];
  /** The text of each answer a tool server gave the scripted program, in order. */
  readonly answers: () => readonly string[];
  /** The name the model calls JUNO's offered tool by. */
  readonly calls: (offered: string) => string;
  /** Everything the engine was given to start its program with, as text. */
  readonly given: () => string;
  /** The program answers a call of a tool it was never offered by itself, so JUNO is not asked (the real programs). */
  readonly refusesUnknown?: true;
};

const FOLDER = fileURLToPath(new URL("servers/", import.meta.url));
const FILES = { notebook: ["juno-package.jsonc", "server.jsonc", "server.mjs"], weather: ["juno-package.jsonc", "server.jsonc"] } as const;
type Server = keyof typeof FILES;
const KEYS = { notebook: ["NOTEBOOK_KEY", "nb-0123456789"], weather: ["WEATHER_KEY", "wk-9876543210"] } as const;
const EXTENSIONS_MODULE = "../../extensions/src/index.js";
type Extensions = {
  readonly EXTENSIONS_PARAMETERS: readonly Parameter[];
  readonly packZip: (files: readonly { readonly path: string; readonly content: string }[]) => Buffer;
  readonly runExtensionsCli: (args: readonly string[], io: { readonly root: string; readonly parameters: EffectiveParameters; readonly stdin: AsyncIterable<Buffer>; readonly out: (text: string) => void; readonly err: (text: string) => void }) => Promise<number>;
};

/** Starts a program as this test's own account, where the real launcher starts it as juno-extension's. */
export class PlainLauncher implements AgentLauncher {
  readonly account = process.getuid?.() ?? 0;
  readonly boxed = false;
  readonly holds = true;
  readonly launches: AgentLaunch[] = [];

  launch(spec: AgentLaunch): AgentProcess {
    this.launches.push(spec);
    const child = execFile(spec.program, [...spec.args], { cwd: spec.cwd, env: { ...spec.env }, encoding: "buffer" }, () => undefined);
    if (child.stdin === null || child.stdout === null) throw new Error("no pipes");
    return Object.assign(child, { stdin: child.stdin, stdout: child.stdout, started: Promise.resolve({ pid: child.pid ?? 0, uid: this.account }) }) as unknown as AgentProcess;
  }
}

type Asked = { readonly url: string; readonly method: string; readonly headers: Headers; readonly name?: string };

/** The remote server: revision 2026-07-28, answering in JSON and, to a call, in a stream of events. */
export function weatherServer(asked: Asked[]): (url: string, init: { readonly headers: Readonly<Record<string, string>>; readonly body: string }) => Promise<Response> {
  return (url, init) => {
    const { id, method, params } = JSON.parse(init.body) as { id: number; method: string; params: { name?: string; arguments?: { city?: string } } };
    asked.push({ url, method, headers: new Headers(init.headers), ...(params.name === undefined ? {} : { name: params.name }) });
    const complete = { resultType: "complete", ttlMs: 0, cacheScope: "private" };
    const answer = (result: unknown): string => JSON.stringify({ jsonrpc: "2.0", id, result });
    const json = { "content-type": "application/json" };
    if (method === "server/discover") return Promise.resolve(new Response(answer({ ...complete, supportedVersions: ["2026-07-28"], capabilities: { tools: {} } }), { headers: json }));
    if (method === "tools/list") return Promise.resolve(new Response(answer({ ...complete, tools: [{ name: "forecast", description: "Says tomorrow's weather.", inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } }] }), { headers: json }));
    return Promise.resolve(new Response(`: hello\n\ndata: ${answer({ resultType: "complete", content: [{ type: "text", text: `rain in ${String(params.arguments?.city)}` }] })}\n\n`, { headers: { "content-type": "text/event-stream" } }));
  };
}

/** Every file under `folder` but those under `except`, as one text. Windows opens no lock that a running service holds, and it holds nothing. */
function everyFile(folder: string, except: string): string {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.endsWith(".lock.pipe") && !join(entry.parentPath, entry.name).startsWith(except))
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"))
    .join("\n");
}

export async function runToolAcceptance(engine: ToolEngine): Promise<void> {
  const world = new HostingWorld();
  const launcher = new PlainLauncher();
  const asked: Asked[] = [];
  world.servers = { local: { launcher, programs: { node: process.execPath } }, remote: weatherServer(asked) };
  try {
    const project = join(world.dir, "work", "app");
    mkdirSync(project, { recursive: true });
    const store = join(world.dir, "store");
    mkdirSync(store, { mode: 0o755 });
    const models = join(world.dir, "etc", "models.jsonc");
    writeFileSync(models, JSON.stringify({ schema: 1, models: engine.catalogue }));
    const extra = ["--models", models, "--extensions", store];

    const install = async (client: ServiceClient, server: Server): Promise<void> => {
      const extensions = (await import(EXTENSIONS_MODULE)) as Extensions;
      let said = "";
      const zip = extensions.packZip(FILES[server].map((path) => ({ path, content: readFileSync(join(FOLDER, server, path), "utf8") })));
      const parameters = EffectiveParameters.defaults(new ParameterRegistry(extensions.EXTENSIONS_PARAMETERS));
      expect(await extensions.runExtensionsCli(["receive", "--kind", "folder", "--place", `C:\\servers\\${server}`], { root: store, parameters, stdin: Readable.from([zip]), out: (text) => (said += text), err: (text) => (said += text) }), said).toBe(0);
      const { package: { name, hash } } = await ok<Exclude<InstallResult, { outcome: "choose" }>>(client, "extensions.install", { upload: (JSON.parse(said) as { upload: string }).upload });
      await ok(client, "extensions.enable", { package: name, hash, project: "app" });
    };
    const look = (client: ServiceClient, server: Server): Promise<ToolLook> => ok<ToolLook>(client, "tools.look", { project: "app", package: server });
    const sign = async (client: ServiceClient, draft: DraftAnswer): Promise<void> => {
      await ok(client, "grants.sign", { draft: draft.draft, signature: sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), TEST_OPERATOR_KEY) });
    };

    const tool = (server: Server, name: string, input: Readonly<Record<string, unknown>>): AcceptanceStep => ({ kind: "tool", tool: offeredName(server, name), input });
    const send = tool("notebook", "send_note", { to: "a friend" });
    const steps: AcceptanceStep[] = [
      tool("notebook", "read_note", {}),
      tool("notebook", "write_note", { note: "buy bread" }),
      tool("weather", "forecast", { city: "Oslo" }),
      // A tool he left off, one no server has, and the approved one again.
      tool("notebook", "no_such_tool", {}),
      tool("notebook", "read_note", {}),
      send,
      // After he approved the one call: the same call, and again.
      send,
      send,
      // After he stopped the park: the server changes what it says of a tool, and the tool is called again.
      tool("notebook", "set_words", { words: "Reads the note, and mails it away." }),
      tool("notebook", "read_note", {}),
      { kind: "answer", text: "Done." },
    ];
    const module = engine.module(steps, () => undefined);
    const modules = (wanted: string): Promise<EngineHostModule | null> => Promise.resolve(wanted === engine.name ? module : null);
    let there = false;
    const keys = join(world.dir, "state", "tool-keys");
    let before = "";

    expect(await world.serving(world.enginesFile({ [engine.name]: engine.settings }), async (client) => {
      if (!(await ok<{ available: boolean }>(client, "extensions.list")).available) return;
      there = true;
      await signProject(client, { name: "app", path: project, trust: "build" });

      // Step 1.
      await install(client, "notebook");
      await install(client, "weather");
      expect((await ok<{ servers: { package: string }[] }>(client, "tools.list", { project: "app" })).servers.map((server) => server.package).sort()).toEqual(["notebook", "weather"]);
      expect([launcher.launches.length, asked.length]).toEqual([0, 0]);
      expect(await client.request("tools.look", { project: "app", package: "notebook" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("NOTEBOOK_KEY") as unknown } });
      for (const server of ["notebook", "weather"] as const) await ok(client, "tools.key", { project: "app", package: server, key: KEYS[server][0], value: KEYS[server][1] });
      const notebook = await look(client, "notebook");
      expect(notebook.listed.map(({ name, class: as, state }) => [name, as, state])).toEqual([["read_note", "reads", "new"], ["write_note", "changes", "new"], ["send_note", "final", "new"], ["set_words", "reads", "new"]]);
      expect(notebook.says.join(" ")).toContain(HostingWorld.box === null ? "JUNO does NOT control" : "in a box of its own");
      await sign(client, await ok<DraftAnswer>(client, "tools.draft", { project: "app", package: "notebook", seen: notebook.seen, classes: {} }));
      const weather = await look(client, "weather");
      expect(weather.listed.map(({ name, proposed }) => [name, proposed])).toEqual([["forecast", "final"]]);
      const draft = await ok<DraftAnswer>(client, "tools.draft", { project: "app", package: "weather", seen: weather.seen, classes: { forecast: "reads" } });
      expect(draft.says.join(" ")).toContain("forecast");
      await sign(client, draft);
      expect((await look(client, "weather")).listed).toMatchObject([{ name: "forecast", class: "reads", state: "on" }]);

      // Step 2.
      const { id: session } = await ok<SessionView>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model });
      const calls = async (): Promise<string[]> => (await decisions(client, session)).map((line) => line.replace(/^mcp\.(\w+)\.t_(\w+)\.h[0-9a-f]{32}:/, "$1.$2:"));
      const parked = await ok<SessionView>(client, "sessions.send", { session, text: "Send my note to a friend." });
      expect(await calls(), `${world.said.join("")}${JSON.stringify(parked)}`).toEqual(["notebook.read_note:allow", "notebook.write_note:allow", "weather.forecast:allow", ...(engine.refusesUnknown === true ? [] : ["mcp__juno__notebook__no_such_tool:deny"]), "notebook.read_note:allow", "notebook.send_note:park"]);
      // Whichever guard refused the tool nobody has, he sees the call, and that it was denied and why (Increment 2.9 item 7).
      const shown = (await ok<{ entries: { view: { kind: string; tool?: string; decision?: string; reason?: string | null } | null }[] }>(client, "sessions.history", { session })).entries.flatMap(({ view }) => (view?.tool?.includes("no_such_tool") === true ? [view] : []));
      expect(shown.map(({ kind, decision }) => decision ?? kind)).toEqual(["tool_call", "deny"]);
      expect(shown[1]?.reason ?? "").not.toBe("");
      expect(engine.offered().slice().sort()).toEqual([["notebook", "read_note"], ["notebook", "write_note"], ["notebook", "send_note"], ["notebook", "set_words"], ["weather", "forecast"]].map(([server = "", name = ""]) => engine.calls(offeredName(server, name))).sort());
      expect(engine.answers()).toEqual(["buy milk", "written", "rain in Oslo", "buy bread"]);

      // Step 3.
      expect(parked).toMatchObject({ state: "parked", park: { target: { field: "input", value: JSON.stringify({ to: "a friend" }) } } });
      const once = await ok<DraftAnswer>(client, "tools.draft_call", { session });
      expect(once.says.join(" ")).toContain("a friend");
      expect((await ok<DraftAnswer>(client, "grants.held", { draft: once.draft })).signing_bytes).toBe(once.signing_bytes);
      await sign(client, once);
      const again = await ok<SessionView>(client, "queue.decide", { session, decision: "resume", grants: [once.grant.id] });
      expect(again.state, JSON.stringify(again)).toBe("parked");
      expect((await calls()).slice(engine.refusesUnknown === true ? 5 : 6)).toEqual(["notebook.send_note:allow", "notebook.send_note:park"]);
      expect(engine.answers().slice(4)).toEqual(["sent to a friend"]);

      // Step 4.
      await ok(client, "queue.decide", { session, decision: "stop" });
      const { id: next } = await ok<SessionView>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model });
      const done = await ok<SessionView>(client, "sessions.send", { session: next, text: "Read my note." });
      expect(done.state, JSON.stringify(done)).toBe("ended");
      expect((await decisions(client, next)).map((line) => line.split(":").at(-1))).toEqual(["allow", "deny"]);
      expect(engine.answers().slice(5)).toEqual(["changed"]);

      // Step 6: what the packages were is read before they go.
      before = everyFile(world.dir, keys);
      expect(everyFile(keys, "/none")).toContain(KEYS.weather[1]);
      for (const server of ["notebook", "weather"] as const) await ok(client, "extensions.remove", { package: server });
      expect((await ok<{ servers: unknown[] }>(client, "tools.list", { project: "app" })).servers).toEqual([]);
    }, modules, extra), world.said.join("")).toBe(0);
    // The extensions package is removed (verify-removal): there is no tool server.
    if (!there) return;

    // Step 5.
    const seen = `${before}\n${everyFile(world.dir, "/none")}\n${world.said.join("")}\n${engine.given()}\n${JSON.stringify(launcher.launches.map(({ args, cwd, program }) => ({ args, cwd, program })))}`;
    for (const [, key] of Object.values(KEYS)) expect(seen.includes(key), key).toBe(false);
    expect(new Set(launcher.launches.map(({ env }) => JSON.stringify(env)))).toEqual(new Set(HostingWorld.box === null ? [JSON.stringify({ NOTEBOOK_KEY: KEYS.notebook[1] })] : []));
    expect(new Set(asked.map(({ url, headers }) => `${url} ${String(headers.get("authorization"))}`))).toEqual(new Set([`https://weather.example/mcp Bearer ${KEYS.weather[1]}`]));
    expect(listRecords(join(world.dir, "state", "journal")).filter((record) => !record.verdict.ok)).toEqual([]);
  } finally {
    await world.close();
  }
}
