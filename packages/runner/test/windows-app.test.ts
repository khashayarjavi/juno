import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { generateKeyPairSync } from "node:crypto";
import { accessSync, chmodSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { helloFakeKey } from "./windows-hello-fake.js";
import { ParameterRegistry, ParameterStore } from "../../config/src/index.js";
import { ENFORCEMENT_PARAMETERS, GrantStore, type SessionLayer, sshPublicKeyBlob, trustAnchorFromPem } from "../../enforcement/src/index.js";
import { openTestLayer } from "../../enforcement/test/index.js";
import { fixedCommandRefusal } from "../../mediated/src/index.js";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { SERVICE_PARAMETERS, SHIPPED_TRUST_LEVELS, ServiceApiServer, SessionManager, connectService, layerJournal, readTrustLevels } from "../../service/src/index.js";
import { runAppHost } from "../src/app-host.js";
import { runProjectCli } from "../src/project-cli.js";


const runFile = promisify(execFile);
/**
 * Phase 1 Increment 1.12 items 1 to 4 (D-573 to D-577): `scripts/windows/juno-app.ps1`, the app behind the JUNO
 * shortcut, under PowerShell (pwsh) with Windows' pieces stood in for (D-579):
 *   - wsl.exe: a stand-in that checks it is asked for JUNO's own command as juno-runner in /srv/juno-work, and hands the
 *     rest of its arguments, and its standard input byte for byte, to the real WSL side (`runProjectCli`, `runAppHost`)
 *     against a real Service API on a test journal; its standard output comes back byte for byte;
 *   - Windows Hello: an RSA key in .NET's XML form (JUNO_HELLO_FAKE), used only through the script's Hello functions, whose
 *     public half is the service's trust anchor, so the SSHSIG signature the script builds is verified by the service;
 *   - the device method (D-585): JUNO's approval process (juno-approve.ps1) itself, with an RSA key in the same form
 *     (JUNO_DEVICE_FAKE) and a named answer for Windows' own question; its public half joins the trust anchor;
 *   - the folder picker, the trust-level window and the yes/no: a file of answers (JUNO_UI_SCRIPT), every window's
 *     words logged (JUNO_UI_LOG);
 *   - git on Windows: the real git, on the operator's repository in a test folder.
 * CI provides pwsh and requires it (JUNO_PWSH_REQUIRED=1 in the verify job).
 *
 * Hang guard (D-471): the longest test starts pwsh once (measured cold: 0.9 s here; about 4 s at half a CPU on the
 * slow-disk shape, D-469), runs git about 12 times (under 30 ms each here, 0.4 s in all) and the WSL side about 10 times
 * (under 100 ms each, through the stand-in node, about 60 ms to start each): about 6 s of work here, × 3 on the slowest
 * supported machine is 18 s, × about 3 for a busy runner, rounded to 60 s.
 */
const GUARD_MS = 60_000;

const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]);
const SCRIPT = new URL("../../../scripts/windows/juno-app.ps1", import.meta.url).pathname;
const PREFIX = ["-d", "Ubuntu-24.04", "-u", "juno-runner", "--cd", "/srv/juno-work", "--exec", "/usr/local/bin/juno"];
const GIT = "/usr/bin/git";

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

function pwshHere(): boolean {
  if (REQUIRED) expect(PWSH, "JUNO_PWSH_REQUIRED=1 but no pwsh: set JUNO_PWSH or put pwsh on the PATH").not.toBeNull();
  if (PWSH === null) console.log("windows-app: no pwsh on this machine; CI runs these tests (JUNO_PWSH_REQUIRED=1)");
  return PWSH !== null;
}

