import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { EffectiveParameters, type Parameter, ParameterRegistry } from "../../config/src/index.js";
import { listRecords } from "../../journal/src/index.js";
import type { EngineHostModule } from "../../mediated/src/index.js";
import type { AgentView, EntryView, InstallResult, PackageView, ServiceClient, SessionView, SkillView } from "../../service/src/index.js";
import { type AcceptanceRan, type AcceptanceStep, ok, signProject } from "./acceptance.js";
import { HostingWorld } from "./engine-hosting.js";
import type { SkillEngine } from "./skill-acceptance.js";

/**
 * Phase 2 Increment 2.6, done when: an invented system (`systems/night-watch`: one agent, two skills, a reference document
 * of at least 23,000 words, declared versions) passes on an engine hosted by the real `juno hook serve`. A client speaks
 * only the Service API, as the terminal app does. In order:
 *   1. a system whose parts do not fit each other is refused with the reason; the right one is installed once, turned on
 *      once, and its agent and skills are there; what needs memory is listed as not active yet;
 *   2. the model has no room for the document: nothing of it is read, and JUNO says so and names the models it fits;
 *   3. an upgrade says which parts changed, and stays on where it was on;
 *   4. on a model with room: the session starts without the document's text; the model opens it, and by itself goes on
 *      with the whole of it, to the byte, in its instructions;
 *   5. he turns the system off, and removes it: nothing of it is left in the store.
 * With the extensions package removed, there is no system and nothing of this is offered (architecture §5.3).
 */

const SYSTEM = fileURLToPath(new URL("systems/night-watch/", import.meta.url));
/** The optional extensions package, by name at run time: the core's tests run without it too. */
const EXTENSIONS_MODULE = "../../extensions/src/index.js";
type Extensions = {
  readonly EXTENSIONS_PARAMETERS: readonly Parameter[];
  readonly packZip: (files: readonly { readonly path: string; readonly content: string }[]) => Buffer;
  readonly runExtensionsCli: (args: readonly string[], io: { readonly root: string; readonly parameters: EffectiveParameters; readonly stdin: AsyncIterable<Buffer>; readonly out: (text: string) => void; readonly err: (text: string) => void }) => Promise<number>;
};

/** The document: over 24,000 words, with text a careless copy would change (line ends, trailing blanks, a template's marks). */
export function handbook(edition: string): string {
  const rules = Array.from({ length: 2_000 }, (_, at) => `Rule ${String(at + 1)}: at hour ${String(at % 24)} the keeper looks at the light again.`);
  return [`# The keeper's handbook, ${edition}`, "", "  {title} $& $1 \\n — “as it is”  \r", ...rules, "", "The last rule: the light never goes out.  ", ""].join("\n");
}

