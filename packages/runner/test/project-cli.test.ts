import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ParameterRegistry, ParameterStore } from "../../config/src/index.js";
import { ENFORCEMENT_PARAMETERS, GrantStore, type SessionLayer, sshsigSign } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, TEST_OPERATOR_KEY, openTestLayer } from "../../enforcement/test/index.js";
import { fixedCommandRefusal } from "../../mediated/src/index.js";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { type DraftAnswer, SERVICE_PARAMETERS, SHIPPED_TRUST_LEVELS, ServiceApiServer, SessionManager, connectService, layerJournal, readTrustLevels } from "../../service/src/index.js";
import { type ProjectCliIo, runProjectCli } from "../src/project-cli.js";

/**
 * `juno project` (Phase 1 Increment 1.3, D-524; Phase 3A Increment 3A.8, D-737) against a real Service API on a test
 * journal: it shows projects and trust levels, and signs nothing.
 */

const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]);
let dir: string;
let work: string;
let socket: string;
let layer: SessionLayer;
let server: ServiceApiServer;
let grants: GrantStore;
let output: string;
let errors: string;

function io(): ProjectCliIo {
  return {
    out: (text) => (output += text),
    err: (text) => (errors += text),
    connect: connectService,
  };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-project-cli-"));
  work = join(dir, "work");
  mkdirSync(join(work, "My App"), { recursive: true });
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  socket = join(dir, "sock", "api.sock");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the Service API socket", path: socket, kind: "socket" }] });
  grants = new GrantStore(TEST_ANCHOR);
  const levels = readTrustLevels([{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }]);
  const manager = SessionManager.open({ journal: layerJournal(layer), engines: new (await import("../../engine/src/index.js")).EngineRegistry(), settings: () => ({}), registry: REGISTRY, base: () => [], trust: { levels: () => levels, grants, workspace: work, checkCommand: fixedCommandRefusal } });
  const store = new ParameterStore(REGISTRY, []);
  server = new ServiceApiServer(layer, { manager, parameters: () => store.current });
  await server.listen(socket);
  output = "";
  errors = "";
});

afterEach(async () => {
  await server.close();
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

const API = (): string[] => ["--api", socket];

describe("juno project", () => {
  // proves item 3 of 1.3: the projects with their level and expiry, for a person and for a program
  it("lists the projects and what each trust level allows", async () => {
    expect(await runProjectCli(["list", ...API()], io())).toBe(0);
    expect(output).toContain("No projects yet. Add one: type /add in JUNO");
    const client = await connectService(socket);
    const drafted = (await client.request("grants.draft", { name: "my-app", path: join(work, "My App"), trust: "build" }))["result"] as DraftAnswer;
    expect((await client.request("grants.sign", { draft: drafted.draft, signature: sshsigSign(new Uint8Array(Buffer.from(drafted.signing_bytes, "base64")), TEST_OPERATOR_KEY) }))["ok"]).toBe(true);
    client.close();
    output = "";
    expect(await runProjectCli(["list", ...API()], io())).toBe(0);
    expect(output).toMatch(/my-app .* trust: build {2}grant: valid/);
    output = "";
    expect(await runProjectCli(["list", "--json", ...API()], io())).toBe(0);
    expect(JSON.parse(output)).toEqual([expect.objectContaining({ id: "my-app", trust: "build", state: "valid" })]);
    output = "";
    expect(await runProjectCli(["levels", ...API()], io())).toBe(0);
    expect(output).toMatch(/^read\n[\s\S]*\nbuild\n[\s\S]*Allowed commands: .*npm test/);
  });

  // proves D-568, D-732: add, trust and renew sign nothing here and name where it is done: JUNO's own window
  it("names JUNO's window for add, trust and renew, and signs nothing", async () => {
    expect(await runProjectCli(["add", "My App", "--trust", "build", ...API()], io())).toBe(2);
    expect(errors).toContain("you approve grants in JUNO's own window: type /add in JUNO");
    expect(await runProjectCli(["renew", "my-app"], io())).toBe(2);
    expect(errors).toContain("in JUNO, on project my-app, type /renew");
    expect(grants.ids()).toEqual([]);
  });

  // proves the command's usage, and that what the scripts of an earlier JUNO asked for is gone (D-737)
  it("refuses bad usage and names its forms", async () => {
    for (const args of [["draft", "add", "My App"], ["sign", "d1", "c2ln"], ["list", "--trust", "x"], []]) expect(await runProjectCli([...args, ...API()], io())).toBe(2);
    expect(errors).toContain("usage: juno project list|levels");
  });
});
