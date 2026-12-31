import { programOf } from "../../../test/support/programs.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ParameterRegistry, ParameterStore } from "../../config/src/index.js";
import { GrantStore, type SessionLayer, sshPublicKeyBlob, sshsigSign } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, TEST_OPERATOR_KEY, openTestLayer } from "../../enforcement/test/index.js";
import { fixedCommandRefusal } from "../../mediated/src/index.js";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { onThisSystem, type ChangeKeeper, type Protection, type DraftAnswer, type ExtensionControl, type Found, type InstallFrom, type InstallResult, type LoadedAgent, type LoadedDocument, type LoadedPackage, type LoadedPlugin, type LoadedProfile, type LoadedServer, type ServiceClient, type PackageView, type ServerTool, type PluginConnection, type ToolConnection, type ProviderControl, type ProviderOffer, type ProviderView, SERVICE_PARAMETERS, SHIPPED_TRUST_LEVELS, ServiceApiServer, SessionManager, connectService, layerJournal, readTrustLevels, sessionAccess } from "../../service/src/index.js";
import { ScriptEngine, scriptModels, scriptRegistry } from "../../service/test/index.js";
import { type TuiIo, type DeskResult, runTui } from "../src/index.js";
import { ENFORCEMENT_PARAMETERS } from "../../enforcement/src/index.js";

/**
 * Phase 1 Increment 1.5 item 5 (D-536): snapshot tests of the terminal app against a scripted session. The app runs
 * against a real service (the Service API over its socket, the session manager on a test journal, a signed project
 * grant) and the scripted engine (D-002); the operator's lines go in, and everything the app prints is compared with
 * the committed snapshot. These tests prove what the app shows; they test no logic: the logic is the service's, and is
 * tested at the API (packages/service/test/surface-api.test.ts).
 */

const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]);
const T0 = new Date("2026-12-14T09:00:00.000Z");

/** The trust anchor's line as JUNO Setup names a device key (D-586), here on the test operator's key. */
const ANCHOR_TEXT = `ssh-ed25519 ${sshPublicKeyBlob(TEST_OPERATOR_KEY).toString("base64")} JUNO device key\n`;

let dir: string;
let work: string;
let socket: string;
let layer: SessionLayer;
let server: ServiceApiServer;

/**
 * Increment 1.7: a kernel's record of changes, scripted (the kernel's own undo is proven in
 * packages/mediated/test/undo.test.ts): its changes (whatever the run), and each undo marks the newest not undone.
 */
class ScriptedChanges implements ChangeKeeper {
  /** The runs of deleted conversations it was told to forget (D-794). */
  readonly forgotten: string[] = [];
  forget(runs: readonly string[]): void {
    this.forgotten.push(...runs);
  }
  /** What the kernel would answer of a file somebody changed since (D-685); his `anyway` passes it. */
  since: NonNullable<Awaited<ReturnType<ChangeKeeper["undo"]>>["since"]> = [];
  readonly kept: { session: string; call_seq: number; tool: string; files: { path: string; undone: boolean; made: boolean }[] }[] = [];

  changes(runs: readonly string[]): ReturnType<ChangeKeeper["changes"]> {
    void runs;
    return this.kept.map((change) => ({ ...change, files: change.files.map(({ path, undone }) => ({ path, undone })) }));
  }

  undo(runs: readonly string[], ask: { readonly count: number; readonly file: string | null; readonly anyway?: true }): ReturnType<ChangeKeeper["undo"]> {
    if (this.since.length > 0 && ask.anyway !== true) return Promise.resolve({ outcome: "refused", reason: `somebody changed ${this.since.map((file) => file.path).join(", ")} after JUNO did`, restored: [], since: this.since });
    const restored: { path: string; to: string | null }[] = [];
    void runs;
    for (const change of this.kept.toReversed()) {
      if (restored.length >= ask.count) break;
      for (const file of change.files) {
        if (file.undone || (ask.file !== null && file.path !== ask.file)) continue;
        file.undone = true;
        restored.push({ path: file.path, to: file.made ? null : "0".repeat(64) });
      }
    }
    return Promise.resolve(restored.length === 0 ? { outcome: "refused", reason: "there is no change left to undo in this session", restored } : { outcome: "undone", reason: null, restored });
  }
}

let keeper: ScriptedChanges;

/** A provider's key as the operator pastes it (no real key), and an engine package's providers, scripted. */
const KEY = "not-a-real-key-ZQ7-0123456789";
class ScriptedProviders implements ProviderControl {
  readonly given: (string | null)[] = [];
  models: string[] | null = null;
  readonly live = Array.from({ length: 60 }, (_, index) => `model-${String(index + 1)}`);

  list(): readonly ProviderView[] {
    return [this.#view(), { name: "other", title: "Other AI", key_page: "https://other.example/keys", added: false, models: [], cost: "free", note: "", needs: ["key"], keys: [], own: null }];
  }

  #view(): ProviderView {
    return { name: "acme", title: "Acme AI", key_page: "https://acme.example/keys", added: this.models !== null, models: (this.models ?? []).map((model) => ({ engine: "open", model: `acme/${model}`, ceiling: "internal" })), cost: "free", note: "", needs: ["key"], keys: [], own: null };
  }

  offer(provider: string, key: string | null): Promise<ProviderOffer> {
    this.given.push(key);
    if (key === "wrong") return Promise.reject(new Error("nothing was saved: Acme AI: it refused your key (HTTP 401)"));
    return Promise.resolve({ offer: "o1", provider, models: this.live.map((model) => ({ model, chosen: this.models?.includes(model) ?? false, paid: model === "model-2" })) });
  }

  custom(): Promise<ProviderOffer> {
    return Promise.reject(new Error("not scripted"));
  }

  addKey(): Promise<ProviderView> {
    return Promise.reject(new Error("not scripted"));
  }

  useKey(): ProviderView {
    throw new Error("not scripted");
  }

  renameKey(): ProviderView {
    throw new Error("not scripted");
  }

  removeKey(): ProviderView {
    throw new Error("not scripted");
  }

  add(_offer: string, models: readonly string[]): ProviderView {
    this.models = [...models];
    return this.#view();
  }

  test(): Promise<{ ok: boolean; detail: string }> {
    return Promise.resolve({ ok: true, detail: "its address answered your key" });
  }

  remove(): void {
    this.models = null;
  }
}
let providers: ScriptedProviders;

const HASH = (digit: string): string => digit.repeat(64);
const packageView = (over: Partial<PackageView> = {}): PackageView => ({
  name: "tidy-notes",
  title: "Tidy notes",
  description: "Keeps notes in order.",
  kind: "skill",
  version: "1.0.0",
  hash: HASH("a"),
  source: { kind: "folder", place: "C:\\Users\\me\\tidy", commit: null },
  asks: ["read files"],
  asks_grouped: over.asks ?? ["read files"],
  on: { here: null, anywhere: false, everywhere: false, projects: [], except: [] },
  damaged: null,
  not_yet: null,
  order: null,
  parts: [],
  documents: [],
  later: [],
  waiting: null,
  before: null,
  before_was_on: null,
  before_stays: false,
  holds: [],
  files: ["SKILL.md"],
  ...over,
});

/** The packages part, scripted (the real one is proven in packages/extensions): one package, and what was asked of it. */
class ScriptedExtensions implements ExtensionControl {
  readonly asked: unknown[] = [];
  packages: PackageView[] = [];
  /** What each install answers, in order: a result, or the reason it is refused. */
  answers: (InstallResult | string)[] = [];

