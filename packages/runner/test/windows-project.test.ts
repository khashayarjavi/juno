import { fileURLToPath } from "node:url";
import { type ChildProcess, execFile } from "node:child_process";
import { accessSync, chmodSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ParameterRegistry, ParameterStore } from "../../config/src/index.js";
import { ENFORCEMENT_PARAMETERS, GrantStore, type SessionLayer, trustAnchorFromPem } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/index.js";
import { fixedCommandRefusal } from "../../mediated/src/index.js";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { SERVICE_PARAMETERS, SHIPPED_TRUST_LEVELS, ServiceApiServer, SessionManager, connectService, layerJournal, readTrustLevels } from "../../service/src/index.js";
import { runProjectCli } from "../src/project-cli.js";

/**
 * Phase 1 Increment 1.11 item 1 (D-568): `scripts/windows/juno-project.ps1`, the Windows command that signs a project's
 * grant where the operator's key lives, run under PowerShell (pwsh) with Windows' pieces stood in for:
 *   - wsl.exe: a stand-in that checks it is asked for JUNO's own command as juno-runner in /srv/juno-work, and hands the
 *     rest of its arguments to the real WSL side (`runProjectCli`) against a real Service API on a test journal;
 *   - Windows' OpenSSH agent and ssh-keygen: the real OpenSSH ones, with a throwaway key whose public half is the
 *     service's trust anchor (as D-124's tests do), so the signature the script makes is verified by the service itself.
 * CI provides pwsh and requires it (JUNO_PWSH_REQUIRED=1 in the verify job); elsewhere JUNO_PWSH or `pwsh` on the PATH.
 *
 * Hang guard (D-471): a test starts pwsh once (measured cold: 0.9 s here; about 4 s at half a CPU on the slow-disk
 * shape, which D-469 sizes at 300 disk operations a second: pwsh reads about 400 files at start, 1.3 s more), runs
 * ssh-add and ssh-keygen once each (under 50 ms each) and the service twice (under 100 ms each): about 6 s of work on
 * the slowest supported machine, × about 5 for a busy runner, rounded to 30 s.
 */
const GUARD_MS = 30_000;

const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]);
const SCRIPT = fileURLToPath(new URL("../../../scripts/windows/juno-project.ps1", import.meta.url));
const PREFIX = ["-d", "Ubuntu-24.04", "-u", "juno-runner", "--cd", "/srv/juno-work", "--exec", "/usr/local/bin/juno", "project"];

function findPwsh(): string | null {
  const named = process.env["JUNO_PWSH"];
  if (named !== undefined && named !== "") return named;
  for (const folder of (process.env["PATH"] ?? "").split(delimiter)) {
    try {
      accessSync(join(folder, "pwsh"), constants.X_OK);
      return join(folder, "pwsh");
    } catch {
      // not in this folder
    }
  }
  return null;
}
const PWSH = findPwsh();
const REQUIRED = process.env["JUNO_PWSH_REQUIRED"] === "1";

type Run = { readonly code: number | null; readonly out: string; readonly err: string };
function run(program: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<Run> {
  return new Promise((resolve) => {
    execFile(program, [...args], { env }, (error, out, err) => resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, out: String(out), err: String(err) }));
  });
}

let dir: string;
let work: string;
let layer: SessionLayer;
let server: ServiceApiServer;
let grants: GrantStore;
let socket: string;
let wslServer: Server;
let calls: string[][];
let agent: ChildProcess;
let agentSocket: string;
let key: string;
let env: NodeJS.ProcessEnv;

