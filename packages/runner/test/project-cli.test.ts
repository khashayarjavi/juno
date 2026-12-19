import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ParameterRegistry, ParameterStore } from "../../config/src/index.js";
import { ENFORCEMENT_PARAMETERS, GrantStore, type SessionLayer, sshsigSign } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, TEST_OPERATOR_KEY, openTestLayer } from "../../enforcement/test/index.js";
import { fixedCommandRefusal } from "../../mediated/src/index.js";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { SERVICE_PARAMETERS, SHIPPED_TRUST_LEVELS, ServiceApiServer, SessionManager, connectService, layerJournal, readTrustLevels } from "../../service/src/index.js";
import { type ProjectCliIo, projectNameOf, runProjectCli } from "../src/project-cli.js";

/**
 * Phase 1 Increment 1.3 (D-524): `juno project` against a real Service API on a test journal. The agent's signature is
 * made in memory with the test operator key over the bytes the command asks it to sign, as ssh-agent would.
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
let asked: string[];
let signed: number;

function io(answer: boolean): ProjectCliIo {
  return {
    out: (text) => (output += text),
    err: (text) => (errors += text),
    confirm: (question) => {
      asked.push(question);
      return Promise.resolve(answer);
    },
    connect: connectService,
    sign: (message, key) => {
      expect(key).toBe("/keys/juno_grant.pub");
      signed += 1;
      return Promise.resolve(sshsigSign(message, TEST_OPERATOR_KEY));
    },
    cwd: () => work,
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
  asked = [];
  signed = 0;
});

afterEach(async () => {
  await server.close();
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

const API = (): string[] => ["--api", socket, "--ssh-key", "/keys/juno_grant.pub"];

describe("Increment 1.3 items 1 and 2: `juno project add` shows the grant in plain words and has it signed once (D-524)", () => {
  // proves items 1 and 2: the plain words come before the one confirmation, the agent signs, the project is added
  it("adds a project at a trust level after the operator confirms and the agent signs", async () => {
    expect(await runProjectCli(["add", "My App", "--trust", "build", ...API()], io(true))).toBe(0);
    expect(output).toContain('Project my-app');
    expect(output).toContain("npm test");
    expect(output.indexOf("npm test")).toBeLessThan(output.indexOf("Signed."));
    expect(asked).toHaveLength(1);
    expect(signed).toBe(1);
    expect(grants.ids()).toHaveLength(1);
    output = "";
    expect(await runProjectCli(["list", "--api", socket], io(true))).toBe(0);
    expect(output).toMatch(/my-app .* trust: build {2}grant: valid/);
  });

  // proves item 2: without the operator's yes nothing is signed and nothing changes
  it("signs nothing and changes nothing when the operator declines", async () => {
    expect(await runProjectCli(["add", "My App", "--trust", "read", ...API()], io(false))).toBe(1);
    expect(signed).toBe(0);
    expect(grants.ids()).toEqual([]);
    expect(output).toContain("Nothing was signed");
  });

  // proves item 2: a changed level is a new grant signed the same way; renew keeps the level
  it("changes a project's trust level and renews it, each with one signature", async () => {
    expect(await runProjectCli(["add", "My App", "--trust", "read", ...API()], io(true))).toBe(0);
    expect(await runProjectCli(["trust", "my-app", "edit", ...API()], io(true))).toBe(0);
    expect(output).toContain('trust level "edit"');
    expect(await runProjectCli(["renew", "my-app", ...API()], io(true))).toBe(0);
    expect(signed).toBe(3);
    output = "";
    await runProjectCli(["list", "--api", socket], io(true));
    expect(output).toContain("trust: edit");
  });

  // proves the command's usage: a sign without a key, or a list with one, is bad usage
  it("refuses bad usage and names its forms", async () => {
    expect(await runProjectCli(["add", "My App", "--api", socket], io(true))).toBe(2);
    expect(await runProjectCli(["list", ...API()], io(true))).toBe(2);
    expect(errors).toContain("usage: juno project add");
    expect(projectNameOf("/x/9 Lives")).toBe("p-9-lives");
  });
});
