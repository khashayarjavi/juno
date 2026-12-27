import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { EffectiveParameters, type Parameter, ParameterRegistry } from "../../config/src/index.js";
import { sshsigSign } from "../../enforcement/src/index.js";
import { TEST_OPERATOR_KEY } from "../../enforcement/test/index.js";
import { listRecords } from "../../journal/src/index.js";
import type { EngineHostModule } from "../../mediated/src/index.js";
import { type DraftAnswer, type EntryView, type InstallResult, type PackageView, type ServiceClient, type SessionView, type ToolLook, offeredName } from "../../service/src/index.js";
import { journalReport } from "../src/journal-report.js";
import { type AcceptanceRan, type AcceptanceStep, decisions, ok, signProject } from "./acceptance.js";
import { HostingWorld } from "./engine-hosting.js";
import { handbook } from "./system-acceptance.js";
import { PlainLauncher, type ToolEngine } from "./tool-acceptance.js";

/**
 * Phase 2 Increment 2.7 item 1: the phase's acceptance, end to end, on an engine hosted by the real `juno hook serve`.
 * A client speaks only the Service API, as the terminal app does. In order:
 *   1. what JUNO holds is written down; then a skill, a tool server, a restricting plugin and the invented system are
 *      installed and turned on, and the server's tools approved;
 *   2. one session uses all four: it opens the skill, is given the system's document whole, reads through the server,
 *      and has one call denied by the plugin; a call that needs the server's own grant parks;
 *   3. the service is started again on the same journal while the call is parked: the session is resumed, the
 *      plugin still denies, and the call,
 *      which did not run meanwhile, parks again; he approves that one call, it runs once, and the session's work ends;
 *   4. the skill is upgraded, and the resumed session opens the new version and no longer the old; he goes back, and it
 *      opens the old one and no longer the new;
 *   5. all four are removed: what JUNO holds and says is what was written down in step 1, a new session has none of
 *      them, and the whole journal verifies, against the anchors too.
 * With the extensions package removed, nothing of this is offered (architecture §5.3).
 */

const FOLDERS = { "count-words": "skills/count-words/", notebook: "servers/notebook/", guard: "plugins/guard/", "night-watch": "systems/night-watch/" } as const;
type Name = keyof typeof FOLDERS;
const NAMES = Object.keys(FOLDERS) as Name[];
const EXTENSIONS_MODULE = "../../extensions/src/index.js";
type Extensions = {
  readonly EXTENSIONS_PARAMETERS: readonly Parameter[];
  readonly packZip: (files: readonly { readonly path: string; readonly content: string }[]) => Buffer;
  readonly runExtensionsCli: (args: readonly string[], io: { readonly root: string; readonly parameters: EffectiveParameters; readonly stdin: AsyncIterable<Buffer>; readonly out: (text: string) => void; readonly err: (text: string) => void }) => Promise<number>;
};

/** Every folder and file under `folder`, each file with its content, except the ones whose path starts with one of `except`. */
function everything(folder: string, except: readonly string[]): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .map((entry) => ({ entry, path: join(entry.parentPath, entry.name) }))
    .filter(({ path }) => !except.some((start) => path.startsWith(start)))
    .map(({ entry, path }) => `${path.slice(folder.length)} ${entry.isFile() ? readFileSync(path, "latin1") : "(not a file)"}`)
    .sort();
}

