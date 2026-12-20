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
import { type DraftLine, type ProjectCliIo, projectNameOf, runProjectCli } from "../src/project-cli.js";

/**
 * Phase 1 Increment 1.3 (D-524) and 1.11 item 1 (D-568): the WSL side of `juno project` against a real Service API on a
 * test journal. The draft is printed for the Windows command; the signature it hands back is made here in memory with
 * the test operator key over the draft's bytes, as Windows' ssh-keygen and agent would.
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
let now: Date;

function io(): ProjectCliIo {
  return {
    out: (text) => (output += text),
    err: (text) => (errors += text),
    connect: connectService,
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
  const manager = SessionManager.open({ journal: layerJournal(layer), engines: new (await import("../../engine/src/index.js")).EngineRegistry(), settings: () => ({}), registry: REGISTRY, base: () => [], trust: { levels: () => levels, grants, workspace: work, checkCommand: fixedCommandRefusal }, clock: () => now });
  const store = new ParameterStore(REGISTRY, []);
  server = new ServiceApiServer(layer, { manager, parameters: () => store.current });
  await server.listen(socket);
  output = "";
  errors = "";
  now = new Date();
});

afterEach(async () => {
  await server.close();
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

const API = (): string[] => ["--api", socket];

/** Runs `juno project draft <args>` and reads the one JSON line it prints, as the Windows command does. */
async function draft(args: readonly string[]): Promise<DraftLine> {
  output = "";
  expect(await runProjectCli(["draft", ...args, ...API()], io())).toBe(0);
  const lines = output.trim().split("\n");
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0] ?? "") as DraftLine;
}

/** The blob of the signature Windows' ssh-keygen makes over a draft's bytes, as the Windows command hands it back. */
function armouredSignature(line: DraftLine): string {
  return sshsigSign(new Uint8Array(Buffer.from(line.signing_bytes, "base64")), TEST_OPERATOR_KEY);
}

describe("Increment 1.11 item 1: the WSL side drafts and verifies; the signature is made on Windows (D-568)", () => {
  // proves items 1 and 2 of 1.3 as 1.11 item 1 reshapes them: the draft carries the plain words and the exact bytes to
  // sign; a signature over those bytes, handed back as its blob, is verified by the service and installs the grant
  it("prints the draft with its plain words and installs the grant whose signature verifies", async () => {
    const line = await draft(["add", "My App", "--trust", "build"]);
    expect(line.project.id).toBe("my-app");
    expect(line.says.join("\n")).toContain("npm test");
    expect(line.sign_seconds).toBe(30);
    expect(Date.parse(line.expires_at) - now.getTime()).toBe(10 * 60_000);
    expect(grants.ids()).toEqual([]);
    output = "";
    expect(await runProjectCli(["sign", line.draft, armouredSignature(line), ...API()], io())).toBe(0);
    expect(output).toMatch(/^Signed\. Project my-app is at trust level "build" until /);
    expect(grants.ids()).toHaveLength(1);
    output = "";
    expect(await runProjectCli(["list", ...API()], io())).toBe(0);
    expect(output).toMatch(/my-app .* trust: build {2}grant: valid/);
  });

  // proves D-568: a signature made for any other draft is refused, and nothing changes
  it("refuses a signature made over another draft's bytes", async () => {
    const first = await draft(["add", "My App", "--trust", "read"]);
    mkdirSync(join(work, "Other"));
    const second = await draft(["add", "Other", "--trust", "read"]);
    output = "";
    expect(await runProjectCli(["sign", second.draft, armouredSignature(first), ...API()], io())).toBe(1);
    expect(errors).toContain("the signature does not verify");
    expect(grants.ids()).toEqual([]);
  });

  // proves D-568: a draft expires `project.draft.minutes` after it is drafted; a signature handed back then is refused,
  // and the draft is gone
  it("refuses a signature for an expired draft", async () => {
    const line = await draft(["add", "My App", "--trust", "read"]);
    now = new Date(now.getTime() + 10 * 60_000);
    expect(await runProjectCli(["sign", line.draft, armouredSignature(line), ...API()], io())).toBe(1);
    expect(errors).toContain(`draft ${line.draft} expired at ${line.expires_at}`);
    expect(grants.ids()).toEqual([]);
    errors = "";
    expect(await runProjectCli(["sign", line.draft, armouredSignature(line), ...API()], io())).toBe(1);
    expect(errors).toContain(`no draft ${line.draft} is waiting`);
  });

  // proves item 2 of 1.3 through 1.11's path: a changed level and a renewal are each a new draft, signed the same way
  it("changes a project's trust level and renews it, each with one signature", async () => {
    for (const args of [["add", "My App", "--trust", "read"], ["trust", "my-app", "edit"], ["renew", "my-app"]]) {
      const line = await draft(args);
      expect(await runProjectCli(["sign", line.draft, armouredSignature(line), ...API()], io())).toBe(0);
    }
    expect(grants.ids()).toHaveLength(3);
    output = "";
    await runProjectCli(["list", ...API()], io());
    expect(output).toContain("trust: edit");
  });

  // proves D-568: add, trust and renew typed in WSL sign nothing and name the Windows command that does it
  it("names the Windows command for add, trust and renew, and signs nothing", async () => {
    expect(await runProjectCli(["add", "My App", "--trust", "build", ...API()], io())).toBe(2);
    expect(errors).toContain("grants are signed on Windows, where your key is loaded, never in WSL. Run: .\\juno-project.cmd add My App --trust build (in PowerShell, in %USERPROFILE%\\juno\\scripts\\windows)");
    expect(await runProjectCli(["renew", "my-app"], io())).toBe(2);
    expect(errors).toContain(".\\juno-project.cmd renew my-app");
    expect(grants.ids()).toEqual([]);
  });

  // proves the command's usage
  it("refuses bad usage and names its forms", async () => {
    expect(await runProjectCli(["draft", "add", "My App", ...API()], io())).toBe(2);
    expect(await runProjectCli(["list", "--trust", "x", ...API()], io())).toBe(2);
    expect(await runProjectCli(["sign", "d1", ...API()], io())).toBe(2);
    expect(errors).toContain("usage: juno project draft add");
    expect(projectNameOf("/x/9 Lives")).toBe("p-9-lives");
  });
});
