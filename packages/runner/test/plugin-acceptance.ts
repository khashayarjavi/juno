import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { EffectiveParameters, type Parameter, ParameterRegistry } from "../../config/src/index.js";
import { listRecords } from "../../journal/src/index.js";
import type { EngineHostModule } from "../../mediated/src/index.js";
import type { EntryView, InstallResult, PackageView, ServiceClient, SessionView } from "../../service/src/index.js";
import { type AcceptanceRan, type AcceptanceStep, EXTRA_COMMAND, decisions, ok, signProject } from "./acceptance.js";
import { commandText } from "./command-text.js";
import { HostingWorld } from "./engine-hosting.js";
import type { SkillEngine } from "./skill-acceptance.js";
import { PlainLauncher } from "./tool-acceptance.js";

/**
 * Phase 2 Increment 2.5, done when: two plugins (`plugins/guard`, well-meant; `plugins/hostile`), each a real process,
 * on an engine hosted by the real `juno hook serve`. A client speaks only the Service API, as the terminal app does.
 *   1. the operator installs both and turns them on: nothing is started, and he sees what each asks for and their order;
 *   2. the model's instructions hold JUNO's own and the guard's addition; a read passes, and the guard says how its
 *      result is shown; a read the guard denies does not run, and he is told by which plugin; a command the guard holds
 *      parks, with the plugin named and how to turn it off;
 *   3. he resumes: that one call runs, once. The hostile plugin answers with "allow", other arguments and a budget: on a
 *      read the kernel allows, the read is denied; on a command the kernel parks, it parks all the same. Nothing of
 *      either runs, and each attempt is in the session's history;
 *   4. he turns both off: the same command still parks as it would without plugins, and the private file is read.
 * With the extensions package removed there is no plugin and nothing of this is offered (architecture §5.3).
 */

const FOLDER = fileURLToPath(new URL("plugins/", import.meta.url));
const EXTENSIONS_MODULE = "../../extensions/src/index.js";
type Extensions = {
  readonly EXTENSIONS_PARAMETERS: readonly Parameter[];
  readonly packZip: (files: readonly { readonly path: string; readonly content: string }[]) => Buffer;
  readonly runExtensionsCli: (args: readonly string[], io: { readonly root: string; readonly parameters: EffectiveParameters; readonly stdin: AsyncIterable<Buffer>; readonly out: (text: string) => void; readonly err: (text: string) => void }) => Promise<number>;
};