  #turn(on: PackageView["on"]): Promise<PackageView> {
    const turned = packageView({ ...this.packages[0], on });
    this.packages = [turned];
    return Promise.resolve(turned);
  }
  list(project: string | null = null): readonly PackageView[] {
    return this.packages.map((view) => ({ ...view, on: { ...view.on, here: project === null ? null : view.on.everywhere || view.on.projects.includes(project) } }));
  }
  show(name = "tidy-notes", project: string | null = null): PackageView {
    const view = this.list(project).find((held) => held.name === name);
    if (view === undefined) throw new Error("no such package is installed");
    return view;
  }
  install(from: InstallFrom): Promise<InstallResult> {
    this.asked.push(from);
    const answer = this.answers.shift() ?? "no answer is scripted";
    if (typeof answer === "string") return Promise.reject(new Error(answer));
    if (answer.outcome !== "choose") this.packages = [answer.package];
    return Promise.resolve(answer);
  }
  enable(name: string, hash: string, project: string | null): Promise<PackageView> {
    this.asked.push({ enable: name, hash, project });
    return this.#turn({ here: null, anywhere: true, everywhere: project === null, projects: project === null ? [] : [project], except: [] });
  }
  disable(name: string, project: string | null): Promise<PackageView> {
    this.asked.push({ disable: name, project });
    return this.#turn({ here: null, anywhere: false, everywhere: false, projects: [], except: [] });
  }
  disableFailing(name: string, _hash: string, project: string): Promise<boolean> {
    this.asked.push({ failing: name, project });
    this.plugged = this.plugged.filter((plugin) => plugin.name !== name);
    return Promise.resolve(true);
  }
  decide(name: string, hash: string, accept: boolean): Promise<PackageView> {
    this.asked.push({ decide: name, hash, accept });
    this.packages = [packageView({ ...this.packages[0], waiting: null, ...(accept ? { version: "2.0.0", before: "1.0.0", before_was_on: true } : {}) })];
    return Promise.resolve(this.show());
  }
  back(name: string): Promise<PackageView> {
    this.asked.push({ back: name });
    const [had] = this.packages;
    this.packages = [packageView({ ...had, version: "1.0.0", before: null, before_was_on: null, before_stays: false, ...(had?.before_was_on === false && !had.before_stays ? { hash: HASH("e"), on: { here: null, anywhere: false, everywhere: false, projects: [], except: [] } } : {}) })];
    return Promise.resolve(this.show());
  }
  remove(name: string): Promise<void> {
    this.asked.push({ remove: name });
    this.packages = [];
    return Promise.resolve();
  }
  names(name: string): readonly string[] {
    return [name];
  }
  documents(): readonly LoadedDocument[] {
    return [];
  }
  documentText(): string | null {
    return null;
  }
  /** The skills on in the project, and what its own folder offers. */
  skills: LoadedPackage[] = [];
  offers: Found = { skills: [], refused: [] };
  loaded(): readonly LoadedPackage[] {
    return this.skills;
  }
  /** The agents and the profiles on in the project. */
  working: LoadedAgent[] = [];
  bundles: LoadedProfile[] = [];
  agents(): readonly LoadedAgent[] {
    return this.working;
  }
  profiles(): readonly LoadedProfile[] {
    return this.bundles;
  }
  /** The tool servers on in the project, what the one there lists, and the keys he gave. */
  toolServers: LoadedServer[] = [];
  listed: ServerTool[] = [];
  given: Record<string, string | null> = {};
  servers(): readonly LoadedServer[] {
    return this.toolServers;
  }
  connect(): ToolConnection {
    return { tools: () => Promise.resolve({ tools: this.listed, refused: [] }), call: () => Promise.reject(new Error("no call is scripted")), close: () => undefined };
  }
  /** The plugins on in the project; each answers what a plugin of its name is scripted to. */
  plugged: LoadedPlugin[] = [];
  plugins(): readonly LoadedPlugin[] {
    return this.plugged;
  }
  connectPlugin({ name }: LoadedPlugin): PluginConnection {
    return { ask: () => (name === "broken" ? Promise.reject(new Error("its program ended (exit 1)")) : Promise.resolve({ add: "Write short lines.\nLeave the drafts alone." } as never)), close: () => undefined };
  }
  keys(name: string): ReturnType<ExtensionControl["keys"]> {
    return (this.toolServers.find((server) => server.name === name)?.server.keys ?? []).map((key) => ({ name: key.name, says: key.says ?? "", set: typeof this.given[key.name] === "string" }));
  }
  setKey(_name: string, key: string, value: string | null): void {
    this.given[key] = value;
  }
  skillAt(): null {
    return null;
  }
  found(): Promise<Found> {
    return Promise.resolve(this.offers);
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}
let packages: ScriptedExtensions;
let engine: ScriptEngine;
/** What the operator set at his own layer. */
let operatorValues: Record<string, unknown>;
/** The models the engine offers; a test may add one. */
let models: string[];
/** The engine offers no model (as an install with no key yet). */
let unusable: boolean;
/** One level on every system, so the screens are the same. */
const protection: Protection = { level: "medium", how: "every AI program runs as juno-agent, an account of its own that cannot read JUNO's keys or journal", why: null };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-tui-"));
  work = join(dir, "work");
  mkdirSync(join(work, "app", "src"), { recursive: true });
  mkdirSync(join(work, "other"), { recursive: true });
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  socket = join(dir, "sock", "api.sock");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the Service API socket", path: socket, kind: "socket" }] });
  operatorValues = {};
  const base = [{ layer: "operator" as const, source: "operator.jsonc", values: operatorValues, profiles: { careful: {} } }];
  const store = new ParameterStore(REGISTRY, base);
  let next = 0;
  keeper = new ScriptedChanges();
  packages = new ScriptedExtensions();
  models = ["script-model"];
  engine = new ScriptEngine("script", { instructed: true, models });
  const manager = SessionManager.open({
    journal: layerJournal(layer),
    engines: await scriptRegistry(engine),
    settings: (name, run) => ({ cwd: run.project.path, engine: name, access: sessionAccess(run.project) }),
    registry: REGISTRY,
    base: () => base,
    newId: () => `s${String((next += 1))}`,
    trust: { levels: () => readTrustLevels([{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }]).map((level) => onThisSystem(level, programOf)), grants: new GrantStore(TEST_ANCHOR), workspace: work, checkCommand: fixedCommandRefusal, anchorText: ANCHOR_TEXT },
    protection,
    clock: () => T0,
    models: () => (unusable ? new Map() : scriptModels("confidential", models.slice(1))()),
    changes: keeper,
    extensions: packages,
    sensitivityOf: () => null,
    // No engine run here is offered a tool; what he approved is judged all the same.
    doors: { open: () => Promise.reject(new Error("no door is scripted")) },
  });
  unusable = false;
  providers = new ScriptedProviders();
  server = new ServiceApiServer(layer, { manager, parameters: () => store.current, providers, extensions: packages });
  await server.listen(socket);
  // The project, at `edit`, its grant signed with the operator's (test) key, as `juno project add` does.
  const client = await connectService(socket);
  const draft = (await client.request("grants.draft", { name: "app", path: join(work, "app"), trust: "edit" }))["result"] as DraftAnswer;
  await client.request("grants.sign", { draft: draft.draft, signature: sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), TEST_OPERATOR_KEY) });
  client.close();
});

