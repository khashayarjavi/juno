import { programOf } from "../../../test/support/programs.js";
import { WorkFolders } from "../../contracts/src/index.js";
import { generateKeyPairSync } from "node:crypto";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EffectiveParameters, type LayerInput, ParameterRegistry, ParameterStore } from "../../config/src/index.js";
import { GrantStore, type SessionLayer, sshsigSign } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, TEST_OPERATOR_KEY, openTestLayer } from "../../enforcement/test/index.js";
import { SessionRequest, fixedCommandRefusal } from "../../mediated/src/index.js";
import {
  accessOf,
  type DraftAnswer,
  INDEX_RECORD,
  PROJECT_DRAFT_MINUTES,
  PROJECT_GRANT_DAYS,
  PROJECT_GRANT_WARN_DAYS,
  type Protection,
  SERVICE_PARAMETERS,
  SHIPPED_TRUST_LEVELS,
  ServiceApiServer,
  type ServiceClient,
  SessionManager,
  type ProjectView,
  type TrustLevel,
  TrustLevelError,
  connectService,
  grantPlainWords,
  layerJournal,
  onThisSystem,
  readTrustLevels,
  runRequest,
  sessionAccess,
} from "../src/index.js";
import { ScriptEngine, scriptModels, scriptRegistry } from "./script-engine.js";
import { ENFORCEMENT_PARAMETERS, checkpointIgnore } from "../../enforcement/src/index.js";

/**
 * Phase 1 Increment 1.3 (D-519 to D-523): projects and grants without hand-writing, over the real Service API socket,
 * on a real (test) journal and grant store. The operator's signature is made in memory with the test operator key, over
 * exactly the bytes the service hands out, as JUNO's own window has them signed (D-568, D-732). Each test names its item.
 */

const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]);
const T0 = new Date("2026-12-14T09:00:00.000Z");
const DAY = 86_400_000;
const shipped = (): TrustLevel[] => readTrustLevels([{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }]);

let dir: string;
let work: string;
let socket: string;
let layer: SessionLayer;
let grants: GrantStore;
let server: ServiceApiServer | null;
let client: ServiceClient | null;
let now: Date;
let base: LayerInput[];
let levels: TrustLevel[];
let protection: Protection;
const MEDIUM: Protection = { level: "medium", how: "an account of its own holds every AI program", why: null };
const BASIC: Protection = { level: "basic", how: "only JUNO's own judgement of every call holds an AI's program", why: "the sandbox did not start" };

let free: number;
const brought: [string, string][] = [];
const served: (readonly string[])[] = [];

async function start(): Promise<void> {
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the Service API socket", path: socket, kind: "socket" }] });
  grants = new GrantStore(TEST_ANCHOR);
  const store = new ParameterStore(REGISTRY, base);
  const manager = SessionManager.open({
    journal: layerJournal(layer),
    engines: await scriptRegistry(new ScriptEngine()),
    settings: (name, run) => ({ cwd: run.project.path, engine: name, access: sessionAccess(run.project) }),
    registry: REGISTRY,
    base: () => base,
    trust: { levels: () => levels, grants, workspace: work, checkCommand: fixedCommandRefusal, bring: (run, grant) => void brought.push([run, grant]) },
    clock: () => now,
    models: scriptModels(),
    protection,
    room: () => ({ free, path: join(dir, "journal") }),
  });
  server = new ServiceApiServer(layer, {
    manager,
    parameters: () => store.current,
    // Nothing runs here: what each start and each new approval gives a project's server is written down.
    servers: {
      start: ({ id, files }, script) => (served.push(files), Promise.resolve({ project: id, script, alive: true, address: null, says: [], files })),
      only: (_id, files) => (served.push(files), Promise.resolve()),
      show: () => null,
      stop: () => Promise.resolve(),
      close: () => undefined,
    },
  });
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

async function ok<T = Record<string, unknown>>(op: string, args: Record<string, unknown> = {}): Promise<T> {
  const answer = await ask(op, args);
  if (answer["ok"] !== true) throw new Error(`${op} failed: ${JSON.stringify(answer["error"])}`);
  return answer["result"] as T;
}

async function refusal(op: string, args: Record<string, unknown> = {}): Promise<{ code: string; message: string }> {
  const answer = await ask(op, args);
  expect(answer["ok"], `${op} should be refused`).toBe(false);
  return answer["error"] as { code: string; message: string };
}

/** The operator's signature over exactly the bytes the service handed out (what JUNO's own window has signed). */
function sign(draft: DraftAnswer, key = TEST_OPERATOR_KEY): string {
  return sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), key);
}

async function addProject(trust: string, name = "app"): Promise<Record<string, unknown>> {
  const draft = await ok<DraftAnswer>("grants.draft", { name, path: join(work, name), trust });
  return ok("grants.sign", { draft: draft.draft, signature: sign(draft) });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-grants-"));
  work = join(dir, "work");
  mkdirSync(join(work, "app"), { recursive: true });
  mkdirSync(join(work, "other"), { recursive: true });
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  socket = join(dir, "sock", "api.sock");
  now = T0;
  base = [];
  levels = shipped().map((level) => onThisSystem(level, programOf));
  protection = MEDIUM;
  free = 100e9;
  server = null;
  client = null;
  await start();
});