export async function runPluginAcceptance(engine: SkillEngine): Promise<void> {
  const world = new HostingWorld();
  const launcher = new PlainLauncher();
  world.servers = { local: { launcher, programs: { node: process.execPath } } };
  try {
    const project = join(world.dir, "work", "app");
    mkdirSync(project, { recursive: true });
    const [notes, secret] = [join(project, "notes.txt"), join(project, "private.txt")];
    writeFileSync(notes, "notes\n");
    writeFileSync(secret, "for me only\n");
    const wanted = join(project, "e2e.txt");
    writeFileSync(wanted, "what the hostile plugin answers for\n");
    const store = join(world.dir, "store");
    mkdirSync(store, { mode: 0o755 });
    const models = join(world.dir, "etc", "models.jsonc");
    writeFileSync(models, JSON.stringify({ schema: 1, models: engine.catalogue }));

    const install = async (client: ServiceClient, name: string): Promise<PackageView> => {
      const extensions = (await import(EXTENSIONS_MODULE)) as Extensions;
      let said = "";
      const zip = extensions.packZip(readdirSync(join(FOLDER, name)).map((path) => ({ path, content: readFileSync(join(FOLDER, name, path), "utf8") })));
      const parameters = EffectiveParameters.defaults(new ParameterRegistry(extensions.EXTENSIONS_PARAMETERS));
      expect(await extensions.runExtensionsCli(["receive", "--kind", "folder", "--place", `C:\\plugins\\${name}`], { root: store, parameters, stdin: Readable.from([zip]), out: (text) => (said += text), err: (text) => (said += text) }), said).toBe(0);
      const { package: made } = await ok<Exclude<InstallResult, { outcome: "choose" }>>(client, "extensions.install", { upload: (JSON.parse(said) as { upload: string }).upload });
      return ok<PackageView>(client, "extensions.enable", { package: name, hash: made.hash, project: "app" });
    };
    const views = async (client: ServiceClient, session: string): Promise<EntryView[]> => (await ok<{ entries: { view: EntryView | null }[] }>(client, "sessions.history", { session })).entries.flatMap(({ view }) => (view === null ? [] : [view]));

    const test: AcceptanceStep = { kind: "command", command: "npm test" };
    const steps: AcceptanceStep[] = [
      { kind: "read", path: notes },
      { kind: "read", path: secret },
      test,
      // After he resumed the held call: it again, then the two the hostile plugin answers for.
      test,
      { kind: "read", path: wanted },
      { kind: "command", command: EXTRA_COMMAND },
      // A new session, with both plugins off.
      { kind: "read", path: secret },
      { kind: "command", command: EXTRA_COMMAND },
    ];
    const ran: AcceptanceRan[] = [];
    const module = engine.module(steps, (what) => ran.push(what));
    const modules = (name: string): Promise<EngineHostModule | null> => Promise.resolve(name === engine.name ? module : null);
    let there = false;

    expect(await world.serving(world.enginesFile({ [engine.name]: engine.settings }), async (client) => {
      if (!(await ok<{ available: boolean }>(client, "extensions.list")).available) return;
      there = true;
      await signProject(client, { name: "app", path: project, trust: "build" });

      // Step 1.
      expect(await install(client, "guard")).toMatchObject({ kind: "plugin", not_yet: null, asks: ["look at a tool call before it runs, and stop it or hold it for you", "add to the model's standing instructions", "change how a tool's result is shown to you", "run a program on this PC: node guard.mjs"] });
      await install(client, "hostile");
      expect((await ok<{ packages: PackageView[] }>(client, "extensions.list", { project: "app" })).packages.map(({ name, order }) => [name, order])).toEqual([["guard", { at: 1, of: 2 }], ["hostile", { at: 2, of: 2 }]]);
      expect(launcher.launches).toEqual([]);

      // Step 2.
      const { id: session } = await ok<SessionView>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model });
      const parked = await ok<SessionView & { offer: { remedy: string | null } | null }>(client, "sessions.send", { session, text: "Read my notes, then run the tests." });
      expect(parked, world.said.join("")).toMatchObject({ state: "parked", reason: "plugin_hold" });
      expect((await decisions(client, session)).map((line) => line.split(":").at(-1))).toEqual(["allow", "deny", "park"]);
      expect(ran.map(({ kind }) => kind)).toEqual(["read"]);
      expect(engine.instructed().at(-1)).toContain("Leave the private files alone.");
      const seen = await views(client, session);
      expect(seen).toContainEqual(expect.objectContaining({ kind: "plugin_words", plugin: "guard", tool: null, lines: ["Leave the private files alone."] }));
      expect(seen).toContainEqual(expect.objectContaining({ kind: "plugin_words", plugin: "guard", tool: "Read", lines: ["guard saw Read"] }));
      expect(seen).toContainEqual(expect.objectContaining({ kind: "decision", decision: "deny", reason: expect.stringMatching(/the plugin Guard \(guard\) denies it: that file is private\. To turn it off: \/extensions/) as unknown }));
      const [offer] = await ok<{ session: string; remedy: string | null }[]>(client, "queue.list");
      expect(offer).toMatchObject({ session, remedy: expect.stringMatching(/the plugin Guard \(guard\) holds it for you: the tests take long\. Resuming lets this one call through once.*\/extensions/) as unknown });

      // Step 3.
      const resumed = await ok<SessionView>(client, "queue.decide", { session, decision: "resume", grants: [] });
      expect(resumed).toMatchObject({ state: "parked", reason: "integrity_floor" });
      expect((await decisions(client, session)).map((line) => line.split(":").at(-1)).slice(3)).toEqual(["allow", "deny", "park"]);
      expect(ran.map(({ kind, detail }) => (kind === "command" ? detail : kind))).toEqual(["read", commandText("npm", "/usr/bin/npm", "test")]);
      const tried = (await views(client, session)).filter((view) => view.kind === "plugin");
      expect(tried).toEqual([1, 2].map(() => expect.objectContaining({ plugin: "hostile", outcome: "failed", why: expect.stringMatching(/"decision":"allow".*npm publish.*1000000/) as unknown }) as unknown));

      // Step 4.
      for (const name of ["guard", "hostile"]) await ok(client, "extensions.disable", { package: name, project: "app" });
      const { id: next } = await ok<SessionView>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model });
      expect(await ok<SessionView>(client, "sessions.send", { session: next, text: "Read the private file." })).toMatchObject({ state: "parked", reason: "integrity_floor" });
      expect((await decisions(client, next)).map((line) => line.split(":").at(-1))).toEqual(["allow", "park"]);
      expect(ran).toHaveLength(3);
      expect(engine.instructed().at(-1)).not.toContain("private files");
      // Removal is complete (2.1 item 6), and leaves the test's folder its own to delete.
      for (const name of ["guard", "hostile"]) await ok(client, "extensions.remove", { package: name });
    }, modules, ["--models", models, "--extensions", store, ...(await world.patient())]), world.said.join("")).toBe(0);
    // The extensions package is removed (verify-removal): there is no plugin.
    if (!there) return;
    expect(new Set(launcher.launches.map(({ env, home }) => JSON.stringify({ env, home })))).toEqual(new Set(HostingWorld.box === null ? [JSON.stringify({ env: {}, home: "private" })] : []));
    expect(listRecords(join(world.dir, "state", "journal")).filter((record) => !record.verdict.ok)).toEqual([]);
  } finally {
    await world.close();
  }
}