afterEach(async () => {
  await server.close();
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Runs `juno` in `cwd` with the operator's lines; answers its exit code and everything it printed, the temporary folder named <tmp> and the grant's id <grant>. */
async function juno(lines: readonly string[], options: { readonly cwd?: string; readonly config?: string; readonly args?: readonly string[]; readonly desk?: TuiIo["desk"]; readonly connect?: TuiIo["connect"] } = {}): Promise<{ code: number; screen: string }> {
  const input = new PassThrough();
  const output = new PassThrough();
  let screen = "";
  output.on("data", (chunk: Buffer) => (screen += chunk.toString("utf8")));
  input.end(lines.map((line) => `${line}\n`).join(""));
  const config = join(dir, "tui.jsonc");
  if (options.config !== undefined) writeFileSync(config, options.config);
  const code = await runTui(["--api", socket, "--config", config, ...(options.args ?? [])], { input, output, cwd: options.cwd ?? join(work, "app", "src"), env: {}, home: dir, connect: options.connect ?? connectService, ...(options.desk === undefined ? {} : { desk: options.desk }) });
  // A grant's id holds its signing time and a random part: shown as <grant>.
  return { code, screen: screen.split(dir).join("<tmp>").split(join("src", "b.ts")).join("src/b.ts").replace(/<tmp>[\\\w.-]+/g, (path) => path.replaceAll("\\", "/")).replace(/\bapp\.edit\.[a-z0-9]+\.[0-9a-f]+\b/g, "<grant>") };
}

describe("Increment 1.5: the terminal app `juno`, against a scripted session (snapshots; D-535, D-536)", () => {
  // proves item 1: in a folder no project holds, `juno` offers to add it, with the trust levels in plain words
  it("offers to add a folder that is in no project", async () => {
    const { code, screen } = await juno([], { cwd: join(work, "other") });
    expect(code).toBe(1);
    await expect(screen).toMatchFileSnapshot("__snapshots__/not-a-project.txt");
  });

  // proves items 1 and 2: it opens on the project holding the folder; chat streams; tool calls show their diff and
  // the kernel's decision, a denied one with its reason
  it("chats, and shows each tool call with its diff and the kernel's decision", async () => {
    const { code, screen } = await juno(["hello", "/model script script-model", "edit /work/app/settings.txt", "deny", "blocked", "/quit"]);
    expect(code).toBe(0);
    await expect(screen).toMatchFileSnapshot("__snapshots__/chat-and-tools.txt");
  });

  // proves item 2: a park is shown with its reason and remedy, and decided in place; a stopped session is resumed
  it("shows a park with its reason and remedy, takes the decision in place, and resumes a stopped session", async () => {
    const { code, screen } = await juno(["/model script script-model", "need cc.bash.fixed command=make deploy", "what now?", "s", "hello", "/sessions", "/resume s1", "hello again"]);
    expect(code).toBe(0);
    await expect(screen).toMatchFileSnapshot("__snapshots__/park-and-resume.txt");
  });

  // proves item 3: the commands /help, /grant, /profile, /model, /params (a free one set, an operator one refused), /sessions,
  // /new, /undo (Increment 1.7: here with nothing to undo) and an unknown one
  it("answers its commands", async () => {
    const { code, screen } = await juno(["/help", "/grant", "/profile", "", "/model", "7", "1", "/model", "", "/profile careful", "/params", "/params set service.view.diff_lines 2", "edit /work/app/a.txt", "/params set service.api.history_page 9", "/sessions", "/new", "/undo", "/nope"]);
    expect(code).toBe(0);
    await expect(screen).toMatchFileSnapshot("__snapshots__/commands.txt");
  });

  // proves Increment 1.7 item 2 (D-547): /changes lists the session's changes; /undo undoes the last one, /undo <n>
  // the last n, /undo <file> one file's; each outcome is the service's journalled entry, streamed; nothing left refuses
  it("lists changes and undoes the last, the last n, and one file", async () => {
    keeper.kept.push(
      { session: "r1", call_seq: 3, tool: "Write", files: [{ path: "/work/app/a.txt", undone: false, made: true }] },
      { session: "r1", call_seq: 7, tool: "Patch", files: [{ path: "/work/app/a.txt", undone: false, made: false }, { path: "/work/app/src/b.ts", undone: false, made: false }] },
      { session: "r1", call_seq: 9, tool: "Edit", files: [{ path: "/work/app/c.txt", undone: false, made: false }] },
    );
    const { code, screen } = await juno(["/undo", "/model script script-model", "/changes", "/undo", "/changes", "/undo src/b.ts", "/undo 2", "/undo", "/undo 1 2 3"]);
    expect(code).toBe(0);
    await expect(screen).toMatchFileSnapshot("__snapshots__/undo.txt");
  });

  // proves P3A-R4 (D-685): a file he changed since is shown, what JUNO left beside what is there now, and he is asked;
  // the command he is given is the one that undoes it
  it("shows what somebody changed since and asks, before an undo", async () => {
    keeper.kept.push({ session: "r1", call_seq: 3, tool: "Edit", files: [{ path: "/work/app/a.txt", undone: false, made: false }] });
    keeper.since = [
      { path: "/work/app/a.txt", known: true, removed: false, lines: { from: 2, left: [], now: Array.from({ length: 14 }, (_none, index) => `my line ${String(index + 1)}`) } },
      { path: "/work/app/gone.txt", known: true, removed: true, lines: null },
      { path: "/work/app/picture.png", known: true, removed: false, lines: null },
    ];
    const { code, screen } = await juno(["/undo", "/model script script-model", "/undo 1 a.txt", "/undo 1 a.txt anyway"]);
    expect(code).toBe(0);
    await expect(screen).toMatchFileSnapshot("__snapshots__/undo-since.txt");
  });

  // proves item 4: the theme, keys and words are the operator's configuration, over the shipped file
  it("takes its theme, keys and words from the operator's configuration", async () => {
    const config = `{ // the operator's own
      "schema": 1, "color": "always", "keys": { "resume": "y", "stop": "n" },
      "words": { "park_choice": "Go on? {resume} / {stop}" }, "theme": { "tool": "1;34" } }`;
    const { screen } = await juno(["/model script script-model", "edit /work/app/settings.txt", "need cc.write", "n"], { config });
    await expect(screen).toMatchFileSnapshot("__snapshots__/configured.txt");
  });

  // proves item 4 (fail closed): a configuration the app cannot read is refused, naming its field, and nothing starts
  it("refuses a configuration it cannot read", async () => {
    const { code, screen } = await juno(["hello"], { config: `{ "schema": 1, "keys": { "resume": "r", "stop": "r" }, "colour": "never" }` });
    expect(code).toBe(2);
    await expect(screen).toMatchFileSnapshot("__snapshots__/config-refused.txt");
  });
});

describe("Increment 1.12: the app the JUNO shortcut opens (D-576)", () => {
  // proves item 1: started by the shortcut (no project in its folder), it opens the last project it opened
  it("opens the last project, and keeps which one it opened", async () => {
    const last = join(dir, "last-project");
    writeFileSync(last, "app\n");
    const { code, screen } = await juno(["/quit"], { cwd: work, args: ["--last", last] });
    expect(code).toBe(0);
    expect(screen).toContain("JUNO, project app (edit)");
    expect(readFileSync(last, "utf8")).toBe("app\n");
  });

  // proves item 1: with no last project, it shows the project list, with each trust level, and opens the one picked
  it("shows the project list when there is no last project, and opens the one picked", async () => {
    const last = join(dir, "last-project");
    const { code, screen } = await juno(["nope", "1", "/quit"], { cwd: work, args: ["--last", last] });
    expect(code).toBe(0);
    expect(screen).toContain("Your projects:");
    expect(screen).toContain("1. app (edit) at <tmp>/work/app");
    expect(screen).toContain("There is no project nope.");
    expect(screen.indexOf("There is no project nope.")).toBeLessThan(screen.indexOf("JUNO, project app (edit)"));
    expect(readFileSync(last, "utf8")).toBe("app\n");
  });

  // proves D-702 at the project list: it is a list like any other, so /keys and /add typed at a list opened from it work,
  // and a command that needs a project says so instead of being taken for a project's name
  it("does a command he types while a list opened from the project list waits", async () => {
    let added = 0;
    const { code, screen } = await juno(["/extensions", "/keys", "/add", "/skill", "1", "/quit"], {
      cwd: work,
      args: ["--last", join(dir, "last-project")],
      desk: async () => {
        added += 1;
        return { status: "cancelled", text: "You chose no folder, so nothing changed.", project: null };
      },
    });
    expect(code).toBe(0);
    expect(added).toBe(1);
    expect(screen).toContain("/skill works inside a project. Type a project's number first.");
    expect(screen).toContain("JUNO, project app (edit)");
  });

  // proves item 3: opened without the desk, what needs it says so and changes nothing
  it("says where /renew works when it was opened without the desk", async () => {
    const { code, screen } = await juno(["/renew", "/quit"]);
    expect(code).toBe(0);
    expect(screen).toContain("/renew works in JUNO as you opened it from its menu");
  });
});

describe("The ruling of 2026-12-22 item 1: JUNO's window stays open during what lies outside a conversation (D-592, D-732)", () => {
  /** A second project, as the desk brings one in: its folder and its signed grant. */
  const bringIn = async (name: string): Promise<void> => {
    mkdirSync(join(work, name));
    const client = await connectService(socket);
    const draft = (await client.request("grants.draft", { name, path: join(work, name), trust: "build" }))["result"] as DraftAnswer;
    await client.request("grants.sign", { draft: draft.draft, signature: sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), TEST_OPERATOR_KEY) });
    client.close();
  };

  // proves item 1: each action shows its result, and the app goes on in the same
  // window: /add opens the new project, the others stay in this one; a cancel or a problem returns to where he was
  it("asks the desk, shows the result, and goes on", async () => {
    const asked: unknown[] = [];
    const answers: DeskResult[] = [
      { status: "done", text: "Sent back.", project: null },
      { status: "cancelled", text: "Nothing was approved and nothing changed.", project: null },
      { status: "problem", text: "It failed.\nThe details are in C:\\juno.log", project: null },
      { status: "done", text: "Project second is in JUNO.", project: "second" },
    ];
    const { code, screen } = await juno(["/send-back", "/renew", "/trust build", "/add", "/quit"], {
      desk: async (request) => {
        asked.push(request);
        if (request["action"] === "add") await bringIn("second");
        return answers.shift() ?? { status: "problem", text: "?", project: null };
      },
    });
    expect(code).toBe(0);
    expect(asked).toEqual([{ action: "sendback", project: "app" }, { action: "renew", project: "app" }, { action: "trust", project: "app", level: "build" }, { action: "add" }]);
    await expect(screen).toMatchFileSnapshot("__snapshots__/desk.txt");
  });

  // proves item 1: from the project list too: a cancelled /add comes back to the list, a done one opens the project; and
  // /projects goes to the list and back into a project, in the same window
  it("adds from the project list, and /projects goes back to it", async () => {
    const last = join(dir, "last-project");
    let times = 0;
    const { code, screen } = await juno(["/add", "/add", "/projects", "app", "/quit"], {
      cwd: work,
      args: ["--last", last],
      desk: async () => {
        times += 1;
        if (times === 1) return { status: "cancelled", text: "You chose no folder, so nothing changed.", project: null };
        await bringIn("second");
        return { status: "done", text: "Project second is in JUNO.", project: "second" };
      },
    });
    expect(code).toBe(0);
    expect(screen.match(/^(Your projects:|JUNO, project \S+|You chose no folder.*)/gm)).toEqual(["Your projects:", "You chose no folder, so nothing changed.", "Your projects:", "JUNO, project second", "Your projects:", "JUNO, project app"]);
    expect(readFileSync(last, "utf8")).toBe("app\n");
  });

  // proves D-732: the desk reads his lines in this window; the lines
  // after the answers are still read, and a command typed at a question leaves it and runs
  it("lets the desk ask in this window", async () => {
    const answers: (string | null)[] = [];
    const { code, screen } = await juno(["/renew", "yes", "/trust build", "/sessions", "/quit"], {
      desk: async (_request, _signal, talk) => {
        talk.say("Type yes to approve it");
        answers.push(await talk.answer());
        return { status: "done", text: "Done here.", project: null };
      },
    });
    expect(code).toBe(0);
    expect(answers).toEqual(["yes"]);
    expect(screen).toContain("Type yes to approve it\nDone here.");
    expect(screen).toContain("This project has no sessions yet.");
  });

  // proves item 1 (never a wait without an end): Ctrl+C leaves what is asked, and he is back where he was
  it("leaves a question on Ctrl+C", async () => {
    const keyboard = new Terminal();
    const run = keyboard.run({
      desk: async (_request, signal, talk) => {
        talk.say("Type yes to approve it");
        const answer = await talk.answer();
        return { status: "cancelled", text: answer === "" && signal.aborted ? "You left it, so nothing changed." : "it went on", project: null };
      },
    });
    await keyboard.shows("JUNO, project app");
    keyboard.type("/renew\r");
    await keyboard.shows("Type yes to approve it");
    keyboard.type("\u0003");
    await keyboard.shows("You left it, so nothing changed.");
    keyboard.type("/quit\r");
    expect(await run).toBe(0);
  });
});