type Run = { readonly code: number | null; readonly out: string; readonly err: string };
function run(program: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<Run> {
  return new Promise((resolve) => {
    execFile(program, [...args], { env }, (error, out, err) => resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, out: String(out), err: String(err) }));
  });
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await runFile(GIT, ["-c", "user.name=Operator", "-c", "user.email=op@example.com", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" })).stdout;
}

let dir: string;
let work: string;
let layer: SessionLayer;
let server: ServiceApiServer;
let grants: GrantStore;
let socket: string;
let wslServer: Server;
/** Every wsl.exe call: its arguments after JUNO's prefix, and the bytes it was given. */
let calls: { argv: string[]; stdin: Buffer }[];
let helloSecret: string;
let deviceSecret: string;
let env: NodeJS.ProcessEnv;
/** The trust anchor's key lines, the current one last, as `juno install` keeps them (D-586). */
let anchorLines: string[];
/** What the stand-in answers for `juno up`, `juno doctor --problems` and `juno app open` (the parts not under test here). */
let machine: { up: number; problems: string; opens: number; requestOnOpen: (Record<string, string> | null)[] };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-windows-app-"));
  work = join(dir, "work");
  mkdirSync(work, { recursive: true });
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  mkdirSync(join(dir, "runner-config"), { recursive: true });
  // Windows Hello's key, standing in: its public half is the service's trust anchor.
  const hello = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const fake = helloFakeKey(hello.privateKey);
  helloSecret = fake.secret;
  writeFileSync(join(dir, "hello.xml"), fake.xml, { mode: 0o600 });
  socket = join(dir, "sock", "api.sock");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the Service API socket", path: socket, kind: "socket" }] });
  const device = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const deviceFake = helloFakeKey(device.privateKey);
  deviceSecret = deviceFake.secret;
  writeFileSync(join(dir, "device.xml"), deviceFake.xml, { mode: 0o600 });
  anchorLines = [`ssh-rsa ${sshPublicKeyBlob(device.publicKey).toString("base64")} JUNO device key`, `ssh-rsa ${sshPublicKeyBlob(hello.publicKey).toString("base64")} JUNO Windows Hello`];
  grants = new GrantStore(trustAnchorFromPem(anchorLines.join("\n")));
  const levels = readTrustLevels([{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }]);
  const manager = SessionManager.open({ journal: layerJournal(layer), engines: new (await import("../../engine/src/index.js")).EngineRegistry(), settings: () => ({}), registry: REGISTRY, base: () => [], trust: { levels: () => levels, grants, workspace: work, checkCommand: fixedCommandRefusal, get anchorText() { return anchorLines.join("\n"); } } });
  const store = new ParameterStore(REGISTRY, []);
  server = new ServiceApiServer(layer, { manager, parameters: () => store.current });
  await server.listen(socket);
  machine = { up: 0, problems: "[]", opens: 0, requestOnOpen: [] };
  calls = [];
  const requestFile = join(dir, "runner-config", "app-request.json");
  const wslSocket = join(dir, "wsl.sock");
  wslServer = createServer({ allowHalfOpen: true }, (connection) => {
    const chunks: Buffer[] = [];
    connection.on("data", (chunk: Buffer) => chunks.push(chunk));
    connection.on("end", () => {
      const asked = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { argv: string[]; stdin: string };
      const stdin = Buffer.from(asked.stdin, "base64");
      const answer = (out: Buffer | string, err: string, code: number): void => {
        connection.end(JSON.stringify({ out: Buffer.from(out).toString("base64"), err, code }));
      };
      if (JSON.stringify(asked.argv.slice(0, PREFIX.length)) !== JSON.stringify(PREFIX)) return answer("", `not JUNO's command as juno-runner: ${JSON.stringify(asked.argv)}`, 99);
      const argv = asked.argv.slice(PREFIX.length);
      calls.push({ argv, stdin });
      if (argv[0] === "up") return answer("", "", machine.up);
      if (argv[0] === "doctor") return answer(`${machine.problems}\n`, "", machine.problems === "[]" ? 0 : 1);
      if (argv[0] === "app" && argv[1] === "open") {
        machine.opens += 1;
        const request = machine.requestOnOpen.shift() ?? null;
        if (request !== null) writeFileSync(requestFile, JSON.stringify(request));
        return answer("", "", 0);
      }
      let out = "";
      let err = "";
      const bytes: Buffer[] = [];
      const stdout = new PassThrough();
      stdout.on("data", (chunk: Buffer) => bytes.push(chunk));
      const done = (code: number): void => answer(Buffer.concat([Buffer.from(out), ...bytes]), err, code);
      if (argv[0] === "app") {
        void runAppHost(argv.slice(1), { requestFile, lastFile: join(dir, "runner-config", "last"), out: (t) => (out += t), err: (t) => (err += t), openApp: () => Promise.resolve(0) }).then(done);
        return;
      }
      if (argv[0] !== "project") return answer("", `unexpected ${argv.join(" ")}`, 98);
      void runProjectCli([...argv.slice(1), "--api", socket], {
        out: (t) => (out += t),
        err: (t) => (err += t),
        connect: connectService,
        cwd: () => work,
        imports: (project) => ({ workspace: work, stdin: Readable.from([stdin]), stdout, out: (t) => (out += t), err: (t) => (err += t), project, git: GIT }),
      }).then(done);
    });
  });
  await new Promise<void>((resolve) => wslServer.listen(wslSocket, resolve));
  const wsl = join(dir, "wsl");
  writeFileSync(
    wsl,
    `#!${process.execPath}\nconst chunks = [];\nprocess.stdin.on("data", (d) => chunks.push(d));\nprocess.stdin.on("end", () => {\n  const c = require("node:net").connect(${JSON.stringify(wslSocket)});\n  const back = [];\n  c.on("data", (d) => back.push(d));\n  c.on("end", () => { const a = JSON.parse(Buffer.concat(back).toString()); process.stdout.write(Buffer.from(a.out, "base64")); process.stderr.write(a.err); process.exitCode = a.code; });\n  c.end(JSON.stringify({ argv: process.argv.slice(2), stdin: Buffer.concat(chunks).toString("base64") }));\n});\n`,
  );
  chmodSync(wsl, 0o755);
  env = { PATH: process.env["PATH"], HOME: join(dir, "profile"), TMPDIR: dir, JUNO_WSL: wsl, JUNO_GIT: GIT, JUNO_HELLO_FAKE: join(dir, "hello.xml"), JUNO_HELLO_FAKE_LOG: join(dir, "hello.log"), JUNO_DEVICE_FAKE: join(dir, "device.xml"), JUNO_DEVICE_FAKE_LOG: join(dir, "device.log"), JUNO_POWERSHELL: PWSH ?? "pwsh", JUNO_UI_LOG: join(dir, "ui.log"), JUNO_STATE_DIR: join(dir, "state"), JUNO_TODAY: "2026-12-21", GIT_CONFIG_GLOBAL: join(dir, "gitconfig"), DOTNET_CLI_TELEMETRY_OPTOUT: "1", POWERSHELL_TELEMETRY_OPTOUT: "1" };
  writeFileSync(join(dir, "gitconfig"), "[user]\n\tname = Operator\n\temail = op@example.com\n[init]\n\tdefaultBranch = main\n");
});