export async function runPhase2Acceptance(engine: ToolEngine): Promise<void> {
  const world = new HostingWorld();
  const launcher = new PlainLauncher();
  world.servers = { local: { launcher, programs: { node: process.execPath } } };
  try {
    const project = join(world.dir, "work", "app");
    mkdirSync(project, { recursive: true });
    const secret = join(project, "private.txt");
    writeFileSync(secret, "for me only\n");
    const store = join(world.dir, "store");
    mkdirSync(store, { mode: 0o755 });
    const models = join(world.dir, "etc", "models.jsonc");
    const own = `${engine.name}/${engine.model}`;
    // The session's model has room for the system's document.
    writeFileSync(models, JSON.stringify({ schema: 1, models: { ...engine.catalogue, [own]: { says: "The session's model.", ceiling: "internal", context: 200_000 } } }));
    const enginesFile = world.enginesFile({ [engine.name]: engine.settings });
    const journal = join(world.dir, "state", "journal");

    const install = async (client: ServiceClient, name: Name, edit: (path: string, text: string) => string = (_path, text) => text): Promise<Exclude<InstallResult, { outcome: "choose" }>> => {
      const extensions = (await import(EXTENSIONS_MODULE)) as Extensions;
      const folder = fileURLToPath(new URL(FOLDERS[name], import.meta.url));
      const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(folder.length).replaceAll("\\", "/"));
      const zip = extensions.packZip([...files.map((path) => ({ path, content: edit(path, readFileSync(join(folder, path), "utf8")) })), ...(name === "night-watch" ? [{ path: "handbook.md", content: handbook("first edition") }] : [])]);
      const parameters = EffectiveParameters.defaults(new ParameterRegistry(extensions.EXTENSIONS_PARAMETERS));
      let said = "";
      expect(await extensions.runExtensionsCli(["receive", "--kind", "folder", "--place", `C:\\packages\\${name}`], { root: store, parameters, stdin: Readable.from([zip]), out: (text) => (said += text), err: (text) => (said += text) }), said).toBe(0);
      return ok(client, "extensions.install", { upload: (JSON.parse(said) as { upload: string }).upload });
    };
    const sign = (client: ServiceClient, draft: DraftAnswer): Promise<unknown> => ok(client, "grants.sign", { draft: draft.draft, signature: sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), TEST_OPERATOR_KEY) });
    const views = async (client: ServiceClient, session: string): Promise<EntryView[]> => (await ok<{ entries: { view: EntryView | null }[] }>(client, "sessions.history", { session })).entries.flatMap(({ view }) => (view === null ? [] : [view]));
    /** The kernel's decisions on the session's calls after the first `from`, by the words they end in. */
    const outcomes = async (client: ServiceClient, session: string, from = 0): Promise<(string | undefined)[]> => (await decisions(client, session)).slice(from).map((line) => line.split(":").at(-1));
    /**
     * What JUNO holds, beside its journal and that journal's anchors, and what it says of itself. Two things JUNO makes
     * when it first needs them stay, and hold nothing of a package: the kernel's list of locks, made by any session, and
     * the folder for tool servers' keys, empty (a key left in it would be listed as a file of its own).
     */
    const made = ['/locks/locks.json {"owners":{},"held":[],"waits":{}}', "/tool-keys (not a file)"];
    const holds = async (client: ServiceClient): Promise<unknown> => ({
      files: ["store", "etc", "state"].map((folder) => everything(join(world.dir, folder), [journal, join(world.dir, "state", "juno-anchors")]).filter((line) => !made.includes(line.trimEnd().replaceAll("\\", "/")))),
      says: await Promise.all([
        ...["extensions.list", "agents.list", "skills.list", "tools.list", "profiles.list", "projects.show", "models.list"].map((op) => ok(client, op, { project: "app" })),
        ok(client, "parameters.schema"),
        ok(client, "parameters.effective", { scope: "service" }),
      ]),
    });

    const ran: AcceptanceRan[] = [];
    /** Starts the service on the same journal, the engine's model playing `steps`. */
    const start = async (steps: readonly AcceptanceStep[], drive: (client: ServiceClient) => Promise<void>): Promise<void> => {
      ran.length = 0;
      const module = engine.module(steps, (what) => ran.push(what));
      const modules = (wanted: string): Promise<EngineHostModule | null> => Promise.resolve(wanted === engine.name ? module : null);
      expect(await world.serving(enginesFile, drive, modules, ["--models", models, "--extensions", store, ...(await world.patient())]), world.said.join("")).toBe(0);
    };
    const file = (hash: string, path: string): string => join(store, "kept", hash, "files", path);
    const open = (path: string): AcceptanceStep => ({ kind: "read", path });
    const answer: AcceptanceStep = { kind: "answer", text: "Done." };
    const sendNote: AcceptanceStep = { kind: "tool", tool: offeredName("notebook", "send_note"), input: { to: "a friend" } };
    const hashes = new Map<Name, string>();
    let before: unknown = null;

    // Step 1.
    await start([], async (client) => {
      if (!(await ok<{ available: boolean }>(client, "extensions.list")).available) return;
      await signProject(client, { name: "app", path: project, trust: "build" });
      before = await holds(client);
      for (const name of NAMES) {
        const installed = await install(client, name);
        expect(installed).toMatchObject({ outcome: "installed", package: { name, on: { anywhere: false } } });
        hashes.set(name, installed.package.hash);
        await ok(client, "extensions.enable", { package: name, hash: installed.package.hash, project: "app" });
      }
      await ok(client, "tools.key", { project: "app", package: "notebook", key: "NOTEBOOK_KEY", value: "nb-0123456789" });
      const { seen } = await ok<ToolLook>(client, "tools.look", { project: "app", package: "notebook" });
      await sign(client, await ok<DraftAnswer>(client, "tools.draft", { project: "app", package: "notebook", seen, classes: {} }));
      expect(await holds(client)).not.toEqual(before);
    });
    // The extensions package is removed (verify-removal): there is nothing to accept.
    if (before === null) return;
    const [skill, system] = [file(hashes.get("count-words") ?? "", "SKILL.md"), file(hashes.get("night-watch") ?? "", "handbook.md")];

    // Step 2.
    let session = "";
    await start([open(skill), open(system), answer, { kind: "tool", tool: offeredName("notebook", "read_note"), input: {} }, open(secret), sendNote], async (client) => {
      session = (await ok<SessionView>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model })).id;
      const parked = await ok<SessionView>(client, "sessions.send", { session, text: "Look after the light, and tell a friend." });
      expect(parked, `${world.said.join("")}${JSON.stringify(parked)}`).toMatchObject({ state: "parked", park: { target: { field: "input", value: JSON.stringify({ to: "a friend" }) } } });
      expect(await outcomes(client, session)).toEqual(["allow", "allow", "allow", "deny", "park"]);
      expect(ran).toEqual([skill, system].map((detail) => ({ kind: "read", detail })));
      expect(engine.answers()).toEqual(["buy milk"]);
      const told = engine.instructed().at(-1);
      expect(told).toContain(handbook("first edition"));
      expect(told).toContain("Leave the private files alone.");
      const seen = await views(client, session);
      expect(seen).toContainEqual(expect.objectContaining({ kind: "skill", skill: "count-words", version: "1.0.0", file: "SKILL.md" }));
      expect(seen).toContainEqual(expect.objectContaining({ kind: "document", outcome: "given", title: "The keeper's handbook" }));
      expect(seen).toContainEqual(expect.objectContaining({ kind: "decision", decision: "deny", reason: expect.stringContaining("the plugin Guard (guard) denies it: that file is private") as unknown }));
    });

    // Step 3, and the upgrade of step 4.
    let upgraded = "";
    await start([open(secret), sendNote, sendNote, answer], async (client) => {
      expect(await ok<SessionView[]>(client, "sessions.list", { project: "app" })).toEqual([expect.objectContaining({ id: session, state: "interrupted" })]);
      await ok(client, "sessions.resume", { session });
      expect(await ok<SessionView>(client, "sessions.send", { session, text: "Go on." })).toMatchObject({ state: "parked", park: { target: { field: "input", value: JSON.stringify({ to: "a friend" }) } } });
      expect(engine.answers()).toEqual([]);
      const once = await ok<DraftAnswer>(client, "tools.draft_call", { session });
      await sign(client, once);
      const done = await ok<SessionView>(client, "queue.decide", { session, decision: "resume", grants: [once.grant.id] });
      expect(done.state, JSON.stringify(done)).toBe("ended");
      expect(await outcomes(client, session, 5)).toEqual(["deny", "park", "allow"]);
      expect(engine.answers()).toEqual(["sent to a friend"]);

      const next = await install(client, "count-words", (path, text) => (path === "SKILL.md" ? text.replace(`version: "1.0"`, `version: "1.1"`) : text));
      expect(next).toMatchObject({ outcome: "upgraded", changes: { from: "1.0.0", to: "1.1.0", changed: ["SKILL.md"] }, package: { before: "1.0.0" } });
      upgraded = file(next.package.hash, "SKILL.md");
    });

    // The rest of step 4, and step 5.
    await start([open(upgraded), open(skill), answer, open(skill), open(upgraded), answer, open(skill), open(system), open(secret), answer], async (client) => {
      await ok(client, "sessions.resume", { session });
      const send = async (to: string): Promise<void> => {
        const done = await ok<SessionView>(client, "sessions.send", { session: to, text: "Count the words." });
        expect(done.state, JSON.stringify(done)).toBe("ended");
      };
      await send(session);
      expect(await outcomes(client, session, 8)).toEqual(["allow", "deny"]);
      expect(await ok<PackageView>(client, "extensions.back", { package: "count-words" })).toMatchObject({ version: "1.0.0", hash: hashes.get("count-words"), on: { anywhere: true } });
      await send(session);
      expect(await outcomes(client, session, 10)).toEqual(["allow", "deny"]);
      expect(ran.map(({ detail }) => detail)).toEqual([upgraded, skill]);

      // Step 5.
      await ok(client, "sessions.stop", { session });
      for (const name of NAMES) await ok(client, "extensions.remove", { package: name });
      expect(await holds(client)).toEqual(before);
      const { id: plain } = await ok<SessionView>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model });
      const [launched, answered] = [launcher.launches.length, engine.answers().length];
      await send(plain);
      // Neither the skill nor the document is there; the file only the plugin kept from the model is read.
      expect(await outcomes(client, plain)).toEqual(["deny", "deny", "allow"]);
      expect(engine.instructed().at(-1)).not.toMatch(/count-words|handbook|private files/);
      expect([launcher.launches.length, engine.answers().length]).toEqual([launched, answered]);
    });

    expect(listRecords(journal).filter((record) => !record.verdict.ok)).toEqual([]);
    const report = journalReport(journal, (digest) => [...world.anchors.stored.entries()].filter(([path]) => path.startsWith(`${digest}/`)).map(([, anchor]) => ({ ...anchor })), world.journalKey.publicKey, "not_checked");
    expect(report.ok, JSON.stringify(report).slice(0, 2000)).toBe(true);
  } finally {
    await world.close();
  }
}