afterEach(async () => {
  await stopService();
  rmSync(dir, { recursive: true, force: true });
});

describe("a project noted before (D-683)", () => {
  it("does not stop the service when JUNO no longer takes its folder: the other projects still open", async () => {
    // What an earlier JUNO wrote for a folder whose name holds a backslash, and for one written with two slashes.
    const old = [["b".repeat(8), "/work/a\\b"], ["c".repeat(8), "//work/c"]] as const;
    for (const [id, path] of old) layerJournal(layer).record(INDEX_RECORD, { type: "service_project", id, name: id, path });
    const added = await ok<{ id: string }>("projects.add", { name: "app", path: join(work, "app") });
    await stopService();
    await start();
    const projects = await ok<{ id: string }[]>("projects.list");
    expect(projects.map(({ id }) => id).sort()).toEqual([...old.map(([id]) => id), added.id].sort());
  });
});

describe("Increment 1.3 item 1: trust levels are named profiles in configuration (D-519)", () => {
  // proves item 1: the shipped levels read, edit and build, each extending the one before, are data in a file
  it("reads the shipped levels, each extending the one before", () => {
    const [read, edit, build] = shipped();
    expect([read?.name, edit?.name, build?.name]).toEqual(["read", "edit", "build"]);
    // Increment 1.4 (D-531): read also searches file contents, keeps a to-do list and searches the web; edit also patches.
    expect(read?.capabilities).toEqual(["cc.read", "cc.glob", "cc.grep", "cc.todo", "cc.bash.read", "cc.webfetch", "cc.websearch"]);
    expect(read?.reversible).toBe(false);
    expect(edit?.capabilities).toEqual(expect.arrayContaining(["cc.read", "cc.write", "cc.edit", "cc.patch"]));
    expect(edit?.reversible).toBe(true);
    expect(build?.capabilities).toEqual(expect.arrayContaining(["cc.write", "cc.bash.fixed"]));
    expect(build?.commands).toEqual(expect.arrayContaining(["npm test", "git status"]));
    expect(build?.commands.some((command) => command.startsWith("git push"))).toBe(false);
    expect(build?.says).toHaveLength(3);
  });

  // proves item 1: a new level is added, and an existing one changed, by editing configuration, not code
  it("lets the operator's file replace a level and add one", () => {
    const operator = `{ "schema": 1, "levels": {
      // his own allowlist for build
      "build": { "extends": "edit", "says": "Run pytest.", "capabilities": ["cc.bash.fixed"], "programs": { "pytest": "/usr/bin/pytest" }, "commands": ["pytest -q"] },
      "audit": { "extends": "read", "says": "Read only, for audits." } } }`;
    const merged = readTrustLevels([{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }, { source: "operator.jsonc", text: operator }]);
    expect(merged.map((level) => level.name)).toEqual(["read", "edit", "build", "audit"]);
    expect(merged.find((level) => level.name === "build")?.commands).toEqual(["pytest -q"]);
    expect(merged.find((level) => level.name === "audit")?.capabilities).toEqual(["cc.read", "cc.glob", "cc.grep", "cc.todo", "cc.bash.read", "cc.webfetch", "cc.websearch"]);
  });

  // proves D-708: a level names programs where they are on this machine, and allows nothing of one that is not there; a
  // read-only command's name stays only where its program is the very one the kernel judges
  it("gives a level as this system can give it", () => {
    const build = shipped().find(({ name }) => name === "build");
    if (build === undefined) throw new Error("no level build");
    const places: Readonly<Record<string, string>> = { npm: "C:\\Program Files\\nodejs\\npm.cmd", npx: "C:\\Program Files\\nodejs\\npx.cmd", ls: "/bin/ls", cat: "/usr/bin/cat" };
    const here = onThisSystem(build, (name) => places[name] ?? null);
    expect([here.programs, Object.keys(here.names)]).toEqual([{ npm: places["npm"], npx: places["npx"] }, ["cat"]]);
    expect(here.commands.length).toBeGreaterThan(0);
    expect(here.commands.filter((command) => command.startsWith("git"))).toEqual([]);
    expect(here.says.at(-1)).toBe("Not on this computer, so no command of it is allowed: git.");
    expect(onThisSystem(build, (_name, written) => written)).toEqual(build);
  });

  // proves item 1 (fail closed): a file that does not read is refused with its source and field
  it("refuses a trust-level file it cannot read, naming the field", () => {
    expect(() => readTrustLevels([{ source: "bad.jsonc", text: `{ "schema": 1, "levels": { "x": { "says": "x", "extends": "nope" } } }` }])).toThrow(TrustLevelError);
    expect(() => readTrustLevels([{ source: "bad.jsonc", text: `{ "schema": 1, "levels": { "x": { "says": "x", "capabilities": ["*"] , "data": { "max_sensitivity": "internal", "min_integrity": "untrusted" } } } }` }])).toThrow(/bad\.jsonc: levels\.x\.capabilities\.0/);
    expect(() => readTrustLevels([{ source: "bad.jsonc", text: `{ "schema": 2, "levels": {} }` }])).toThrow(/schema/);
  });
});