afterEach(async () => {
  await new Promise<void>((resolve) => wslServer.close(() => resolve()));
  await server.close();
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

function app(args: readonly string[], answers: Record<string, unknown>, extra: NodeJS.ProcessEnv = {}): Promise<Run> {
  writeFileSync(join(dir, "answers.json"), JSON.stringify(answers));
  return run(PWSH ?? "pwsh", ["-NoProfile", "-NonInteractive", "-File", SCRIPT, ...args], { ...env, JUNO_UI_SCRIPT: join(dir, "answers.json"), ...extra });
}

const ui = (): string => (existsSync(join(dir, "ui.log")) ? readFileSync(join(dir, "ui.log"), "utf8") : "");
const gestures = (): string[] => (existsSync(join(dir, "hello.log")) ? readFileSync(join(dir, "hello.log"), "utf8").split("\n").filter(Boolean) : []);

/** The operator's repository on Windows: two branches, an untracked .env, an origin holding a login. */
async function operatorRepo(): Promise<string> {
  const repo = join(dir, "windows", "MyApp");
  mkdirSync(repo, { recursive: true });
  await git(repo, "init", "-q");
  writeFileSync(join(repo, "app.js"), "console.log(1);\n");
  await git(repo, "add", "-A");
  await git(repo, "commit", "-q", "-m", "first");
  await git(repo, "checkout", "-q", "-b", "feature");
  writeFileSync(join(repo, "feature.js"), "f();\n");
  await git(repo, "add", "-A");
  await git(repo, "commit", "-q", "-m", "feature");
  await git(repo, "checkout", "-q", "main");
  writeFileSync(join(repo, ".env"), "API_KEY=not-a-real-one\n");
  await git(repo, "remote", "add", "origin", "https://ghp_notreal@github.com/operator/myapp.git");
  return repo;
}

/** Nothing of either private key, and no login, crossed into WSL. */
function nothingSecretCrossed(): void {
  for (const call of calls) {
    const text = `${call.argv.join(" ")} ${call.stdin.toString("latin1")}`;
    for (const secret of [helloSecret, deviceSecret]) expect(text.includes(secret.slice(0, 40))).toBe(false);
    expect(text.includes("ghp_notreal")).toBe(false);
    expect(text.includes("API_KEY=not-a-real-one")).toBe(false);
  }
}

describe("Increment 1.12 items 2 and 3: Add project from the app, with Windows Hello (D-573, D-574)", () => {
  // proves items 2 and 3: folder picker, the levels in plain words, Hello; then the repository comes in as a bundle
  // with every branch and its origin without the login; the .env stays on Windows and he is told; the Hello key's
  // signature, built by the script, is verified by the service; nothing secret crosses into WSL
  it(
    "adds a git repository after Windows Hello, leaving out the .env and the login",
    async () => {
      if (!pwshHere()) return;
      const repo = await operatorRepo();
      const result = await app(["add"], { folder: repo, trust: "build", approve: true });
      expect(result.err).toBe("");
      expect(result.code).toBe(0);
      expect(ui()).toMatch(/^level: build: /m);
      expect(ui()).toContain("Approve with Windows Hello?");
      expect(ui()).toMatch(/info: JUNO: project added \| Project myapp is in JUNO, at trust level "build"\./);
      expect(ui()).toContain("named like a secret (they stay only on Windows):\n  .env");
      expect(gestures()).toEqual(["sign:ok"]);
      expect(grants.ids()).toHaveLength(1);
      const copy = join(work, "myapp");
      expect((await git(copy, "branch", "--format=%(refname:short)")).split("\n").filter(Boolean).sort()).toEqual(["feature", "main"]);
      expect((await git(copy, "remote", "get-url", "origin")).trim()).toBe("https://github.com/operator/myapp.git");
      expect(existsSync(join(copy, ".env"))).toBe(false);
      nothingSecretCrossed();
      // The order: the grant is signed before any file arrives.
      const order = calls.map((call) => call.argv.slice(0, 2).join(" "));
      expect(order.indexOf("project sign")).toBeLessThan(order.indexOf("project receive"));
      expect(JSON.parse(readFileSync(join(dir, "state", "projects.json"), "utf8"))).toEqual({ myapp: { windows: repo, kind: "git" } });
    },
    GUARD_MS,
  );

  // proves item 2: without his Hello gesture nothing is approved, nothing comes in, and the empty folder goes again
  it(
    "approves nothing and brings nothing in when Windows Hello is cancelled",
    async () => {
      if (!pwshHere()) return;
      const repo = await operatorRepo();
      const result = await app(["add"], { folder: repo, trust: "build", approve: true }, { JUNO_HELLO_FAKE_ANSWER: "cancel" });
      expect(result.code).toBe(0);
      expect(gestures()).toEqual(["sign:cancel"]);
      expect(ui()).toContain("Windows Hello was cancelled, so nothing was approved and nothing changed.");
      expect(grants.ids()).toEqual([]);
      expect(readdirSync(work)).toEqual([]);
      expect(calls.some((call) => call.argv[1] === "receive" || call.argv[1] === "sign")).toBe(false);
    },
    GUARD_MS,
  );

  // proves item 3: a repository with a secret-named file anywhere in its history is not brought in, and he is told
  it(
    "does not bring in a repository with a secret-named file in its history",
    async () => {
      if (!pwshHere()) return;
      const repo = await operatorRepo();
      writeFileSync(join(repo, "prod.pem"), "not a real key\n");
      await git(repo, "add", "prod.pem");
      await git(repo, "commit", "-q", "-m", "oops");
      const result = await app(["add"], { folder: repo, trust: "build", approve: true });
      expect(result.code).toBe(0);
      expect(ui()).toContain("problem: JUNO did not add this project | Files named like a secret are in this repository's history");
      expect(ui()).toContain("prod.pem");
      expect(gestures()).toEqual([]);
      expect(readdirSync(work)).toEqual([]);
      // A secret-named file added only in a merge commit is named too (PR #121 review round 1).
      await git(repo, "rm", "-q", "--cached", "prod.pem");
      const clean = join(dir, "windows", "Merged");
      await git(dir, "clone", "-q", repo, clean);
      await git(clean, "checkout", "-q", "main");
      await git(clean, "reset", "-q", "--hard", "HEAD~1");
      await git(clean, "merge", "-q", "--no-ff", "--no-commit", "origin/feature");
      writeFileSync(join(clean, "deploy.env"), "TOKEN=not-real\n");
      await git(clean, "add", "deploy.env");
      await git(clean, "commit", "-q", "-m", "merge feature");
      await git(clean, "remote", "remove", "origin");
      expect((await app(["add"], { folder: clean, trust: "build", approve: true })).code).toBe(0);
      expect(ui()).toContain("deploy.env");
      expect(gestures()).toEqual([]);
      expect(readdirSync(work)).toEqual([]);
      // Names git would quote are checked as they are (PR #121 review round 2).
      const named = join(dir, "windows", "Named");
      mkdirSync(join(named, "پروژه"), { recursive: true });
      await git(named, "init", "-q");
      writeFileSync(join(named, "app.js"), "x();\n");
      writeFileSync(join(named, "پروژه", ".env"), "TOKEN=not-real\n");
      await git(named, "add", "-A");
      await git(named, "commit", "-q", "-m", "names");
      expect((await app(["add"], { folder: named, trust: "build", approve: true })).code).toBe(0);
      expect(ui()).toContain("پروژه/.env");
      expect(gestures()).toEqual([]);
      expect(readdirSync(work)).toEqual([]);
    },
    GUARD_MS,
  );

  // proves item 3: a plain folder comes in as its files, without those named like a secret
  it(
    "adds a plain folder by copying its files, leaving out secret-named ones",
    async () => {
      if (!pwshHere()) return;
      const folder = join(dir, "windows", "Notes 2026");
      mkdirSync(join(folder, "sub"), { recursive: true });
      writeFileSync(join(folder, "a.md"), "# notes\n");
      writeFileSync(join(folder, "sub", "b.md"), "b\n");
      writeFileSync(join(folder, ".env.local"), "TOKEN=x\n");
      writeFileSync(join(folder, "sub", "my-secrets.txt"), "x\n");
      const result = await app(["add"], { folder, trust: "edit", approve: true });
      expect(result.err).toBe("");
      expect(result.code).toBe(0);
      const copy = join(work, "notes-2026");
      expect(readFileSync(join(copy, "sub", "b.md"), "utf8")).toBe("b\n");
      expect(existsSync(join(copy, ".git"))).toBe(false);
      expect(existsSync(join(copy, ".env.local"))).toBe(false);
      expect(existsSync(join(copy, "sub", "my-secrets.txt"))).toBe(false);
      expect(ui()).toContain(".env.local");
      expect(ui()).toContain("sub/my-secrets.txt");
    },
    GUARD_MS,
  );
});

describe("The ruling of 2026-12-22: the device method, without Windows Hello (D-585, D-586)", () => {
  const device = (): string[] => (existsSync(join(dir, "device.log")) ? readFileSync(join(dir, "device.log"), "utf8").split("\n").filter(Boolean) : []);
  const noHello = { JUNO_HELLO_FAKE_ANSWER: "missing" };
  const methods = async (): Promise<unknown[]> => {
    const client = await connectService(socket);
    try {
      return ((await client.request("projects.list"))["result"] as { grant: { method: unknown } | null }[]).map((project) => project.grant?.method);
    } finally {
      client.close();
    }
  };
  beforeEach(() => {
    anchorLines.reverse();
  });

  // proves items 2 and 3: a project is added with the device method: JUNO's window names the project, the action and
  // the grant's plain words; the key signs after Windows' own question; the service verifies and records the method;
  // and switching to Windows Hello leaves the device key's grant valid
  it(
    "adds a project, records the method, and keeps its grant after a switch",
    async () => {
      if (!pwshHere()) return;
      const repo = await operatorRepo();
      const result = await app(["add"], { folder: repo, trust: "build", approve: true }, noHello);
      expect(result.err).toBe("");
      expect(result.code).toBe(0);
      const shown = ui().split("\n").find((line) => line.startsWith("approve: ")) ?? "";
      expect(shown).toContain(`Project: myapp | Action: Add ${repo} to JUNO | Trust level: build | `);
      expect(shown).toContain('Trust level "build" for the folder');
      expect(ui()).toMatch(/info: JUNO: project added \| Project myapp is in JUNO/);
      expect(ui()).not.toContain("Windows Hello");
      expect(device()).toEqual(["sign:ok"]);
      expect(gestures()).toEqual([]);
      expect(await methods()).toEqual(["device"]);
      expect(existsSync(join(work, "myapp", "app.js"))).toBe(true);
      nothingSecretCrossed();

      const signed = grants.ids();
      anchorLines.reverse();
      expect(grants.get(signed[0] ?? "")?.revoked_at).toBeNull();
      expect(await methods()).toEqual(["device"]);
      expect((await app(["renew", "myapp"], { approve: true })).code).toBe(0);
      expect(gestures()).toEqual(["sign:ok"]);
      expect(await methods()).toEqual(["hello"]);
    },
    2 * GUARD_MS,
  );

  // proves item 2: Cancel in JUNO's window signs nothing, and the key is not even asked for; and a no in Windows' own
  // window signs nothing; either way nothing comes in and the empty folder goes again
  it(
    "signs nothing on Cancel, in JUNO's window or in Windows' own",
    async () => {
      if (!pwshHere()) return;
      const repo = await operatorRepo();
      expect((await app(["add"], { folder: repo, trust: "build", approve: false }, noHello)).code).toBe(0);
      expect(ui()).toMatch(/^approve: /m);
      expect(device()).toEqual([]);
      expect((await app(["add"], { folder: repo, trust: "build", approve: true }, { ...noHello, JUNO_DEVICE_FAKE_ANSWER: "cancel" })).code).toBe(0);
      expect(device()).toEqual(["sign:cancel"]);
      expect(ui()).toContain("You did not allow it in Windows' window, so nothing was approved and nothing changed.");
      expect(grants.ids()).toEqual([]);
      expect(readdirSync(work)).toEqual([]);
      expect(calls.some((call) => call.argv[1] === "receive" || call.argv[1] === "sign")).toBe(false);
    },
    2 * GUARD_MS,
  );
});

describe("Increment 1.12 items 3 and 4: renew, change trust, and send back, from the app (D-574, D-575)", () => {
  // proves items 3 and 4: renew and a new trust level are approved with Hello; send back puts JUNO's commits on a new
  // branch juno/<project>-<date> in his Windows clone, his branch and uncommitted work untouched, and says where
  it(
    "renews, changes the trust level, and sends JUNO's commits back as a new branch",
    async () => {
      if (!pwshHere()) return;
      const repo = await operatorRepo();
      expect((await app(["add"], { folder: repo, trust: "edit", approve: true })).code).toBe(0);
      expect((await app(["renew", "myapp"], { approve: true })).code).toBe(0);
      expect((await app(["trust", "myapp", "build"], { approve: true })).code).toBe(0);
      expect(ui()).toContain('Done: project myapp is at trust level "build".');
      expect(gestures()).toEqual(["sign:ok", "sign:ok", "sign:ok"]);
      // JUNO's work in WSL; the operator's own, uncommitted, on Windows.
      const copy = join(work, "myapp");
      writeFileSync(join(copy, "juno.js"), "by JUNO\n");
      await git(copy, "add", "-A");
      await git(copy, "commit", "-q", "-m", "JUNO's work");
      writeFileSync(join(repo, "app.js"), "mine, not committed\n");
      expect((await app(["send-back", "myapp"], {})).code).toBe(0);
      expect((await app(["send-back", "myapp"], {})).code).toBe(0);
      expect((await git(repo, "branch", "--show-current")).trim()).toBe("main");
      expect(readFileSync(join(repo, "app.js"), "utf8")).toBe("mine, not committed\n");
      expect((await git(repo, "log", "-1", "--format=%s", "juno/myapp-2026-12-21")).trim()).toBe("JUNO's work");
      expect((await git(repo, "log", "-1", "--format=%s", "juno/myapp-2026-12-21-2")).trim()).toBe("JUNO's work");
      expect(ui()).toContain(`JUNO's commits are in ${repo}, on the new branch juno/myapp-2026-12-21.`);
      expect(ui()).toContain("Your branch (main) and your uncommitted work were not touched.");
    },
    GUARD_MS,
  );
});

describe("Increment 1.12 item 1: one click opens JUNO (D-577)", () => {
  // proves item 1: the shortcut starts JUNO in a progress window, shows only problems with what to do, opens the app,
  // does what the app hands to Windows (here /renew), and opens the app again on that project
  it(
    "starts JUNO, shows only problems, opens the app and does what it hands over",
    async () => {
      if (!pwshHere()) return;
      const repo = await operatorRepo();
      expect((await app(["add"], { folder: repo, trust: "edit", approve: true })).code).toBe(0);
      rmSync(join(dir, "ui.log"));
      calls = [];
      machine.problems = JSON.stringify([{ check: "Your provider keys", problem: "groq: the key was refused", fix: "add a new key" }]);
      machine.requestOnOpen = [{ action: "renew", project: "myapp" }, { action: "projects" }, null];
      const result = await app([], { approve: true });
      expect(result.err).toBe("");
      expect(result.code).toBe(0);
      const log = ui();
      expect(log).toMatch(/^progress: Starting JUNO\.\.\.$/m);
      expect(log).toMatch(/^progress: Checking JUNO\.\.\.$/m);
      expect(log).toContain("problem: JUNO: something needs your attention | JUNO opens anyway.");
      expect(log).toContain("- Your provider keys: groq: the key was refused.\n  What to do: add a new key.");
      // /renew, then back on the project, then /projects: the list.
      expect(log.match(/^app: .* app open.*$/gm)?.map((line) => line.replace(/^.* app open/, "open"))).toEqual(["open", "open --project myapp", "open --list"]);
      expect(machine.opens).toBe(3);
      expect(calls.map((call) => call.argv.slice(0, 2).join(" "))).toEqual(["up", "doctor --problems", "app open", "app request", "project draft", "project sign", "app open", "app request", "app open", "app request"]);
    },
    GUARD_MS,
  );

  // proves item 1: with nothing wrong, no window but the app is shown; when JUNO does not start, he is told what to do
  it(
    "shows nothing when all is well, and says what to do when JUNO does not start",
    async () => {
      if (!pwshHere()) return;
      expect((await app([], {})).code).toBe(0);
      expect(ui()).not.toMatch(/^problem:/m);
      rmSync(join(dir, "ui.log"));
      machine.up = 1;
      expect((await app([], {})).code).toBe(1);
      expect(ui()).toContain("problem: JUNO did not start");
      expect(ui()).toContain("What to do:");
      expect(ui()).not.toMatch(/^app:/m);
    },
    GUARD_MS,
  );
});
