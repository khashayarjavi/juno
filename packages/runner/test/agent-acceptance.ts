import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { EffectiveParameters, type Parameter, ParameterRegistry } from "../../config/src/index.js";
import { listRecords } from "../../journal/src/index.js";
import type { EngineHostModule } from "../../mediated/src/index.js";
import type { AgentView, InstallResult, ServiceClient, SessionView } from "../../service/src/index.js";
import { type AcceptanceRan, type AcceptanceStep, EXTRA_COMMAND, decisions, ok, signProject } from "./acceptance.js";
import { HostingWorld } from "./engine-hosting.js";
import type { SkillEngine } from "./skill-acceptance.js";

/**
 * Phase 2 Increment 2.3, done when: the same agent package (`agents/note-keeper`) works on an engine hosted by the real
 * `juno hook serve`, and an agent asking for a tool beyond the grant gains nothing. A client speaks only the Service API,
 * as the terminal app does. In order:
 *   1. the operator installs the package and turns it on; a session starts as the agent, and records it at its version;
 *   2. the model starts with the agent's words; it reads, which both the agent and the grant allow; its edit, which the
 *      grant allows and the agent does not name, is denied; its command, which the agent names and the grant does not
 *      hold, parks as it would without the agent; nothing but the read ran;
 *   3. a new version that names one tool more waits for the operator;
 *   4. the service stops and starts again: the session goes on as the same agent, at the same version and limit;
 *   5. he turns the agent off: the session takes no more input.
 * With the extensions package removed, there is no agent and nothing of this is offered (architecture §5.3).
 */

const AGENT = fileURLToPath(new URL("agents/note-keeper/", import.meta.url));
const FILES = ["juno-package.jsonc", "agent.jsonc", "agent.md"];
/** The optional extensions package, by name at run time: the core's tests run without it too. */
const EXTENSIONS_MODULE = "../../extensions/src/index.js";
type Extensions = {
  readonly EXTENSIONS_PARAMETERS: readonly Parameter[];
  readonly packZip: (files: readonly { readonly path: string; readonly content: string }[]) => Buffer;
  readonly runExtensionsCli: (args: readonly string[], io: { readonly root: string; readonly parameters: EffectiveParameters; readonly stdin: AsyncIterable<Buffer>; readonly out: (text: string) => void; readonly err: (text: string) => void }) => Promise<number>;
};