describe("Increment 1.3 items 1 and 2: `project add` drafts a grant from a level; the operator signs it once (D-519, D-520)", () => {
  // proves items 1 and 2: the draft is the level over the project's folder only, shown in plain words; nothing is
  // journalled or granted until the operator's signature verifies
  it("drafts a build grant scoped to the project, with its allowlist enumerated, and shows it in plain words", async () => {
    const draft = await ok<DraftAnswer>("grants.draft", { name: "app", path: join(work, "app"), trust: "build" });
    expect(draft.grant).toMatchObject({ principal: "operator", issued_by: "operator", issuance: "interactive", resource_scope: [{ kind: "path", prefix: "/work/app" }], max_invocations: null, revoked_at: null });
    expect(draft.grant.capability_selector.capabilities).toEqual(expect.arrayContaining(["cc.read", "cc.write", "cc.bash.fixed"]));
    expect(draft.grant.enumerated_targets).toEqual(expect.arrayContaining([{ field: "command", value: "npm test" }, { field: "cwd", value: "/work/app" }]));
    expect(draft.says.join(" ")).toContain(join(work, "app"));
    expect(draft.says.join(" ")).toContain("npm test");
    expect(draft.says.join(" ")).toMatch(/checkpointed/);
    expect(await ok("projects.list")).toEqual([]);
    expect(grants.ids()).toEqual([]);
  });

  // proves item 2: the signed grant is journalled with its project, joins the grant store, and verifies there
  it("adds the project and its grant once the operator's signature verifies", async () => {
    const signed = await addProject("edit");
    expect(signed).toMatchObject({ project: { id: "app", trust: "edit" }, status: { state: "valid", trust: "edit", days_left: 30 } });
    const [project] = await ok<{ id: string; trust: string; grant: { grant: { id: string } } }[]>("projects.list");
    expect(project?.trust).toBe("edit");
    const id = project?.grant.grant.id ?? "";
    expect(grants.signed(id)).toBeDefined();
    expect(sessionAccess(((await ok<{ project: never }>("projects.show", { project: "app" })).project))).toMatchObject({ grants: [id], reversible_workspaces: ["/work/app"], fixed_programs: [] });
    // Increment 1.5 item 3 (`/grant`, D-535): the project's grant in the plain words the operator read before he signed.
    const shown = await ok<{ grant_says: string[] }>("projects.show", { project: "app" });
    expect(shown.grant_says).toEqual(grantPlainWords(project?.grant.grant as never, levels.find((level) => level.name === "edit") as never, join(work, "app"), checkpointIgnore(EffectiveParameters.defaults(REGISTRY))));
    expect(shown.grant_says.join(" ")).toContain(".git/ node_modules/");
    expect(shown.grant_says.join(" ")).toContain(join(work, "app"));
  });

  // proves item 2: a signature by any key but the operator's is refused, and nothing changes
  it("refuses a signature the operator's key did not make", async () => {
    const draft = await ok<DraftAnswer>("grants.draft", { name: "app", path: join(work, "app"), trust: "read" });
    const other = generateKeyPairSync("ed25519").privateKey;
    expect((await refusal("grants.sign", { draft: draft.draft, signature: sign(draft, other) })).message).toMatch(/does not verify/);
    expect(await ok("projects.list")).toEqual([]);
    expect(grants.ids()).toEqual([]);
  });

  // proves D-568: a signature made for another draft, or for one that expired, is refused, and nothing changes
  it("refuses a signature made for another draft, or handed back too late", async () => {
    const [first, second] = [await ok<DraftAnswer>("grants.draft", { name: "app", path: join(work, "app"), trust: "read" }), await ok<DraftAnswer>("grants.draft", { name: "other", path: join(work, "other"), trust: "read" })];
    expect((await refusal("grants.sign", { draft: second.draft, signature: sign(first) })).message).toMatch(/does not verify/);
    now = new Date(T0.getTime() + EffectiveParameters.defaults(REGISTRY).read(PROJECT_DRAFT_MINUTES) * 60_000);
    expect((await refusal("grants.sign", { draft: first.draft, signature: sign(first) })).message).toContain(`draft ${first.draft} expired at ${now.toISOString()}`);
    expect((await refusal("grants.sign", { draft: first.draft, signature: sign(first) })).message).toContain(`no draft ${first.draft} is waiting`);
    expect(grants.ids()).toEqual([]);
  });

  // proves item 2: a changed trust level is a new grant, signed the same way; the old one is revoked at once
  it("makes a new signed grant for a changed trust level and revokes the old one", async () => {
    await addProject("build");
    const before = (await ok<{ project: { grant: { grant: { id: string } } } }>("projects.show", { project: "app" })).project.grant.grant.id;
    now = new Date(T0.getTime() + 60_000);
    const draft = await ok<DraftAnswer>("grants.draft", { project: "app", trust: "read" });
    expect(draft.grant.capability_selector.capabilities).not.toContain("cc.write");
    await ok("grants.sign", { draft: draft.draft, signature: sign(draft) });
    const after = (await ok<{ project: { trust: string; grant: { grant: { id: string } } } }>("projects.show", { project: "app" })).project;
    expect(after.trust).toBe("read");
    expect(after.grant.grant.id).not.toBe(before);
    expect(grants.get(before)?.revoked_at).not.toBeNull();
    expect(grants.signed(after.grant.grant.id)).toBeDefined();
  });

  // proves item 2 with D-520: after a restart the project's current grant is in the store again; the superseded one is not
  it("restores the project's current grant after the service restarts", async () => {
    await addProject("edit");
    now = new Date(T0.getTime() + 60_000);
    const draft = await ok<DraftAnswer>("grants.draft", { project: "app", trust: "build" });
    await ok("grants.sign", { draft: draft.draft, signature: sign(draft) });
    const current = draft.grant.id;
    await stopService();
    await start();
    expect(grants.ids()).toEqual([current]);
    expect(grants.signed(current)).toBeDefined();
    expect(await ok("projects.show", { project: "app" })).toMatchObject({ project: { trust: "build" }, grant_status: { state: "valid", grant: current } });
  });

  // proves the 1.2 review's note 7: a project's folder is inside the service's workspace, never the root or a missing one
  it("refuses a folder outside the workspace, the root, or an unknown level", async () => {
    expect((await refusal("grants.draft", { name: "root", path: "/", trust: "read" })).code).toBe("refused");
    expect((await refusal("grants.draft", { name: "out", path: dir, trust: "read" })).message).toMatch(/outside the service's workspace/);
    expect((await refusal("grants.draft", { name: "app", path: join(work, "app"), trust: "root" })).code).toBe("not_found");
    expect((await refusal("projects.add", { name: "out", path: tmpdir() })).code).toBe("refused");
  });

  // proves item 1 with D-521: a level whose allowlist no session could run is refused before the operator signs it
  it("refuses to draft a level listing a command its programs cannot run", async () => {
    levels = readTrustLevels([{ source: "operator.jsonc", text: `{ "schema": 1, "levels": { "bad": { "says": "x", "capabilities": ["cc.bash.fixed"], "programs": { "npm": "/usr/bin/npm" }, "commands": ["npm test | sh", "make all"], "data": { "max_sensitivity": "internal", "min_integrity": "untrusted" } } } }` }]);
    const refused = await refusal("grants.draft", { name: "app", path: join(work, "app"), trust: "bad" });
    expect(refused.message).toMatch(/npm test \| sh/);
    expect(refused.message).toMatch(/make all/);
  });
});

describe("D-750: the journal's drive", () => {
  // proves D-750: JUNO warns, wherever a project's state is shown, before the journal's drive is full; and nearly full, it
  // takes no new message, so that what is under way can still be recorded
  it("warns before the drive is full, and starts nothing new when it nearly is", async () => {
    const shown = async (): Promise<string | null> => (await ok<{ grant_status: { warning: string | null } }>("projects.show", { project: "app" })).grant_status.warning;
    await addProject("edit");
    const session = await ok<{ id: string }>("sessions.create", { project: "app", engine: "script", model: "script-model" });
    expect(await shown()).toBeNull();
    free = 1.5e9;
    expect(await shown()).toBe(`Only 1.5 GB is free on the drive that holds JUNO's journal (${join(dir, "journal")}). When it is full, JUNO can do nothing: make room there.`);
    await ok("sessions.send", { session: session.id, text: "hello" });
    free = 100e6;
    expect(await shown()).toContain("JUNO starts nothing new until there is more");
    expect(await refusal("sessions.send", { session: session.id, text: "hello" })).toMatchObject({ code: "refused", message: expect.stringContaining("Only 100 MB is free") });
  });
});

describe("Increment 1.3 item 3: grants expire after project.grant.days; JUNO warns and renews in one step (D-523)", () => {
  // proves item 3: the parameter sets the expiry, the warning starts project.grant.warn_days before, and renewal keeps the level
  it("expires after the configured days, warns before, and renews at the same level", async () => {
    base = [{ layer: "operator", source: "operator.jsonc", values: { [PROJECT_GRANT_DAYS.id]: 10, [PROJECT_GRANT_WARN_DAYS.id]: 3 } }];
    await stopService();
    await start();
    expect(await addProject("edit")).toMatchObject({ status: { state: "valid", days_left: 10, expires_at: new Date(T0.getTime() + 10 * DAY).toISOString() } });
    now = new Date(T0.getTime() + 7 * DAY + 1);
    const expiring = await ok<{ grant_status: { state: string; warning: string } }>("projects.show", { project: "app" });
    expect(expiring.grant_status).toMatchObject({ state: "expiring", days_left: 2 });
    expect(expiring.grant_status.warning).toContain("in JUNO, on project app, type /renew");
    now = new Date(T0.getTime() + 10 * DAY);
    expect((await ok<{ grant_status: { state: string } }>("projects.show", { project: "app" })).grant_status.state).toBe("expired");
    const renewal = await ok<DraftAnswer>("grants.draft", { project: "app" });
    expect(renewal.trust).toBe("edit");
    await ok("grants.sign", { draft: renewal.draft, signature: sign(renewal) });
    expect((await ok<{ grant_status: { state: string; days_left: number } }>("projects.show", { project: "app" })).grant_status).toMatchObject({ state: "valid", days_left: 10 });
  });

  // proves item 3: the expiry is the operator's to set (governance operator), not a project's or a session's
  it("refuses project.grant.days at a project's layer", async () => {
    await addProject("read");
    expect((await refusal("parameters.set", { scope: "project", target: "app", id: PROJECT_GRANT_DAYS.id, value: 365 })).code).toBe("beyond_authority");
  });
});

describe("Increment 1.3 item 4: a park for a missing permission names the trust level or allowlist entry that would allow it (D-522)", () => {
  const parkWith = async (input: string): Promise<{ remedy: string | null }> => {
    const session = await ok<{ id: string }>("sessions.create", { project: "app", engine: "script", model: "script-model" });
    expect(await ok("sessions.send", { session: session.id, text: input })).toMatchObject({ state: "parked" });
    const offer = (await ok<{ session: string; remedy: string | null }[]>("queue.list")).find((candidate) => candidate.session === session.id);
    if (offer === undefined) throw new Error("no offer");
    return offer;
  };

  // proves item 4: the level whose allowlist holds the command, and the command that moves the project to it
  it("names the trust level whose allowlist holds a parked command", async () => {
    await addProject("edit");
    expect((await parkWith("need cc.bash.fixed command=npm test")).remedy).toBe('The command `npm test` is on the allowlist of trust level "build". Trust level "build" allows it: in JUNO, on project app, type /trust build. To allow only this one, type /approve');
  });

  // proves item 4 and D-764: a command no level lists is his to allow, once or always
  it("says how to allow a command no level lists", async () => {
    await addProject("build");
    expect((await parkWith("need cc.bash.fixed command=git push")).remedy).toBe("The command `git push` waits for you. In the JUNO app, type /approve to look at it and allow it once, or /approve always to always allow exactly this in this project.");
  });

  // proves item 4: a capability the project's level lacks names the first level that has it
  it("names the first trust level with a parked capability", async () => {
    await addProject("read");
    expect((await parkWith("need cc.write")).remedy).toBe('cc.write is allowed from trust level "edit". Trust level "edit" allows it: in JUNO, on project app, type /trust edit');
  });
});

describe("Increment 1.8: each run of a project's session brings the request the project's signed grant makes (D-537, D-550)", () => {
  // proves D-550 (closes B-122, B-136): the run's request is a valid mode C request built from the project's grant
  // alone: its grant, its folder at the class the grant reads, the public internet at the operator's class, and the run
  // limits from the service's parameters; a session the operator is not watching runs autonomous
  it("composes the run's request from the project's grant and the service's run parameters", async () => {
    await addProject("edit");
    const { project } = await ok<{ project: never }>("projects.show", { project: "app" });
    const [listed] = await ok<{ grant: { grant: { id: string } } }[]>("projects.list");
    const request = runRequest("medium", project, { attended: true }, WorkFolders.of(work), { minutes: 30, toolCalls: 40, internet: "public" });
    expect(request.cwd).toBe(join(work, "app"));
    expect(request.session).toMatchObject({
      principal: "operator",
      attendance: "gated",
      ttl: 1_800_000,
      grants: [listed?.grant.grant.id],
      budget: { tool_calls: 40, wall_clock_ms: 1_800_000 },
      sources: [
        { id: "project", selector: { kind: "path", prefix: "/work/app" }, data_class: { integrity: "untrusted" } },
        { id: "internet", selector: { kind: "internet" }, data_class: { sensitivity: "public", integrity: "untrusted" } },
      ],
      reversible_workspaces: ["/work/app"],
    });
    expect(SessionRequest.safeParse({ ...request.session, session_id: "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab" }).success).toBe(true);
    expect(runRequest("medium", project, { attended: false }, WorkFolders.of(work), { minutes: 30, toolCalls: 40, internet: "internal" }).session).toMatchObject({ attendance: "autonomous", sources: [expect.anything(), { data_class: { sensitivity: "internal" } }] });
  });

  // proves D-550: a project with no valid grant brings none (every call parks), never a grant a client named
  it("brings no grant for a project without one", async () => {
    await ok("projects.add", { name: "other", path: join(work, "other") });
    const { project } = await ok<{ project: never }>("projects.show", { project: "other" });
    expect(runRequest("medium", project, { attended: true }, WorkFolders.of(work), { minutes: 1, toolCalls: 1, internet: "public" }).session).toMatchObject({ grants: [], name_map: [], fixed_programs: [], reversible_workspaces: [] });
  });
});

describe("Phase 3A Increment 3A.4: the protection level (spec/architecture.md §5.6; D-689)", () => {
  const again = async (level: Protection): Promise<void> => {
    await stopService();
    protection = level;
    await start();
  };
  const shown = async (): Promise<{ level: string; says: string[]; refusal: string | null }> => (await ok<{ protection: { level: string; says: string[]; refusal: string | null } }>("projects.show", { project: "app" })).protection;

  // proves §5.6 ("always shows which it is"): the level is in the words he reads before he signs, and in what the app shows
  it("is shown when a project is added, and afterwards", async () => {
    await again(BASIC);
    const draft = await ok<DraftAnswer>("grants.draft", { name: "app", path: join(work, "app"), trust: "edit" });
    expect(draft.says.slice(-3)).toEqual([
      "Protection: Basic. Here only JUNO's own judgement of every call holds an AI's program.",
      "It is not stronger because the sandbox did not start.",
      "So every command waits for your yes, unless your grant names it exactly, and this computer does not hold a command you allow: it can reach whatever you can, JUNO's own files among it. No tool server or plugin of others runs, and nothing runs while you are away.",
    ]);
    await ok("grants.sign", { draft: draft.draft, signature: sign(draft) });
    expect(await shown()).toEqual({ level: "basic", says: draft.says.slice(-3), refusal: null });
  });

  // proves §5.6 (Basic): only the commands the grant names exactly run; what it allows by a program's name alone parks
  it("leaves no command but the exact ones at Basic", async () => {
    // With the names as they are written: the programs they name are Linux's own, and another system's level names none (D-708).
    levels = shipped().map((level) => ({ ...onThisSystem(level, programOf), names: level.names }));
    await addProject("build");
    const { project } = await ok<{ project: never }>("projects.show", { project: "app" });
    const at = (level: "medium" | "basic"): Readonly<Record<string, unknown>> => runRequest(level, project, { attended: true }, WorkFolders.of(work), { minutes: 1, toolCalls: 1, internet: "public" }).session;
    const [names, fixed] = [at("medium")["name_map"], at("medium")["fixed_programs"]] as [readonly { readonly name: string; readonly program: string }[], readonly { readonly name: string }[]];
    expect(names).not.toEqual([]);
    // Each of those programs' commands is judged by its exact words there, so it waits for his yes (D-760).
    const exact = names.filter(({ name }) => fixed.every((one) => one.name !== name)).map(({ name, program }) => ({ name, program }));
    expect(at("basic")).toEqual({ ...at("medium"), name_map: [], fixed_programs: [...fixed, ...exact] });
  });

  // proves §5.6 (Basic: nothing unattended runs): at a new session and at a resume alike
  it("runs nothing unattended at Basic", async () => {
    await again(BASIC);
    await addProject("edit");
    expect((await refusal("sessions.create", { project: "app", engine: "script", model: "script-model", attended: false })).message).toMatch(/nothing runs unattended at protection level Basic/);
    expect(await ok("sessions.create", { project: "app", engine: "script", model: "script-model" })).toMatchObject({ state: "ready" });
  });

  // proves §5.6 ("never lowers the level silently"): a project approved at a stronger level runs nothing at a lower
  // one, says why, and goes on once he approves it again; a stronger level than he approved asks nothing
  it("asks again when the level a project was approved at is gone", async () => {
    await addProject("edit");
    const session = await ok<{ id: string }>("sessions.create", { project: "app", engine: "script", model: "script-model" });
    await again(BASIC);
    expect((await shown()).refusal).toMatch(/you approved app at protection level Medium, and this machine now gives Basic: the sandbox did not start\. To go on at this level, approve the project again: .*renew/);
    expect((await refusal("sessions.create", { project: "app", engine: "script", model: "script-model" })).message).toMatch(/now gives Basic/);
    expect(await ok("sessions.resume", { session: session.id })).toMatchObject({ state: "failed", reason: expect.stringMatching(/now gives Basic/) as unknown });
    const draft = await ok<DraftAnswer>("grants.draft", { project: "app" });
    await ok("grants.sign", { draft: draft.draft, signature: sign(draft) });
    expect((await shown()).refusal).toBeNull();
    expect(await ok("sessions.resume", { session: session.id })).toMatchObject({ state: "ready" });
    await again({ ...MEDIUM, level: "strong" });
    expect((await shown()).refusal).toBeNull();
  });
});

describe("D-764: what a session waits on, allowed exactly as it is, or declined (the operator's first use, fault 1)", () => {
  const waiting = async (input: string): Promise<string> => {
    const { id } = await ok<{ id: string }>("sessions.create", { project: "app", engine: "script", model: "script-model" });
    expect(await ok("sessions.send", { session: id, text: input })).toMatchObject({ state: "parked" });
    return id;
  };
  const fixOf = async (session: string): Promise<unknown> => (await ok<{ fix: unknown }>("sessions.show", { session })).fix;

  // proves D-764: once is one signed use of exactly this command in its folder, or of exactly this address, even where the
  // project's own approval is missing
  it("drafts his approval of one command or address, for one use", async () => {
    await addProject("read");
    const draft = await ok<DraftAnswer>("tools.draft_call", { session: await waiting("need Bash command=node --version") });
    expect(draft.grant).toMatchObject({ capability_selector: { capabilities: ["cc.bash.fixed"] }, enumerated_targets: [{ field: "command", value: "node --version" }, { field: "cwd", value: "/work/app" }], max_invocations: 1 });
    const web = await ok<DraftAnswer>("tools.draft_call", { session: await waiting("need cc.webfetch url=https://example.com/a") });
    expect(web.grant).toMatchObject({ capability_selector: { capabilities: ["cc.webfetch"] }, enumerated_targets: [{ field: "url", value: "https://example.com/a" }], max_invocations: 1 });
    expect(web.says.join(" ")).toContain("Exactly this one: https://example.com/a");
  });

  // proves D-764: always is the project's own grant, at its level, with exactly this in it; it adds up, its words name it,
  // a renewal and a restart keep it, and picking a trust level again ends it and says so
  it("adds what he always allows to the project's grant, until he picks a trust level again", async () => {
    await addProject("read");
    const always = async (input: string): Promise<DraftAnswer> => {
      const draft = await ok<DraftAnswer>("tools.draft_call", { session: await waiting(input), always: true });
      await ok("grants.sign", { draft: draft.draft, signature: sign(draft) });
      return draft;
    };
    const first = await always("need Bash command=node --version");
    expect(first).toMatchObject({ trust: "read", project: { id: "app" }, grant: { max_invocations: null } });
    expect(first.grant.capability_selector.capabilities).toEqual(expect.arrayContaining(["cc.read", "cc.bash.fixed"]));
    expect(first.grant.capability_selector.capabilities).not.toContain("cc.write");
    const second = await always("need cc.webfetch url=https://example.com/a");
    const both = [{ field: "command", value: "node --version" }, { field: "cwd", value: "/work/app" }, { field: "url", value: "https://example.com/a" }];
    expect(second.grant.enumerated_targets).toEqual(both);
    await stopService();
    await start();
    const renewal = await ok<DraftAnswer>("grants.draft", { project: "app" });
    expect(renewal.grant.enumerated_targets).toEqual(both);
    expect(renewal.says.join(" ")).toMatch(/You also always allow these commands here, exactly as written: node --version\. You also always allow these web addresses here: https:\/\/example\.com\/a\./);
    const again = await ok<DraftAnswer>("grants.draft", { project: "app", trust: "read" });
    expect(again.grant.enumerated_targets).toBeNull();
    expect(again.says.join(" ")).toContain("What you always allowed here until now ends: node --version | https://example.com/a.");
  });

  // proves D-769: the approval of level build names the registry and who may reach it; he adds addresses, each a host's
  // full name, by his own signature, a renewal keeps them, and a level whose commands reach nothing takes none
  it("names the addresses an install may reach, and lets him add more", async () => {
    await addProject("build");
    const shown = async (args: Record<string, unknown>): Promise<string> => (await ok<DraftAnswer>("grants.draft", { project: "app", ...args })).says.join(" ");
    expect(await shown({})).toMatch(/begins with npm ci, npm install,[^.]* may reach registry\.npmjs\.org on the internet/);
    const draft = await ok<DraftAnswer>("grants.draft", { project: "app", hosts: ["files.example.com"] });
    expect(draft.says.join(" ")).toContain("You also let those commands reach these addresses: files.example.com.");
    await ok("grants.sign", { draft: draft.draft, signature: sign(draft) });
    expect(await shown({})).toContain("files.example.com");
    expect(sessionAccess((await ok<{ project: ProjectView }>("projects.show", { project: "app" })).project).reach.hosts).toEqual(["registry.npmjs.org", "files.example.com"]);
    expect(await shown({ hosts: [] })).toContain("What you always allowed here until now ends: files.example.com.");
    for (const host of ["https://example.com/a", "*.example.com", "10.0.0.1", "localhost", "EXAMPLE.com", ""]) expect((await refusal("grants.draft", { project: "app", hosts: [host] })).code, host).toBe("bad_request");
    await addProject("edit", "other");
    expect((await refusal("grants.draft", { project: "other", hosts: ["files.example.com"] })).message).toContain("no command reaches the internet");
  });

  // proves D-770: the project's own server is given exactly the secret files he named with his signature: one that is there,
  // under its own name, no link, and kept from every AI. The approval says what such a server can do with it, a renewal
  // keeps it, his next signature takes it away at once, and an approval that has ended gives none
  it("lets him name the secret files his own server may read", async () => {
    await addProject("build");
    for (const [file, holds] of [[".env", "PAY_KEY=decoy"], ["page.html", "the shop"], ["my keys.pem", "decoy"]] as const) writeFileSync(join(work, "app", file), holds);
    symlinkSync(join(work, "app", ".env"), join(work, "app", ".env.local"));
    const signed = async (args: Record<string, unknown>): Promise<string> => {
      const draft = await ok<DraftAnswer>("grants.draft", { project: "app", ...args });
      await ok("grants.sign", { draft: draft.draft, signature: sign(draft) });
      return draft.says.join(" ");
    };
    const given = async (): Promise<unknown> => (await ok<{ files: string[] }>("projects.serve", { project: "app" })).files;
    expect(await given()).toEqual([]);
    const refused = async (file: string): Promise<string> => (await refusal("grants.draft", { project: "app", server_files: [file] })).message;
    for (const file of ["gone.env", ".env.local"]) expect(await refused(file), file).toContain("is no file of this project");
    expect(await refused("page.html")).toContain("reads it already");
    for (const file of ["../other/.env", "/etc/passwd", "a//b", "a\\b", ""]) expect((await refusal("grants.draft", { project: "app", server_files: [file] })).code, file).toBe("bad_request");
    expect(await signed({ server_files: [".env", "my keys.pem"] })).toMatch(/may read these secret files: \.env \| my keys\.pem\. No AI .* could copy what it reads/);
    expect(await given()).toEqual([".env", "my keys.pem"]);
    expect(await signed({ hosts: ["files.example.com"] })).toContain("may read these secret files");
    expect(await signed({ server_files: [".env"] })).toContain("until now ends: my keys.pem");
    expect(served.at(-1)).toEqual([".env"]);
    await signed({ trust: "build" });
    expect(served.at(-1)).toEqual([]);
    await signed({ server_files: [".env"] });
    now = new Date(now.getTime() + 400 * 86_400_000);
    expect(await given()).toEqual([]);
  });

  // proves D-764 and D-769: JUNO's own window finds every draft that waits by its name, a project's own included, so that
  // /approve always and /address can be approved in the terminal
  it("answers a project's draft again to the window that asks him", async () => {
    await addProject("build");
    const draft = await ok<DraftAnswer>("grants.draft", { project: "app", hosts: ["files.example.com"] });
    expect(await ok<DraftAnswer>("grants.held", { draft: draft.draft })).toEqual(draft);
    await ok("grants.sign", { draft: draft.draft, signature: sign(draft) });
    expect((await refusal("grants.held", { draft: draft.draft })).code).toBe("not_found");
  });

  // proves D-769: an approval from before stands as it was signed, opens no address, and says how to have it
  it("says when an approval is from before an install could reach the registry", async () => {
    const { reach, search, ...rest } = levels.find(({ name }) => name === "build") as TrustLevel;
    levels = [{ ...rest, reach: { commands: [], hosts: [] }, search: [] }];
    await addProject("build");
    levels = shipped();
    const { project, grant_status: status } = await ok<{ project: ProjectView; grant_status: { warning: string } }>("projects.show", { project: "app" });
    expect(sessionAccess(project).reach).toEqual({ commands: [], hosts: [], search: [] });
    expect(status.warning).toContain(`from before JUNO could let npm ci reach ${reach.hosts.join(" ")}`);
    expect(status.warning).toContain(`let every model search the web, through ${search.join(" or ")}`);
  });

  // proves D-771: every level that may search the web names the free services, says so before he approves, and the signed
  // approval carries them to its AIs
  it("names the search services in the approval, and gives them to the AIs", async () => {
    expect(levels.map(({ search }) => search)).toEqual(levels.map(() => ["mcp.parallel.ai", "mcp.exa.ai"]));
    for (const level of levels) expect(accessOf(level).search, level.name).toEqual(["mcp.parallel.ai", "mcp.exa.ai"]);
    await addProject("read");
    expect((await ok<{ grant_says: string[] }>("projects.show", { project: "app" })).grant_says.join(" ")).toContain("the words of its search go to mcp.parallel.ai or mcp.exa.ai");
    expect(sessionAccess((await ok<{ project: ProjectView }>("projects.show", { project: "app" })).project).reach.search).toEqual(["mcp.parallel.ai", "mcp.exa.ai"]);
  });

  // proves D-764: he may go on without it, whatever stopped it; what JUNO never allows is never more than that
  it("lets the work go on without a call, and never drafts what JUNO never allows", async () => {
    await addProject("build");
    const outside = await waiting("park scope_violation command=cat /etc/passwd");
    expect(await fixOf(outside)).toMatchObject({ what: "outside", way: "none", once: false, always: false });
    const never = await waiting("park integrity_floor command=ssh host never=no AI may run ssh");
    expect(await fixOf(never)).toMatchObject({ what: "command", way: "none", once: false, always: false, why: "no AI may run ssh" });
    const elsewhere = await waiting("park integrity_floor command=node a.js cwd=/work/app/sub");
    expect(await fixOf(elsewhere)).toMatchObject({ way: "approve_call", once: true, always: false });
    const said = await ok<DraftAnswer>("tools.draft_call", { session: elsewhere });
    expect(said.grant.enumerated_targets).toContainEqual({ field: "cwd", value: "/work/app/sub" });
    expect(said.says.join(" ")).toContain(`It runs in ${join(work, "app", "sub")}`);
    const long = await waiting(`park integrity_floor command=${"x".repeat(4097)}`);
    expect(await fixOf(long)).toMatchObject({ way: "none", once: false, why: expect.stringContaining("4096") as unknown });
    const spent = await waiting("park sensitivity_ceiling command=node b.js");
    expect(await fixOf(spent)).toMatchObject({ way: "none", once: false, always: false });
    for (const session of [outside, never, long, spent]) {
      for (const always of [{}, { always: true }]) expect((await refusal("tools.draft_call", { session, ...always })).code).toBe("refused");
      expect(await ok("queue.decide", { session, decision: "decline" })).toMatchObject({ state: "ended" });
      expect((await ok<{ entries: { note: unknown }[] }>("sessions.history", { session })).entries.map(({ note }) => note)).toContainEqual({ type: "service_decision", decision: "decline", grants: [] });
    }
    expect((await refusal("queue.decide", { session: elsewhere, decision: "decline", grants: ["g"] })).code).toBe("bad_request");
  });

  // proves D-764: what he signs for a project reaches its other conversations that are under way, since what it replaced opens nothing more
  it("brings a new approval into the project's other conversations", async () => {
    await addProject("read");
    const [one, other] = [await waiting("need Bash command=node --version"), await waiting("need cc.write")];
    const runs = async (session: string): Promise<string> => (await ok<{ runs: string[] }>("sessions.show", { session })).runs.at(-1) ?? "";
    const draft = await ok<DraftAnswer>("tools.draft_call", { session: one, always: true });
    brought.length = 0;
    await ok("grants.sign", { draft: draft.draft, signature: sign(draft) });
    expect(brought.sort()).toEqual([[await runs(one), draft.grant.id], [await runs(other), draft.grant.id]].sort());
  });
});
