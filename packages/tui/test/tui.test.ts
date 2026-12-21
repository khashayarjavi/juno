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
import { type ChangeKeeper, type DraftAnswer, SERVICE_PARAMETERS, SHIPPED_TRUST_LEVELS, ServiceApiServer, SessionManager, connectService, layerJournal, readTrustLevels, sessionAccess } from "../../service/src/index.js";
import { ScriptEngine, scriptModels, scriptRegistry } from "../../service/test/index.js";
import { runTui } from "../src/index.js";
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
  readonly kept: { session: string; call_seq: number; tool: string; files: { path: string; undone: boolean; made: boolean }[] }[] = [];

  changes(runs: readonly string[]): ReturnType<ChangeKeeper["changes"]> {
    void runs;
    return this.kept.map((change) => ({ ...change, files: change.files.map(({ path, undone }) => ({ path, undone })) }));
  }

  undo(runs: readonly string[], ask: { readonly count: number; readonly file: string | null }): ReturnType<ChangeKeeper["undo"]> {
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

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-tui-"));
  work = join(dir, "work");
  mkdirSync(join(work, "app", "src"), { recursive: true });
  mkdirSync(join(work, "other"), { recursive: true });
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  socket = join(dir, "sock", "api.sock");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the Service API socket", path: socket, kind: "socket" }] });
  const base = [{ layer: "operator" as const, source: "operator.jsonc", values: {}, profiles: { careful: {} } }];
  const store = new ParameterStore(REGISTRY, base);
  let next = 0;
  keeper = new ScriptedChanges();
  const manager = SessionManager.open({
    journal: layerJournal(layer),
    engines: await scriptRegistry(new ScriptEngine()),
    settings: (name, run) => ({ cwd: run.project.path, engine: name, access: sessionAccess(run.project) }),
    registry: REGISTRY,
    base: () => base,
    newId: () => `s${String((next += 1))}`,
    trust: { levels: () => readTrustLevels([{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }]), grants: new GrantStore(TEST_ANCHOR), workspace: work, checkCommand: fixedCommandRefusal, anchorText: ANCHOR_TEXT },
    clock: () => T0,
    models: scriptModels(),
    changes: keeper,
  });
  server = new ServiceApiServer(layer, { manager, parameters: () => store.current });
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
async function juno(lines: readonly string[], options: { readonly cwd?: string; readonly config?: string; readonly args?: readonly string[] } = {}): Promise<{ code: number; screen: string }> {
  const input = new PassThrough();
  const output = new PassThrough();
  let screen = "";
  output.on("data", (chunk: Buffer) => (screen += chunk.toString("utf8")));
  input.end(lines.map((line) => `${line}\n`).join(""));
  const config = join(dir, "tui.jsonc");
  if (options.config !== undefined) writeFileSync(config, options.config);
  const code = await runTui(["--api", socket, "--config", config, ...(options.args ?? [])], { input, output, cwd: options.cwd ?? join(work, "app", "src"), env: {}, home: dir, connect: connectService });
  // A grant's id holds its signing time and a random part: shown as <grant>.
  return { code, screen: screen.split(dir).join("<tmp>").replace(/\bapp\.edit\.[a-z0-9]+\.[0-9a-f]+\b/g, "<grant>") };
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
    const { code, screen } = await juno(["hello", "/model script script-model", "edit /work/app/settings.txt", "deny", "/quit"]);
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
    const { code, screen } = await juno(["/help", "/grant", "/profile", "/model", "/model script script-model", "/profile careful", "/params", "/params set service.view.diff_lines 2", "edit /work/app/a.txt", "/params set service.api.history_page 9", "/sessions", "/new", "/undo", "/nope"]);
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

  // proves items 3 and 4: /add, /send-back, /renew, /trust and /projects are handed to the Windows app, which reads the request
  // and does the step (Windows' folder picker and Hello are there); the terminal app ends so the Windows app goes on
  it("hands /add, /send-back, /renew and /trust to the Windows app, and ends", async () => {
    const request = join(dir, "app-request.json");
    for (const [line, expected] of [
      ["/send-back", { action: "sendback", project: "app" }],
      ["/renew", { action: "renew", project: "app" }],
      ["/trust build", { action: "trust", project: "app", level: "build" }],
      ["/add", { action: "add" }],
      ["/projects", { action: "projects" }],
    ] as const) {
      rmSync(request, { force: true });
      const { code, screen } = await juno([line, "this line is never read"], { args: ["--app-request", request] });
      expect(code).toBe(0);
      expect(JSON.parse(readFileSync(request, "utf8"))).toEqual(expected);
      expect(screen).toContain(`Over to Windows for ${line.split(" ")[0] ?? ""}`);
    }
    // /add from the project list too.
    rmSync(request, { force: true });
    expect((await juno(["/add"], { cwd: work, args: ["--app-request", request, "--last", join(dir, "none")] })).code).toBe(0);
    expect(JSON.parse(readFileSync(request, "utf8"))).toEqual({ action: "add" });
  });

  // proves item 3: outside the JUNO app (no request file), the Windows actions say where they work and change nothing
  it("says the Windows actions work from the JUNO app when it was not started by it", async () => {
    const { code, screen } = await juno(["/renew", "/quit"]);
    expect(code).toBe(0);
    expect(screen).toContain("/renew works from the JUNO app on Windows (the JUNO shortcut)");
  });
});