/** ssh-agent says it listens (its `SSH_AUTH_SOCK=` line) only once its socket is listening (D-465: the event). */
function agentAnswering(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    let out = "";
    child.stdout?.on("data", (chunk: Buffer | string) => {
      out += String(chunk);
      if (out.includes("SSH_AUTH_SOCK=")) resolve();
    });
    child.on("exit", (code) => reject(new Error(`ssh-agent ended before it answered (exit ${String(code)}): ${out}`)));
  });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-windows-project-"));
  work = join(dir, "work");
  mkdirSync(join(work, "myapp"), { recursive: true });
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  mkdirSync(join(dir, "profile", ".ssh"), { recursive: true });
  // The operator's key, its private half only in the agent once loaded (the test loads it where it needs it).
  key = join(dir, "juno_grant");
  expect((await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "juno-grant-signing", "-f", key])).code).toBe(0);
  writeFileSync(join(dir, "profile", ".ssh", "juno_grant.pub"), readFileSync(`${key}.pub`));
  agentSocket = join(dir, "agent.sock");
  agent = execFile("ssh-agent", ["-D", "-a", agentSocket], () => undefined);
  await agentAnswering(agent);
  // The service, trusting that key.
  socket = join(dir, "sock", "api.sock");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the Service API socket", path: socket, kind: "socket" }] });
  grants = new GrantStore(trustAnchorFromPem(readFileSync(`${key}.pub`, "utf8")));
  const levels = readTrustLevels([{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }]);
  const manager = SessionManager.open({ journal: layerJournal(layer), engines: new (await import("../../engine/src/index.js")).EngineRegistry(), settings: () => ({}), registry: REGISTRY, base: () => [], trust: { levels: () => levels, grants, workspace: work, checkCommand: fixedCommandRefusal } });
  const store = new ParameterStore(REGISTRY, []);
  server = new ServiceApiServer(layer, { manager, parameters: () => store.current });
  await server.listen(socket);
  // wsl.exe's stand-in: its arguments go over a socket to this test, which runs the WSL side with them.
  calls = [];
  const wslSocket = join(dir, "wsl.sock");
  wslServer = createServer({ allowHalfOpen: true }, (connection) => {
    let text = "";
    connection.on("data", (chunk) => (text += String(chunk)));
    connection.on("end", () => {
      const argv = JSON.parse(text) as string[];
      calls.push(argv);
      if (JSON.stringify(argv.slice(0, PREFIX.length)) !== JSON.stringify(PREFIX)) {
        connection.end(JSON.stringify({ out: "", err: `not JUNO's command as juno-runner: ${JSON.stringify(argv)}`, code: 99 }));
        return;
      }
      let out = "";
      let err = "";
      void runProjectCli([...argv.slice(PREFIX.length), "--api", socket], { out: (t) => (out += t), err: (t) => (err += t), connect: connectService, cwd: () => work }).then((code) => connection.end(JSON.stringify({ out, err, code })));
    });
  });
  await new Promise<void>((resolve) => wslServer.listen(wslSocket, resolve));
  const wsl = join(dir, "wsl");
  writeFileSync(
    wsl,
    `#!${process.execPath}\nconst c = require("node:net").connect(${JSON.stringify(wslSocket)});\nlet t = "";\nc.on("data", (d) => (t += d));\nc.on("end", () => { const a = JSON.parse(t); process.stdout.write(a.out); process.stderr.write(a.err); process.exitCode = a.code; });\nc.end(JSON.stringify(process.argv.slice(2)));\n`,
  );
  chmodSync(wsl, 0o755);
  env = { PATH: process.env["PATH"], HOME: join(dir, "profile"), USERPROFILE: join(dir, "profile"), TMPDIR: dir, SSH_AUTH_SOCK: agentSocket, JUNO_WSL: wsl, JUNO_SSH_ADD: "ssh-add", JUNO_SSH_KEYGEN: "ssh-keygen", JUNO_ANSWER: "y", DOTNET_CLI_TELEMETRY_OPTOUT: "1", POWERSHELL_TELEMETRY_OPTOUT: "1" };
});