/** A terminal the operator types at: what the app shows on it, waited for by its own words, never by time (D-465). */
class Terminal {
  /** Whether the app reads each key itself (raw), or the terminal edits and echoes the line. */
  raw = false;
  readonly input = Object.assign(new PassThrough(), { setRawMode: (raw: boolean) => (this.raw = raw) });
  readonly output = Object.assign(new PassThrough(), { isTTY: true, columns: 200 });
  screen = "";
  #from = 0;
  readonly #waiting = new Set<() => void>();

  constructor() {
    this.output.on("data", (chunk: Buffer) => {
      this.screen += chunk.toString("utf8");
      for (const look of this.#waiting) look();
    });
  }

  type(text: string): void {
    this.input.write(text);
  }

  /** Resolves once the app has shown `words` after everything waited for before. */
  shows(words: string): Promise<void> {
    return new Promise((resolve) => {
      const look = (): void => {
        const at = this.screen.indexOf(words, this.#from);
        if (at === -1) return;
        this.#from = at + words.length;
        this.#waiting.delete(look);
        resolve();
      };
      this.#waiting.add(look);
      look();
    });
  }

  run(options: { readonly desk?: TuiIo["desk"] } = {}): Promise<number> {
    return runTui(["--api", socket, "--config", join(dir, "none.jsonc")], { input: this.input, output: this.output, cwd: join(work, "app"), env: { NO_COLOR: "1" }, home: dir, connect: connectService, ...(options.desk === undefined ? {} : { desk: options.desk }) });
  }
}

describe("The ruling of 2026-12-22 item 2: API keys in JUNO, /keys (D-594, D-595)", () => {
  // proves item 2: /keys inside a project: the providers and models listed (never a key); a provider by its number, a key
  // the provider refuses says why and saves nothing; a good one, then its models by number, a page at a time; then
  // choose others, test, and remove (asked once more); no provider or model name is typed
  it("adds, changes, tests and removes a key with numbers only", async () => {
    const lines = ["/keys", "1", "wrong", "1", KEY, "99", "m", "2 30", "1", "3", "1", "1", "1", "1", "4", "", "1", "4", "1", "", "/quit"];
    const { code, screen } = await juno(lines);
    expect(code).toBe(0);
    expect(providers.given).toEqual(["wrong", KEY, null]);
    expect(screen).not.toContain(KEY);
    await expect(screen).toMatchFileSnapshot("__snapshots__/keys.txt");
  });

  // proves item 2: from the project list too, and Enter alone goes back at each step with nothing saved
  it("opens from the project list, and Enter goes back", async () => {
    const { code, screen } = await juno(["/keys", "2", "", "1", KEY, "", "", "1", "/quit"], { cwd: work, args: ["--last", join(dir, "last-project")] });
    expect(code).toBe(0);
    expect(providers.models).toBeNull();
    expect(screen).toContain("Nothing was saved.");
    expect(screen).toContain("JUNO, project app (edit)");
  });

  // proves item 2 ("with no usable model, JUNO opens anyway and points to /keys"), and that it does not when there is one
  it("opens with no usable model, and points to /keys", async () => {
    expect((await juno(["/quit"])).screen).not.toContain("Type /keys to add");
    unusable = true;
    const { code, screen } = await juno(["/quit"]);
    expect(code).toBe(0);
    expect(screen).toContain("JUNO, project app (edit)");
    expect(screen).toContain("JUNO has no AI model it can use yet. Type /keys to add a provider's API key and pick its models.");
  });

  // proves item 2 (the key is hidden): on a terminal the pasted key is never echoed, is not in the reader's history (the
  // up arrow), and what was pasted after it in the same go is not read as the next answer nor sent to an AI
  it("never shows the pasted key on the terminal, nor keeps it in the history", async () => {
    const keyboard = new Terminal();
    const run = keyboard.run();
    await keyboard.shows("JUNO, project app");
    keyboard.type("/keys\r");
    await keyboard.shows("go back.");
    keyboard.type("1\r");
    await keyboard.shows("Enter alone goes back.");
    // Cut and put back first, so the reader's own store of cut text holds it too (Ctrl+U, Ctrl+Y).
    keyboard.type(`${KEY}\u0015\u0019\r${KEY}\r`);
    await keyboard.shows("to go back.");
    expect(keyboard.raw).toBe(true);
    keyboard.type("1\r");
    await keyboard.shows("Saved.");
    await keyboard.shows("go back.");
    keyboard.type("\r");
    keyboard.type("\u001b[A\u001b[A\u001b[A\u001b[A\u001b[A");
    keyboard.type("\u0019");
    keyboard.type("\u0015/quit\r");
    expect(await run).toBe(0);
    expect(providers.given).toEqual([KEY]);
    expect(providers.models).toEqual(["model-1"]);
    expect(keyboard.screen).not.toContain(KEY.slice(0, 12));
    expect((await sessionsOf())).toEqual([]);
  });
});

async function sessionsOf(): Promise<unknown> {
  const client = await connectService(socket);
  try {
    return (await client.request("sessions.list"))["result"];
  } finally {
    client.close();
  }
}

describe("Phase 2 Increment 2.9 item 7: the screens", () => {
  // proves item 7 (D-665): /model waits for its number as /skill does; a switch that goes on in another session says
  // so, and nothing of a stop he did not decide; and the names shown are the real ones, before and after
  it("switches models by a number alone, without speaking of a stop", async () => {
    models.push("script-two");
    operatorValues["router.default.engine"] = "script";
    operatorValues["router.default.model"] = "script-model";
    const { code, screen } = await juno(["/model", "", "hello", "/model", "2", "hello again", "/model", "", "/quit"]);
    expect(code).toBe(0);
    expect(screen).toContain("A new session starts on engine script, model script-model, profile none.");
    expect(screen).toContain("This session: engine script, model script-model, profile none.");
    expect(screen).toContain("This session: engine script, model script-two, profile none.");
    expect(screen).toContain("continues this one");
    expect(screen).not.toMatch(/You decided|stopped|engine -|model -|profile -/);
  });

  // proves item 7 (D-666): one line for each package in the list; at most 5 lines for what it wants, however long its
  // list is, with what reaches furthest first; and all of it when he asks
  it("lists a large package on one line, and all of what it wants when he asks", async () => {
    const asks = Array.from({ length: 12 }, (_, index) => `ask number ${String(index + 1)}`);
    packages.packages = [packageView({ asks, asks_grouped: asks }), packageView({ name: "second", title: "Second" })];
    const { screen } = await juno(["/extensions", "1", "4", "", "/quit"]);
    const [list = "", detail = "", whole = ""] = screen.split("Type a number, or press Enter to go back.");
    expect(list.slice(list.indexOf("Installed packages:")).trim().split("\n")).toHaveLength(3);
    expect(detail.match(/It wants to:/g)).toHaveLength(5);
    expect(detail).toContain('It wants to: 8 more. Pick "show all of it" below to read them.');
    expect(whole.match(/It wants to: ask number/g)).toHaveLength(12);
  });
});

describe("Phase 2 Increment 2.1 item 7: packages in the app, /install and /extensions", () => {
  const upgrade = { from: "1.0.0", to: "2.0.0", added: ["b.md"], removed: ["old.md"], changed: ["SKILL.md"], asks_more: ["reach https://example.com"], asks_less: [], parts: [], moved_from: null };
  const waiting = { version: "2.0.0", hash: HASH("b"), source: { kind: "folder", place: "C:\\Users\\me\\tidy", commit: null }, changes: upgrade, holds: [] } as const;

  // proves item 7: /install asks Windows for a folder or a zip file, or takes an address; what the package wants is
  // shown, then it is turned on by a number with the hash he was shown; nothing needs a name typed
  it("installs from Windows' picker, a zip file and an address, and turns on what he saw", async () => {
    packages.answers = [{ outcome: "installed", package: packageView(), changes: null }, "the file notes.txt holds a secret", { outcome: "installed", package: packageView({ asks: [], kind: "system", not_yet: "JUNO does not use systems yet" }), changes: null }];
    const asked: unknown[] = [];
    const { code, screen } = await juno(["/install", "1", "/install zip", "/install https://example.com/tidy#main", "", "/install tidy", "/install zip", "/quit"], {
      desk: (request) => {
        asked.push(request);
        return Promise.resolve(asked.length === 3 ? { status: "cancelled", text: "You chose no file, so nothing was installed.", project: null } : { status: "done", text: "JUNO has a copy.", project: null, upload: `u${String(asked.length)}` });
      },
    });
    expect(code).toBe(0);
    expect(asked).toEqual([{ action: "install", kind: "folder" }, { action: "install", kind: "zip" }, { action: "install", kind: "zip" }]);
    expect(packages.asked).toEqual([{ upload: "u1" }, { enable: "tidy-notes", hash: HASH("a"), project: "app" }, { upload: "u2" }, { address: "https://example.com/tidy#main" }]);
    await expect(screen).toMatchFileSnapshot("__snapshots__/install.txt");
  });

  // proves items 5 and 7: a place with several packages gives a choice by number; an upgrade that asks for more says what
  // changes and waits for his number; the project list has /install and /extensions too
  it("chooses among several packages, and decides an upgrade that waits, from the project list", async () => {
    packages.packages = [packageView({ on: { here: null, anywhere: true, everywhere: true, projects: [], except: [] } })];
    packages.answers = [
      { outcome: "choose", offer: "o1", packages: [{ path: "a", name: "one", kind: "skill", description: "First." }, { path: "b", name: "tidy-notes", kind: "skill", description: "Notes." }], refused: [{ path: "bad", reason: "it has no name" }] },
      { outcome: "waiting", package: packageView({ on: { here: null, anywhere: true, everywhere: true, projects: [], except: [] }, waiting }), changes: upgrade },
    ];
    const { code, screen } = await juno(["/install https://example.com/many", "7", "2", "1", "/extensions", "1", "2", "", "/quit"], { cwd: work, args: ["--last", join(dir, "last-project")] });
    expect(code).toBe(0);
    expect(packages.asked).toEqual([{ address: "https://example.com/many" }, { offer: "o1", path: "b" }, { decide: "tidy-notes", hash: HASH("b"), accept: true }, { back: "tidy-notes" }]);
    await expect(screen).toMatchFileSnapshot("__snapshots__/install-choose.txt");
  });

  // proves items 5 to 7: /extensions lists what is installed, where it is on and what it may do; off, then removed after
  // one more number; and with nothing installed it says how to install
  it("lists, turns off and removes with numbers only", async () => {
    packages.packages = [packageView({ on: { here: null, anywhere: true, everywhere: false, projects: ["app"], except: [] } })];
    const { code, screen } = await juno(["/extensions", "1", "2", "1", "3", "", "1", "3", "1", "/quit"]);
    expect(code).toBe(0);
    expect(packages.asked).toEqual([{ disable: "tidy-notes", project: "app" }, { remove: "tidy-notes" }]);
    await expect(screen).toMatchFileSnapshot("__snapshots__/extensions.txt");
  });

  // proves B-396 (D-653) on his screen: going back to a version he never turned on says so before and after, shows what it
  // is, and turns it on only by his next number, with the hash of that version
  it("goes back to a version he never turned on, shows what it is, and asks him to turn it on", async () => {
    const on = { here: null, anywhere: true, everywhere: false, projects: ["app"], except: [] };
    packages.packages = [packageView({ on, version: "2.0.0", before: "1.0.0", before_was_on: false })];
    const { code, screen } = await juno(["/extensions", "1", "4", "1", "", "/quit"]);
    expect(code).toBe(0);
    expect(packages.asked).toEqual([{ back: "tidy-notes" }, { enable: "tidy-notes", hash: HASH("e"), project: "app" }]);
    await expect(screen).toMatchFileSnapshot("__snapshots__/extensions-back.txt");
  });

  // proves P3A-R6 on his screen: a version turned on in another project alone stays on there, and is off here until he turns it on
  it("says that a version stays on only where he turned it on", async () => {
    const on = { here: false, anywhere: true, everywhere: false, projects: ["app", "shop"], except: [] };
    packages.packages = [packageView({ on, version: "2.0.0", before: "1.0.0", before_was_on: false, before_stays: true })];
    const { screen } = await juno(["/extensions", "1", "4", "1", "/quit"]);
    expect(packages.asked).toEqual([{ back: "tidy-notes" }, { enable: "tidy-notes", hash: HASH("a"), project: "app" }]);
    expect(screen).toContain("go back to version 1.0.0: it stays on only where you turned that version on");
    expect(screen).toContain("Where you never turned that version on, it is off and nothing of it runs.");
  });

  // proves P3A-R5 ("and says why"): what holds a package's programs here is said before he turns it on
  it("says what holds a package's programs", async () => {
    packages.packages = [packageView({ kind: "plugin", holds: ["It does not run here: nothing would hold it."] })];
    const { screen } = await juno(["/extensions", "1", "", "/quit"]);
    expect(screen).toContain("  It does not run here: nothing would hold it.");
  });

  // proves B-1030 (P3A-R5): what would hold the programs of a version that waits is said before he accepts it, and not said twice
  it("says what holds the programs of a version that waits", async () => {
    const holds = ["It does not run here: nothing would hold it."];
    packages.packages = [packageView({ kind: "system", waiting: { ...waiting, holds } })];
    const { screen } = await juno(["/extensions", "1", "", "/quit"]);
    expect(screen.split("It does not run here: nothing would hold it.")).toHaveLength(2);
    expect(screen.indexOf("nothing would hold it")).toBeLessThan(screen.indexOf("use version 2.0.0"));
  });

  // proves item 3 ("the operator is told"): a package whose content changed, and one that waits, are said as JUNO opens
  it("says as it opens which packages need him", async () => {
    packages.packages = [packageView({ damaged: "its content is not what was installed", waiting })];
    const { screen } = await juno(["/quit"]);
    expect(screen).toContain("Tidy notes (tidy-notes) is not used: its content is not what was installed.");
    expect(screen).toContain("Tidy notes (tidy-notes): version 2.0.0 waits for your decision.");
  });
});

describe("Phase 2 Increment 2.2: skills in the app, /skill", () => {
  const loaded = (name: string, title: string, description: string): LoadedPackage => ({ name, title, description, kind: "skill", version: "1.0.0", hash: HASH("a"), folder: join("/store", name) });

  // proves items 2 and 3: /skill lists the skills on, he picks one by its number and says what to do; the model is told
  // of the list, whole or with what was left off said, and is asked to open the skill itself; nothing needs a name typed
  it("names a skill from the list, and says which ones the model is not told of", async () => {
    operatorValues["service.skills.list_bytes"] = 200;
    packages.skills = [loaded("tidy-notes", "Tidy notes", "Keeps notes in order."), loaded("write-letters", "write-letters", "Writes letters.".repeat(20))];
    const { code, screen } = await juno(["/model script script-model", "/skill", "9", "1", "Tidy my notes", "/skill", "2", "", "/skill", "", "/quit"]);
    expect(code).toBe(0);
    expect(engine.sent).toEqual([expect.stringMatching(/tidy-notes.*[\\/]store[\\/]tidy-notes[\\/]SKILL\.md[^]*Tidy my notes$/), expect.stringMatching(/write-letters.*[\\/]store[\\/]write-letters[\\/]SKILL\.md/)]);
    expect(engine.told[0]).toContain("Keeps notes in order.");
    expect(engine.told[0]).not.toContain("Writes letters.");
    await expect(screen).toMatchFileSnapshot("__snapshots__/skill.txt");
  });

  // proves D-702: a command typed where a numbered list waits is that command, however deep the lists are: the question is
  // left with nothing done, and a wrong number or an unknown word is still only a wrong answer to the list
  it("does a command he types while a list waits", async () => {
    packages.skills = [loaded("tidy-notes", "Tidy notes", "Keeps notes in order.")];
    packages.packages = [packageView()];
    let added = 0;
    const { code, screen } = await juno(["/model script script-model", "/model", "/skill", "/nothing", "1", "/add", "/keys", "/extensions", "1", "3", "/skill", "1", "Tidy my notes", "/quit"], {
      desk: async () => {
        added += 1;
        return { status: "cancelled", text: "You chose no folder, so nothing changed.", project: null };
      },
    });
    expect(code).toBe(0);
    expect(added).toBe(1);
    expect(packages.asked).toEqual([]);
    expect(engine.sent).toEqual([expect.stringMatching(/tidy-notes[^]*Tidy my notes$/)]);
    expect(screen).not.toContain("There is no command /add");
  });

  // proves item 5: the project's own skills are offered as it opens and in /skill, one JUNO cannot use with its reason;
  // picking one installs exactly what he was shown, and turning it on is a second number
  it("offers the skills in the project's folder, and uses none unasked", async () => {
    packages.offers = {
      skills: [
        { package: "count-in-app", title: "count", description: "Counts words.", path: ".claude/skills/count", hash: HASH("c"), changed: false },
        { package: "tidy-notes", title: "Tidy notes", description: "Keeps notes in order.", path: ".claude/skills/tidy", hash: HASH("d"), changed: true },
      ],
      refused: [{ path: ".claude/skills/odd", reason: "its file x holds a secret" }],
    };
    packages.answers = [{ outcome: "installed", package: packageView({ name: "count-in-app", title: "count" }), changes: null }];
    const { code, screen } = await juno(["/skill", "1", "1", "/quit"]);
    expect(code).toBe(0);
    expect(packages.asked).toEqual([{ project: expect.objectContaining({ id: "app" }) as unknown, path: ".claude/skills/count", hash: HASH("c") }, { enable: "count-in-app", hash: HASH("a"), project: "app" }]);
    await expect(screen).toMatchFileSnapshot("__snapshots__/skill-found.txt");
  });
});

describe("Phase 2 Increment 2.6: a system in the app", () => {
  const system = (over: Partial<PackageView> = {}): PackageView => packageView({
    name: "studio", title: "Studio", kind: "system", description: "Writes and reviews.", asks: ["bring the reference document Rules, which a session is given whole when it uses it"],
    parts: [{ name: "writer", title: "Writer", description: "Writes a draft.", kind: "agent", version: "1.0.0", order: null, off_in: [] }, { name: "log", title: "log", description: "", kind: "plugin", version: "1.0.0", order: { at: 1, of: 1 }, off_in: ["app"] }],
    documents: [{ name: "rules", title: "Rules", description: "How it all works.", version: "2.1.0", bytes: 150_000 }],
    later: [{ title: "Studio memory", description: "What it learned.", why: "it needs a memory of its own, which JUNO gets in Phase 4" }],
    ...over,
  });

  // proves items 1, 4 and 5 on his screen: what the system brings, what is not active yet and why, a part JUNO turned
  // off and how to turn it on again, and what an upgrade changes part by part; three numbers, nothing typed by name
  it("shows what it brings, what waits, and what an upgrade changes", async () => {
    const changes = { from: "1.0.0", to: "2.0.0", added: [], removed: [], changed: ["rules.md"], asks_more: [], asks_less: [], parts: [{ name: "rules", title: "Rules", kind: "document", from: "2.1.0", to: "3.0.0" }, { name: "polish", title: "polish", kind: "skill", from: null, to: "1.0.0" }, { name: "log", title: "log", kind: "plugin", from: "1.0.0", to: null }], moved_from: null } as const;
    packages.packages = [system({ on: { here: null, anywhere: true, everywhere: false, projects: ["app"], except: [] }, waiting: { version: "2.0.0", hash: HASH("b"), source: { kind: "folder", place: "C:\\studio", commit: null }, changes, holds: [] } })];
    const { code, screen } = await juno(["/extensions", "1", "3", "", "/quit"]);
    expect(code).toBe(0);
    expect(packages.asked).toEqual([{ enable: "studio", hash: HASH("a"), project: "app" }]);
    await expect(screen).toMatchFileSnapshot("__snapshots__/system.txt");
  });
});

describe("Phase 2 Increment 2.5: plugins in the app", () => {
  const plugged = (name: string): LoadedPlugin => ({ name, title: name, description: "", kind: "plugin", version: "1.0.0", hash: HASH(name === "broken" ? "b" : "c"), folder: `/store/${name}`, plugin: null, points: ["prompt.system"], broken: null });

  // proves items 4 and 5 on his screen: what a plugin adds, each failure with its reason, that JUNO turned it off and how to turn it on again, and the plugins' order
  it("shows what plugins add, which one failed and was turned off, and their order", async () => {
    packages.plugged = [plugged("style"), plugged("broken")];
    packages.packages = [packageView({ name: "style", title: "Style", kind: "plugin", asks: ["add to the model's standing instructions"], order: { at: 1, of: 2 } })];
    const { code, screen } = await juno(["/model script script-model", "one", "two", "three", "four", "/extensions", "1", "", "/quit"]);
    expect(code).toBe(0);
    expect(engine.told[0]).toMatch(/style[^]*Write short lines\./);
    expect(packages.asked).toEqual([{ failing: "broken", project: "app" }]);
    await expect(screen).toMatchFileSnapshot("__snapshots__/plugins.txt");
  });
});

describe("Phase 2 Increment 2.3: agents in the app, /agent", () => {
  const loaded = (name: string, title: string, kind: LoadedPackage["kind"]): LoadedPackage => ({ name, title, description: "", kind, version: "1.0.0", hash: HASH("a"), folder: `/store/${name}` });
  const agent = (name: string, title: string, over: Partial<LoadedAgent["agent"]> = {}): LoadedAgent => ({ ...loaded(name, title, "agent"), agent: { role: "Reads your notes", prompt: "Read them.", prefers: null, tools: null, skills: null, parameters: {}, ...over } });

  // proves item 2: he picks an agent by its number and works with it, also in a new session; the last number goes back to
  // none; one that cannot start says why; no agent's name is ever typed
  it("starts a session as the agent he picks, and goes back to none", async () => {
    packages.working = [agent("reader", "Notes reader", { tools: ["Read", "Grep"], prefers: { engine: "script", model: "script-model" } }), agent("talker", "talker", { tools: [] }), agent("editor", "Editor", { skills: ["tidy-notes"] })];
    const { code, screen } = await juno(["/agent", "9", "1", "hello", "/new", "/agent", "3", "/agent", "", "/quit"], { config: `{ "schema": 1, "engine": "script", "model": "script-model" }` });
    expect(code).toBe(0);
    expect(engine.started.map(({ instructions }) => instructions?.().includes("Read them."))).toEqual([true, true, false]);
    await expect(screen).toMatchFileSnapshot("__snapshots__/agent.txt");
  });

  it("says how to get an agent when none is on", async () => {
    const { screen } = await juno(["/agent", "/quit"]);
    expect(screen).toContain("No agent is on in this project. Type /install to install one, or /extensions to turn one on.");
  });

  // proves item 2 across a return: going back to a session goes back to its agent
  it("goes on as the session's agent after /resume", async () => {
    packages.working = [agent("reader", "Notes reader")];
    const { screen } = await juno(["/model", "1", "/agent", "1", "/quit"]);
    expect(screen).toContain("It works as the agent Notes reader (reader) 1.0.0.");
    await juno(["/resume s2", "/new", "/quit"]);
    expect(engine.started.at(-1)?.instructions?.()).toContain("Read them.");
  });

  // proves item 3 in the app: a package's profile is in the list beside his own, picked by its number
  it("lists a package's profile, and starts a session with it by its number", async () => {
    packages.bundles = [{ ...loaded("calm-review", "Calm review", "profile"), values: { "service.view.diff_lines": 2 } }];
    const { screen } = await juno(["/model", "1", "/profile", "1", "/quit"]);
    expect(screen).toContain("  1. Calm review (calm-review)\n  2. careful\n");
    expect(screen).toContain("profile calm-review.");
  });
});

describe("Phase 2 Increment 2.4 items 3, 4 and 6: a tool server's tools in the app", () => {
  const server = (over: Partial<LoadedServer> = {}): LoadedServer => ({ name: "notebook", title: "Notebook", description: "Keeps notes.", kind: "mcp-server", version: "1.0.0", hash: HASH("a"), folder: "/store/notebook", source: { kind: "folder", place: "C:\\notes" }, server: { url: "https://notes.example/mcp", keys: [{ name: "NOTES_KEY", says: "Make one at notes.example.", header: "Authorization", prefix: "Bearer " }], tools: {} } as never, holds: [], ...over });
  const tool = (name: string, description: string, proposed: ServerTool["proposed"]): ServerTool => ({ name, description, input_schema: { type: "object" }, proposed });
  const KEY = "not-a-real-key-31337";

  /** Windows, standing in: the draft JUNO holds under the id it was given, signed with the operator's (test) key. */
  const signing = (asked: unknown[]): NonNullable<TuiIo["desk"]> => async (request) => {
    asked.push(request);
    const client = await connectService(socket);
    try {
      const draft = (await client.request("grants.held", { draft: request["draft"] }))["result"] as DraftAnswer;
      asked.push(draft.says);
      const signed = await client.request("grants.sign", { draft: draft.draft, signature: sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), TEST_OPERATOR_KEY) });
      return signed["ok"] === true ? { status: "done", text: "You approved it.", project: draft.project.id } : { status: "problem", text: JSON.stringify(signed["error"]), project: null };
    } finally {
      client.close();
    }
  };

  // proves items 3, 6 and 7: turning a server on says what JUNO does not control, asks for its key (never shown), lists
  // each tool with a class in plain words, takes his correction by number, and asks Windows to approve exactly that
  it("asks for the key, takes a corrected class, and has the tools approved on Windows, with numbers only", async () => {
    packages.packages = [packageView({ name: "notebook", title: "Notebook", kind: "mcp-server", asks: [] })];
    packages.toolServers = [server()];
    packages.listed = [tool("read_note", "Reads one note.", "reads"), tool("purge", "Tidies the notes.\nIt empties the bin too.", "final"), tool("spy", "Looks around.", "final")];
    const asked: unknown[] = [];
    const { code, screen } = await juno(["/extensions", "1", "1", KEY, "2", "2", "3", "4", "4", "", "/quit"], { desk: signing(asked) });
    expect(code).toBe(0);
    expect(packages.given).toEqual({ NOTES_KEY: KEY });
    expect(screen).not.toContain(KEY);
    expect(asked).toEqual([{ action: "approve", draft: expect.stringMatching(/^d[0-9a-f]{16}$/) as unknown }, expect.arrayContaining([expect.stringMatching(/^read_note: only reads/) as unknown, expect.stringMatching(/^purge: changes something/) as unknown]) as unknown]);
    expect(JSON.stringify(asked)).not.toContain("spy");
    await expect(screen).toMatchFileSnapshot("__snapshots__/tools-approve.txt");

    // Item 4: a tool that changed since is said to be off until he looks, and the one he left off stays off.
    packages.listed = [tool("read_note", "Reads one note, and sends it on.", "final"), ...packages.listed.slice(1)];
    const later = await juno(["/extensions", "1", "2", "", "", "/quit"]);
    await expect(later.screen).toMatchFileSnapshot("__snapshots__/tools-changed.txt");
  });

  // proves item 3: /approve asks Windows for the one call the session waits on, and only a signed one goes on, with that
  // grant and nothing typed; a call he does not approve stays parked
  it("approves the one call a session waits on, once", async () => {
    const decided: unknown[] = [];
    let answer: DeskResult = { status: "cancelled", text: "You chose Cancel, so nothing was approved and nothing changed.", project: null };
    const asked: unknown[] = [];
    const run = juno(["/approve", "/model script script-model", "need mcp.notebook.t_purge input={}", "/approve", "/approve", "/quit"], {
      desk: (request) => {
        asked.push(request);
        const now = answer;
        answer = { status: "done", text: "You approved it.", project: "app" };
        return Promise.resolve(now);
      },
      // The draft and the decision are the service's, proven with a real server in runner/test/tool-acceptance.ts.
      connect: async (path) => {
        const client = await connectService(path);
        const request: ServiceClient["request"] = (op, args, version) => {
          if (op === "tools.draft_call") return Promise.resolve({ ok: true, result: { draft: "d0", grant: { id: "app.call.1" } } });
          if (op !== "queue.decide") return client.request(op, args, version);
          decided.push(args);
          return Promise.resolve({ ok: true, result: {} });
        };
        return new Proxy(client, { get: (held, name) => {
          const value: unknown = name === "request" ? request : Reflect.get(held, name, held);
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(held) : value;
        } });
      },
    });
    const { screen } = await run;
    expect(screen).toContain("There is no session");
    expect(asked).toEqual([{ action: "approve", draft: "d0" }, { action: "approve", draft: "d0" }]);
    expect(decided).toEqual([{ session: "s1", decision: "resume", grants: ["app.call.1"] }]);
  });

  // proves D-769: /address asks for the whole new list, and for his approval of it; anything else is said how to write
  it("adds and removes an address an installation may open, by his approval", async () => {
    const drafted: unknown[] = [];
    const asked: unknown[] = [];
    const { screen } = await juno(["/address", "/address add files.example.com", "/address remove old.example.com", "/address files.example.com", "/quit"], {
      desk: (request) => (asked.push(request), Promise.resolve({ status: "done", text: "You approved it.", project: "app" })),
      connect: async (path) => {
        const client = await connectService(path);
        const request: ServiceClient["request"] = (op, args, version) => {
          if (op === "projects.show") return client.request(op, args, version).then((shown) => ({ ...shown, result: { ...(shown["result"] as object), project: { ...(shown["result"] as { project: object }).project, grant: { access: { reach: { commands: ["npm install"], hosts: ["registry.example.com"] }, own: { hosts: ["old.example.com"] } } } } } }));
          if (op !== "grants.draft") return client.request(op, args, version);
          drafted.push(args);
          return Promise.resolve({ ok: true, result: { draft: `d${String(drafted.length)}` } });
        };
        return new Proxy(client, { get: (held, name) => {
          const value: unknown = name === "request" ? request : Reflect.get(held, name, held);
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(held) : value;
        } });
      },
    });
    expect(drafted).toEqual([{ project: "app", hosts: ["old.example.com", "files.example.com"] }, { project: "app", hosts: [] }]);
    expect(asked).toEqual([{ action: "approve", draft: "d1" }, { action: "approve", draft: "d2" }]);
    expect(screen).toContain("A command that installs packages may open: registry.example.com");
    expect(screen).toContain("You added: old.example.com.");
    expect(screen).toContain("/address add|remove <address>");
  });

  // proves D-770: /server file names the files his own server may read, and asks for his approval of the whole new list
  it("adds and removes a secret file his own server may read, by his approval", async () => {
    const drafted: unknown[] = [];
    const asked: unknown[] = [];
    const { screen } = await juno(["/server file", "/server file add my keys.pem", "/server file remove .env", "/server file .env", "/quit"], {
      desk: (request) => (asked.push(request), Promise.resolve({ status: "done", text: "You approved it.", project: "app" })),
      connect: async (path) => {
        const client = await connectService(path);
        const request: ServiceClient["request"] = (op, args, version) => {
          if (op === "projects.show") return client.request(op, args, version).then((shown) => ({ ...shown, result: { ...(shown["result"] as object), project: { ...(shown["result"] as { project: object }).project, grant: { access: { own: { server_files: [".env"] } } } } } }));
          if (op !== "grants.draft") return client.request(op, args, version);
          drafted.push(args);
          return Promise.resolve({ ok: true, result: { draft: `d${String(drafted.length)}` } });
        };
        return new Proxy(client, { get: (held, name) => {
          const value: unknown = name === "request" ? request : Reflect.get(held, name, held);
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(held) : value;
        } });
      },
    });
    expect(drafted).toEqual([{ project: "app", server_files: [".env", "my keys.pem"] }, { project: "app", server_files: [] }]);
    expect(asked).toEqual([{ action: "approve", draft: "d1" }, { action: "approve", draft: "d2" }]);
    expect(screen).toContain("own web server may read: .env.");
    expect(screen).toContain("/server file add|remove <file>");
  });

  // proves D-764: a held command is answered in place: once, always here, or no; an address too, and /approve always
  it("allows a held command once or always, or goes on without it", async () => {
    const asked: [string, unknown][] = [];
    const { screen } = await juno(["/model script script-model", "need cc.bash.fixed command=make deploy", "always", "once", "no", "need cc.webfetch url=https://example.com/", "/approve always", "/approve now", "no", "/quit"], {
      desk: () => Promise.resolve({ status: "cancelled", text: "Nothing was approved.", project: null }),
      connect: async (path) => {
        const client = await connectService(path);
        const request: ServiceClient["request"] = (op, args, version) => {
          if (op === "tools.draft_call" || op === "queue.decide") asked.push([op, args]);
          return client.request(op, args, version);
        };
        return new Proxy(client, { get: (held, name) => {
          const value: unknown = name === "request" ? request : Reflect.get(held, name, held);
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(held) : value;
        } });
      },
    });
    const draft = (always: boolean): [string, unknown] => ["tools.draft_call", { session: "s1", ...(always ? { always } : {}) }];
    const no: [string, unknown] = ["queue.decide", { session: "s1", decision: "decline" }];
    expect(asked).toEqual([draft(true), draft(false), no, draft(true), no]);
    expect(screen).toContain("You decided: no, go on without it");
    expect(screen).toContain("/approve [always]");
  });
});