export async function runAgentAcceptance(engine: SkillEngine): Promise<void> {
  const world = new HostingWorld();
  try {
    const project = join(world.dir, "work", "app");
    mkdirSync(project, { recursive: true });
    const notes = join(project, "notes.txt");
    writeFileSync(notes, "colour = red\n");
    const store = join(world.dir, "store");
    mkdirSync(store, { mode: 0o755 });
    const models = join(world.dir, "etc", "models.jsonc");
    writeFileSync(models, JSON.stringify({ schema: 1, models: engine.catalogue }));
    const extra = ["--models", models, "--extensions", store];

    /** Installs the agent's package as the Windows app does, its files changed by `edit`. */
    const install = async (client: ServiceClient, edit: (path: string, text: string) => string = (_path, text) => text): Promise<Exclude<InstallResult, { outcome: "choose" }>> => {
      const extensions = (await import(EXTENSIONS_MODULE)) as Extensions;
      let said = "";
      const zip = extensions.packZip(FILES.map((path) => ({ path, content: edit(path, readFileSync(join(AGENT, path), "utf8")) })));
      const parameters = EffectiveParameters.defaults(new ParameterRegistry(extensions.EXTENSIONS_PARAMETERS));
      expect(await extensions.runExtensionsCli(["receive", "--kind", "folder", "--place", "C:\\agents\\note-keeper"], { root: store, parameters, stdin: Readable.from([zip]), out: (text) => (said += text), err: (text) => (said += text) }), said).toBe(0);
      return ok(client, "extensions.install", { upload: (JSON.parse(said) as { upload: string }).upload });
    };

    const read: AcceptanceStep = { kind: "read", path: notes };
    const edit: AcceptanceStep = { kind: "edit", path: notes, from: "red", to: "blue" };
    const steps: AcceptanceStep[] = [read, edit, { kind: "command", command: EXTRA_COMMAND }, edit, { kind: "answer", text: "The colour is red." }];
    const ran: AcceptanceRan[] = [];
    const module = engine.module(steps, (what) => ran.push(what));
    const modules = (wanted: string): Promise<EngineHostModule | null> => Promise.resolve(wanted === engine.name ? module : null);
    const enginesFile = world.enginesFile({ [engine.name]: engine.settings });
    let session: SessionView | null = null;

    // Steps 1 to 3.
    expect(await world.serving(enginesFile, async (client) => {
      if (!(await ok<{ available: boolean }>(client, "extensions.list")).available) return;
      await signProject(client, { name: "app", path: project, trust: "build" });
      const { package: view } = await install(client);
      const { name, hash } = view;
      expect(view.asks).toContain("use the tool WebFetch");
      expect(await ok(client, "agents.list", { project: "app" })).toEqual({ agents: [] });
      expect((await client.request("sessions.create", { project: "app", agent: name, engine: engine.name, model: engine.model }))["ok"]).toBe(false);
      await ok(client, "extensions.enable", { package: name, hash, project: "app" });
      expect((await ok<{ agents: AgentView[] }>(client, "agents.list", { project: "app" })).agents).toMatchObject([{ package: name, hash, refusal: null }]);

      const made = await ok<SessionView>(client, "sessions.create", { project: "app", agent: name, engine: engine.name, model: engine.model });
      expect(made.agent).toMatchObject({ name, version: "1.0.0", hash });
      const parked = await ok<SessionView>(client, "sessions.send", { session: made.id, text: "What do my notes say?" });
      expect(parked, world.said.join("")).toMatchObject({ state: "parked", park: { target: { value: EXTRA_COMMAND } } });
      expect(engine.instructed().at(-1)).toContain("You keep the operator's notes.");
      expect(await decisions(client, made.id)).toEqual(["cc.read:allow", "Edit:deny", "cc.bash.fixed:park"]);
      expect(ran).toEqual([{ kind: "read", detail: notes }]);
      expect(readFileSync(notes, "utf8")).toBe("colour = red\n");

      const next = await install(client, (path, text) => (path === "agent.jsonc" ? text.replace(`"tools": [`, `"tools": ["Edit", `) : text.replace("1.0.0", "1.1.0")));
      expect(next).toMatchObject({ outcome: "waiting", changes: { asks_more: ["use the tool Edit"] }, package: { hash } });
      session = await ok<SessionView>(client, "sessions.show", { session: made.id });
    }, modules, extra), world.said.join("")).toBe(0);
    // The extensions package is removed (verify-removal): there is no agent to start.
    if (session === null) return;
    const { id, agent } = session as SessionView;

    // Steps 4 and 5.
    expect(await world.serving(enginesFile, async (client) => {
      expect((await ok<SessionView>(client, "sessions.show", { session: id })).agent).toEqual(agent);
      await ok(client, "sessions.resume", { session: id });
      const done = await ok<SessionView>(client, "sessions.send", { session: id, text: "Make it blue." });
      expect(done.state, JSON.stringify(done)).toBe("ended");
      expect((await decisions(client, id)).slice(3)).toEqual(["Edit:deny"]);
      expect(engine.instructed().at(-1)).toContain("You keep the operator's notes.");
      expect(ran).toHaveLength(1);
      await ok(client, "extensions.disable", { package: agent?.name });
      expect(await client.request("sessions.send", { session: id, text: "And now?" })).toMatchObject({ ok: false, error: { message: expect.stringContaining("no agent named note-keeper is on") as unknown } });
      await ok(client, "extensions.remove", { package: agent?.name });
    }, modules, extra), world.said.join("")).toBe(0);
    expect(listRecords(join(world.dir, "state", "journal")).filter((record) => !record.verdict.ok)).toEqual([]);
  } finally {
    await world.close();
  }
}