afterEach(async () => {
  agent.kill();
  await new Promise<void>((resolve) => wslServer.close(() => resolve()));
  await server.close();
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

function script(args: readonly string[], extra: NodeJS.ProcessEnv = {}): Promise<Run> {
  return run(PWSH ?? "pwsh", ["-NoProfile", "-NonInteractive", "-File", SCRIPT, ...args], { ...env, ...extra });
}

/** Whether this machine can run the script; CI must (JUNO_PWSH_REQUIRED=1). */
function pwshHere(): boolean {
  if (REQUIRED) expect(PWSH, "JUNO_PWSH_REQUIRED=1 but no pwsh: set JUNO_PWSH or put pwsh on the PATH").not.toBeNull();
  if (PWSH === null) console.log("windows-project: no pwsh on this machine; CI runs these tests (JUNO_PWSH_REQUIRED=1)");
  return PWSH !== null;
}

describe("Increment 1.11 item 1: the Windows command signs a project's grant where the key lives (D-568)", () => {
  // proves item 1: the script asks the service (through WSL, as juno-runner) for the draft, shows its plain words, gets
  // the operator's yes, signs the exact draft bytes through the agent, and hands back only the signature, which the
  // service verifies against its trust anchor and installs
  it(
    "drafts through WSL, shows the words, signs through the agent and has the service verify it",
    async () => {
      if (!pwshHere()) return;
      expect((await run("ssh-add", ["-q", key], { ...process.env, SSH_AUTH_SOCK: agentSocket })).code).toBe(0);
      const result = await script(["add", "myapp", "--trust", "build"]);
      // ssh-keygen says which file it signs on its error stream; the script itself reports nothing there.
      expect(result.err).not.toContain("juno-project:");
      expect(result.code).toBe(0);
      expect(result.out).toContain('Project myapp (');
      expect(result.out).toContain("npm test");
      expect(result.out.indexOf("npm test")).toBeLessThan(result.out.indexOf("Signed."));
      expect(result.out).toMatch(/Signed\. Project myapp is at trust level "build" until /);
      expect(grants.ids()).toHaveLength(1);
      // WSL was asked twice, for JUNO's own command only: the draft, then the draft's id and the signature's blob.
      expect(calls.map((argv) => argv.slice(PREFIX.length))).toEqual([["draft", "add", "myapp", "--trust", "build"], ["sign", expect.stringMatching(/^d[0-9a-f]{16}$/), expect.stringMatching(/^[A-Za-z0-9+/]+={0,2}$/)]]);
      // Nothing of the key's private half went to WSL, and no signing folder was left behind.
      const privateKey = readFileSync(key, "utf8");
      for (const argv of calls) for (const arg of argv) expect(privateKey.includes(arg) && arg.length > 8).toBe(false);
      expect(existsSync(join(dir, "juno-sign-"))).toBe(false);
    },
    GUARD_MS,
  );

  // proves item 1 and D-271: with the key not in Windows' agent, the script refuses at once, in plain words, never
  // starts ssh-keygen (the stand-in marks it if started, then waits for ever as a passphrase prompt would), and hands
  // nothing back
  it(
    "refuses at once when the agent does not hold the key, starting no ssh-keygen and signing nothing",
    async () => {
      if (!pwshHere()) return;
      const started = join(dir, "keygen.started");
      const prompting = join(dir, "prompting-ssh-keygen");
      writeFileSync(prompting, `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(started)}, "");\nprocess.stdin.resume();\n`);
      chmodSync(prompting, 0o755);
      const result = await script(["add", "myapp", "--trust", "build"], { JUNO_SSH_KEYGEN: prompting });
      expect(result.code).toBe(1);
      expect(result.err).toContain("is not loaded in Windows' OpenSSH agent, so nothing was signed and ssh-keygen was not started");
      expect(result.err).toContain("Part B step 6");
      expect(existsSync(started)).toBe(false);
      expect(calls.map((argv) => argv[PREFIX.length])).toEqual(["draft"]);
      expect(grants.ids()).toEqual([]);
    },
    GUARD_MS,
  );

  // proves item 1: without the operator's yes, the agent is not asked, nothing is signed and nothing is handed back
  it(
    "signs nothing when the operator says no",
    async () => {
      if (!pwshHere()) return;
      expect((await run("ssh-add", ["-q", key], { ...process.env, SSH_AUTH_SOCK: agentSocket })).code).toBe(0);
      const result = await script(["renew", "myapp"], { JUNO_ANSWER: "n" });
      // `renew` of a project that does not exist: the service says so, and the script stops before any question.
      expect(result.code).toBe(1);
      expect(result.err).toContain("did not draft the grant");
      const declined = await script(["add", "myapp", "--trust", "read"], { JUNO_ANSWER: "n" });
      expect(declined.code).toBe(1);
      expect(declined.out).toContain("Nothing was signed and nothing changed.");
      expect(calls.map((argv) => argv[PREFIX.length])).toEqual(["draft", "draft"]);
      expect(grants.ids()).toEqual([]);
    },
    GUARD_MS,
  );
});