export async function runSystemAcceptance(engine: SkillEngine): Promise<void> {
  expect(handbook("x").split(/\s+/).filter((word) => word !== "").length).toBeGreaterThanOrEqual(23_000);
  const world = new HostingWorld();
  try {
    const project = join(world.dir, "work", "app");
    mkdirSync(project, { recursive: true });
    const store = join(world.dir, "store");
    mkdirSync(store, { mode: 0o755 });
    const models = join(world.dir, "etc", "models.jsonc");
    const own = `${engine.name}/${engine.model}`;
    const others = Object.keys(engine.catalogue).filter((key) => key !== own);
    /** The operator's catalogue: his session's model has room for `context` tokens, every other for a million. */
    const catalogue = (context: number): void => writeFileSync(models, JSON.stringify({ schema: 1, models: { ...Object.fromEntries(others.map((key) => [key, { ...(engine.catalogue[key] as object), context: 1_000_000 }])), [own]: { says: "The session's model.", ceiling: "internal", context } } }));
    const extra = ["--models", models, "--extensions", store];

    /** Sends the system as the Windows app does, its files changed by `edit`. */
    const install = async (client: ServiceClient, edition: string, edit: (path: string, text: string) => string = (_path, text) => text): Promise<Exclude<InstallResult, { outcome: "choose" }>> => {
      const extensions = (await import(EXTENSIONS_MODULE)) as Extensions;
      let said = "";
      const files = readdirSync(SYSTEM, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(SYSTEM.length).replaceAll("\\", "/"));
      const zip = extensions.packZip([...files.map((path) => ({ path, content: edit(path, readFileSync(join(SYSTEM, path), "utf8")) })), { path: "handbook.md", content: handbook(edition) }]);
      const parameters = EffectiveParameters.defaults(new ParameterRegistry(extensions.EXTENSIONS_PARAMETERS));
      expect(await extensions.runExtensionsCli(["receive", "--kind", "folder", "--place", "C:\\night-watch"], { root: store, parameters, stdin: Readable.from([zip]), out: (text) => (said += text), err: (text) => (said += text) }), said).toBe(0);
      return ok(client, "extensions.install", { upload: (JSON.parse(said) as { upload: string }).upload });
    };
    const parts = async (client: ServiceClient): Promise<string[]> => [
      ...(await ok<{ agents: AgentView[] }>(client, "agents.list", { project: "app" })).agents.map((agent) => `${agent.package} ${String(agent.refusal)}`),
      ...(await ok<{ skills: SkillView[] }>(client, "skills.list", { project: "app" })).skills.map((skill) => skill.package),
    ];
    const seen = async (client: ServiceClient, session: string): Promise<EntryView[]> => (await ok<{ entries: { view: EntryView | null }[] }>(client, "sessions.history", { session })).entries.flatMap(({ view }) => (view === null ? [] : [view]));
    const start = (client: ServiceClient): Promise<SessionView> => ok(client, "sessions.create", { project: "app", agent: "night-keeper", engine: engine.name, model: engine.model });

    const steps: AcceptanceStep[] = [];
    const ran: AcceptanceRan[] = [];
    let module: EngineHostModule | null = null;
    const modules = (wanted: string): Promise<EngineHostModule | null> => Promise.resolve(wanted === engine.name ? module : null);
    let there: PackageView | null = null;

    // Step 1. No engine is needed yet; the paths its script opens are known once the system is in the store.
    catalogue(40_000);
    expect(await world.serving(world.enginesFile({}), async (client) => {
      if (!(await ok<{ available: boolean }>(client, "extensions.list")).available) return;
      await signProject(client, { name: "app", path: project, trust: "build" });
      await expect(install(client, "first edition", (path, text) => (path === "system.jsonc" ? text.replace(`"version": "2.0.0"`, `"version": "3.0.0"`) : text))).rejects.toThrow("Night keeper 1.0.0 works with The keeper's handbook >=2.0.0 <3.0.0, and the one here is 3.0.0");
      const installed = await install(client, "first edition");
      expect(installed).toMatchObject({ outcome: "installed", package: { kind: "system", on: { anywhere: false }, later: [{ title: "The keeper's memory", why: "it needs a memory of its own, which JUNO gets in Phase 4" }] } });
      expect(await parts(client)).toEqual([]);
      there = await ok<PackageView>(client, "extensions.enable", { package: "night-watch", hash: installed.package.hash, project: "app" });
      expect(await parts(client)).toEqual(["night-keeper null", "night-handover", "night-rounds"]);
    }, undefined, extra), world.said.join("")).toBe(0);
    // The extensions package is removed (verify-removal): there is no system to use.
    if (there === null) return;

    // Steps 2 and 3.
    const enginesFile = world.enginesFile({ [engine.name]: engine.settings });
    const file = (hash: string, path: string): string => join(store, "kept", hash, "files", path);
    const script = (hash: string): void => {
      steps.splice(0, steps.length, { kind: "read", path: file(hash, "rounds/SKILL.md") }, { kind: "read", path: file(hash, "handbook.md") }, { kind: "answer", text: "One moment." }, { kind: "answer", text: "The light never goes out." });
      ran.length = 0;
      module = engine.module([...steps], (what) => ran.push(what));
    };
    const { hash } = there as PackageView;
    let upgraded = "";
    script(hash);
    expect(await world.serving(enginesFile, async (client) => {
      const { id: session } = await start(client);
      const done = await ok<SessionView>(client, "sessions.send", { session, text: "What is the rule for the light?" });
      expect(done.state, world.said.join("")).toBe("ended");
      expect(ran).toEqual([{ kind: "read", detail: file(hash, "rounds/SKILL.md") }]);
      const views = await seen(client, session);
      expect(views.filter(({ kind }) => kind === "document")).toMatchObject([{ outcome: "no_room", title: "The keeper's handbook", model: own, context: 40_000, fits: others }]);
      expect(views).toContainEqual(expect.objectContaining({ kind: "decision", decision: "deny", reason: expect.stringMatching(others.length === 0 ? /not even in part.*It fits none of the models/ : /not even in part.*It fits these models: /) as unknown }));
      expect(engine.instructed().join("")).not.toContain("The last rule");

      const next = await install(client, "second edition", (path, text) => (path === "system.jsonc" ? text.replace(`"version": "2.0.0"`, `"version": "2.1.0"`) : path === "juno-package.jsonc" ? text.replace("1.0.0", "1.1.0") : text));
      expect(next).toMatchObject({ outcome: "upgraded", changes: { from: "1.0.0", to: "1.1.0", parts: [{ name: "handbook", kind: "document", from: "2.0.0", to: "2.1.0" }], changed: ["handbook.md", "juno-package.jsonc", "system.jsonc"] } });
      expect(await parts(client)).toEqual(["night-keeper null", "night-handover", "night-rounds"]);
      upgraded = next.package.hash;
      await ok(client, "sessions.stop", { session });
    }, modules, extra), world.said.join("")).toBe(0);

    // Steps 4 and 5.
    catalogue(200_000);
    script(upgraded);
    expect(await world.serving(enginesFile, async (client) => {
      const { id: session } = await start(client);
      const done = await ok<SessionView>(client, "sessions.send", { session, text: "What is the rule for the light?" });
      expect(done.state, world.said.join("")).toBe("ended");
      expect(ran.map(({ detail }) => detail)).toEqual([file(upgraded, "rounds/SKILL.md"), file(upgraded, "handbook.md")]);
      const told = engine.instructed();
      expect(told[0]).toContain(file(upgraded, "handbook.md"));
      expect(told[0]).not.toContain("The last rule");
      expect(told.at(-1)).toContain(handbook("second edition"));
      const views = await seen(client, session);
      expect(views.filter(({ kind }) => kind === "document")).toMatchObject([{ outcome: "opened" }, { outcome: "given", version: "2.1.0", model: own, context: 200_000 }]);
      // One input from him; JUNO had the model go on by itself, and it answered.
      expect(views.filter(({ kind }) => kind === "input")).toHaveLength(1);
      expect(views.findLast(({ kind }) => kind === "text")).toMatchObject({ lines: ["The light never goes out."] });

      await ok(client, "extensions.disable", { package: "night-watch" });
      expect(await parts(client)).toEqual([]);
      await ok(client, "extensions.remove", { package: "night-watch" });
      expect(readdirSync(join(store, "kept"))).toEqual([]);
    }, modules, extra), world.said.join("")).toBe(0);
    expect(listRecords(join(world.dir, "state", "journal")).filter((record) => !record.verdict.ok)).toEqual([]);
  } finally {
    await world.close();
  }
}
