import { GIT } from "../../../test/support/programs.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ParameterRegistry, ParameterStore } from "../../config/src/index.js";
import { ENFORCEMENT_PARAMETERS, GrantStore, type SessionLayer, sshsigSign } from "../../enforcement/src/index.js";
import { TEST_ANCHOR, TEST_OPERATOR_KEY, openTestLayer } from "../../enforcement/test/index.js";
import { fixedCommandRefusal } from "../../mediated/src/index.js";
import { ROUTER_PARAMETERS } from "../../router/src/index.js";
import { type DraftAnswer, SERVICE_PARAMETERS, SHIPPED_TRUST_LEVELS, ServiceApiServer, SessionManager, connectService, layerJournal, readTrustLevels } from "../../service/src/index.js";
import { cleanOrigin, nameRules, nameVerdict } from "../src/project-import.js";
import { runProjectCli } from "../src/project-cli.js";


const runFile = promisify(execFile);
/**
 * Phase 1 Increment 1.12 items 3 and 4 (D-574, D-575): the WSL side of bringing a project in from Windows and sending
 * its commits back, against a real Service API on a test journal and the real git. The Windows side
 * (scripts/windows/juno-app.ps1) is proven under pwsh in packages/runner/test/windows-app.test.ts.
 */

const REGISTRY = new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...SERVICE_PARAMETERS, ...ROUTER_PARAMETERS]);

let dir: string;
let work: string;
let socket: string;
let layer: SessionLayer;
let server: ServiceApiServer;

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await runFile(GIT, ["-c", "user.name=Operator", "-c", "user.email=op@example.com", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" })).stdout;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-import-"));
  work = join(dir, "work");
  mkdirSync(work, { recursive: true });
  mkdirSync(join(dir, "sock"), { mode: 0o700 });
  socket = join(dir, "sock", "api.sock");
  layer = await openTestLayer("hook", { journal: join(dir, "journal"), workspaces: [work], state: [{ what: "the Service API socket", path: socket, kind: "socket" }] });
  const levels = readTrustLevels([{ source: SHIPPED_TRUST_LEVELS, text: readFileSync(SHIPPED_TRUST_LEVELS, "utf8") }]);
  const manager = SessionManager.open({ journal: layerJournal(layer), engines: new (await import("../../engine/src/index.js")).EngineRegistry(), settings: () => ({}), registry: REGISTRY, base: () => [], trust: { levels: () => levels, grants: new GrantStore(TEST_ANCHOR), workspace: work, checkCommand: fixedCommandRefusal } });
  const store = new ParameterStore(REGISTRY, []);
  server = new ServiceApiServer(layer, { manager, parameters: () => store.current });
  await server.listen(socket);
});

afterEach(async () => {
  await server.close();
  await layer.close();
  rmSync(dir, { recursive: true, force: true });
});

type Ran = { readonly code: number; readonly out: string; readonly err: string; readonly bytes: Buffer };

/** `juno project <args>` as the Windows app runs it through wsl.exe, with `input` on standard input. */
async function juno(args: readonly string[], input: Buffer | string = ""): Promise<Ran> {
  let out = "";
  let err = "";
  const stdout = new PassThrough();
  const chunks: Buffer[] = [];
  stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  const code = await runProjectCli([...args, "--api", socket], {
    out: (text) => (out += text),
    err: (text) => (err += text),
    connect: connectService,
    cwd: () => work,
    imports: (project) => ({ workspace: work, stdin: Readable.from([Buffer.from(input)]), stdout, out: (text) => (out += text), err: (text) => (err += text), project, git: GIT }),
  });
  return { code, out, err, bytes: Buffer.concat(chunks) };
}

/** Signs the project's grant, as the operator's Windows Hello does (the test key stands in for it). */
async function sign(name: string, trust = "build"): Promise<void> {
  const client = await connectService(socket);
  try {
    const draft = (await client.request("grants.draft", { name, path: join(work, name), trust }))["result"] as DraftAnswer;
    const signed = await client.request("grants.sign", { draft: draft.draft, signature: sshsigSign(new Uint8Array(Buffer.from(draft.signing_bytes, "base64")), TEST_OPERATOR_KEY) });
    expect(signed["ok"]).toBe(true);
  } finally {
    client.close();
  }
}

/** The operator's repository on Windows: two branches, an untracked .env, an origin with no login. */
async function operatorRepo(): Promise<string> {
  const repo = join(dir, "windows", "myapp");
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
  await git(repo, "remote", "add", "origin", "https://github.com/operator/myapp.git");
  return repo;
}

async function bundleOf(repo: string): Promise<Buffer> {
  const file = join(dir, `bundle-${String(Date.now())}-${String(Math.random()).slice(2)}`);
  await git(repo, "bundle", "create", "-q", file, "HEAD", "--branches", "--tags");
  return readFileSync(file);
}

describe("Increment 1.12 item 3: a project comes in from Windows (D-574)", () => {
  // proves item 3: THE secret rule names .env files and anything named like a secret, and only those
  it("names .env files and anything named like a secret", async () => {
    const rules = nameRules();
    const secretNamed = (path: string): boolean => nameVerdict(path, rules) === "secret";
    for (const path of [".env", "config/.env.local", "deploy/id_rsa", "certs/server.pem", "my-secrets/a.txt", "aws_credentials.json", ".npmrc", "infra/prod.tfvars"]) expect(secretNamed(path), path).toBe(true);
    for (const path of ["src/app.ts", "README.md", "environment.ts", "keyboard.ts", "package.json"]) expect(secretNamed(path), path).toBe(false);
    // Line breaks and separators inside a name do not hide it (PR #121 review round 3), nor a backslash.
    for (const path of ["a\nb.key", "x\u2028y.pem", ".env.\u2029x", "a\rb.key", "id_rsa\u2028", "dir\\c.pem"]) expect(secretNamed(path), JSON.stringify(path)).toBe(true);
    const ran = await juno(["secrets"], "src/app.ts\n.env\nconfig\\.env.prod\nREADME.md\n");
    expect(ran.code).toBe(0);
    expect(JSON.parse(ran.out)).toEqual([".env", "config\\.env.prod"]);
  });

  // proves item 3: an origin address with a login in it never enters WSL; a plain https or git@ one is kept
  it("refuses an origin address that holds a login", () => {
    expect(cleanOrigin("https://github.com/operator/myapp.git")).toBe(true);
    expect(cleanOrigin("git@github.com:operator/myapp.git")).toBe(true);
    expect(cleanOrigin("https://ghp_token@github.com/operator/myapp.git")).toBe(false);
    expect(cleanOrigin("https://operator:secret@github.com/operator/myapp.git")).toBe(false);
    expect(cleanOrigin("https://gitlab.example.com/operator/myapp.git?private_token=x")).toBe(false);
  });

  // proves item 3 (Hello first): nothing of the project arrives before its grant is signed
  it("takes no file in before the project's grant is signed", async () => {
    const repo = await operatorRepo();
    const prepared = await juno(["prepare", "My App"]);
    expect(JSON.parse(prepared.out)).toEqual({ name: "my-app", path: join(work, "my-app") });
    expect(readdirSync(join(work, "my-app"))).toEqual([]);
    expect((await juno(["prepare", "my-app"])).code).toBe(1);
    expect((await juno(["discard", "my-app"])).code).toBe(0);
    expect((await juno(["prepare", "myapp"])).code).toBe(0);
    const client = await connectService(socket);
    await client.request("grants.draft", { name: "myapp", path: join(work, "myapp"), trust: "build" });
    client.close();
    const refused = await juno(["receive", "myapp", "--kind", "git"], await bundleOf(repo));
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/JUNO has no project myapp|grant is not signed/);
    expect(readdirSync(join(work, "myapp"))).toEqual([]);
    // Hello cancelled: the empty folder goes again.
    expect((await juno(["discard", "myapp"])).code).toBe(0);
    expect(existsSync(join(work, "myapp"))).toBe(false);
  });

  // proves item 3: a git repository comes in as a bundle, with every branch and its origin address, and nothing
  // untracked (the .env stays on Windows)
  it("brings a git repository in with every branch and its origin, and no .env", async () => {
    const repo = await operatorRepo();
    expect((await juno(["prepare", "myapp"])).code).toBe(0);
    await sign("myapp");
    const ran = await juno(["receive", "myapp", "--kind", "git", "--origin", "https://github.com/operator/myapp.git"], await bundleOf(repo));
    expect(ran.err).toBe("");
    expect(ran.code).toBe(0);
    const copy = join(work, "myapp");
    expect((await git(copy, "branch", "--format=%(refname:short)")).split("\n").filter(Boolean).sort()).toEqual(["feature", "main"]);
    expect((await git(copy, "remote", "get-url", "origin")).trim()).toBe("https://github.com/operator/myapp.git");
    expect(existsSync(join(copy, "app.js"))).toBe(true);
    expect(existsSync(join(copy, ".env"))).toBe(false);
    // It comes in once only.
    expect((await juno(["receive", "myapp", "--kind", "git"], await bundleOf(repo))).code).toBe(1);
  });

  // proves item 3: a project with a file named like a secret in any commit stays out whole, and says which
  it("keeps nothing of a repository with a secret-named file in its history", async () => {
    const repo = await operatorRepo();
    await git(repo, "checkout", "-q", "feature");
    writeFileSync(join(repo, "id_ed25519"), "not a real key\n");
    await git(repo, "add", "-A");
    await git(repo, "commit", "-q", "-m", "oops");
    await git(repo, "rm", "-q", "id_ed25519");
    await git(repo, "commit", "-q", "-m", "removed");
    await git(repo, "checkout", "-q", "main");
    expect((await juno(["prepare", "myapp"])).code).toBe(0);
    await sign("myapp");
    const ran = await juno(["receive", "myapp", "--kind", "git"], await bundleOf(repo));
    expect(ran.code).toBe(1);
    expect(ran.err).toContain("id_ed25519");
    expect(readdirSync(join(work, "myapp"))).toEqual([]);
  });

  // proves item 3 (PR #121 review round 1): a secret-named file that enters only in a merge commit is named too, and
  // nothing of the project reaches the workspace
  // proves D-596: a bundle carrying a file that no commit reaches (which no check of the history can see) leaves it behind
  it("brings in nothing that the history does not reach", async () => {
    const repo = await operatorRepo();
    writeFileSync(join(dir, "stray"), "a file no commit holds\n");
    const stray = (await git(repo, "hash-object", "-w", join(dir, "stray"))).trim();
    const reached = (await git(repo, "rev-list", "--objects", "--all", "--no-object-names")).trim();
    const packing = runFile(GIT, ["pack-objects", "--stdout", "-q"], { cwd: repo, encoding: "buffer" });
    packing.child.stdin?.end(`${reached}\n${stray}\n`);
    const honest = await bundleOf(repo);
    const whole = Buffer.concat([honest.subarray(0, honest.indexOf("\n\n") + 2), (await packing).stdout]);
    expect((await juno(["prepare", "myapp"])).code).toBe(0);
    await sign("myapp");
    expect((await juno(["receive", "myapp", "--kind", "git"], whole)).code).toBe(0);
    const held = await git(join(work, "myapp"), "cat-file", "--batch-all-objects", "--batch-check=%(objectname)");
    expect(held).toContain((await git(repo, "rev-parse", "HEAD")).trim());
    expect(held).not.toContain(stray);
  });
  it("keeps nothing of a repository whose merge alone adds a secret-named file", async () => {
    const repo = await operatorRepo();
    await git(repo, "merge", "-q", "--no-ff", "--no-commit", "feature");
    writeFileSync(join(repo, "deploy.env"), "TOKEN=not-real\n");
    await git(repo, "add", "deploy.env");
    await git(repo, "commit", "-q", "-m", "merge feature");
    expect((await git(repo, "log", "--all", "--format=", "--name-only")).split("\n")).not.toContain("deploy.env");
    expect((await juno(["prepare", "myapp"])).code).toBe(0);
    await sign("myapp");
    const ran = await juno(["receive", "myapp", "--kind", "git"], await bundleOf(repo));
    expect(ran.code).toBe(1);
    expect(ran.err).toContain("deploy.env");
    expect(readdirSync(join(work, "myapp"))).toEqual([]);
  });

  // proves item 3 (PR #121 review round 2): names git would quote (non-ASCII letters, a quote) are checked as they are
  it("keeps nothing of a repository whose secret-named files have names git quotes", async () => {
    const repo = await operatorRepo();
    mkdirSync(join(repo, "پروژه"));
    writeFileSync(join(repo, "پروژه", ".env"), "TOKEN=not-real\n");
    writeFileSync(join(repo, "کلید.pem"), "not a real key\n");
    writeFileSync(join(repo, 'a"b.key'), "not a real key\n");
    writeFileSync(join(repo, "new\nline.pem"), "not a real key\n");
    writeFileSync(join(repo, "sep\u2028x.key"), "not a real key\n");
    await git(repo, "add", "-A");
    await git(repo, "commit", "-q", "-m", "names");
    expect(await git(repo, "log", "-1", "--format=", "--name-only")).toContain('"');
    expect((await juno(["prepare", "myapp"])).code).toBe(0);
    await sign("myapp");
    const ran = await juno(["receive", "myapp", "--kind", "git"], await bundleOf(repo));
    expect(ran.code).toBe(1);
    for (const name of ["پروژه/.env", "کلید.pem", 'a"b.key', "new\nline.pem", "sep\u2028x.key"]) expect(ran.err).toContain(name);
    expect(readdirSync(join(work, "myapp"))).toEqual([]);
  });

  // proves item 3: a plain folder comes in as its files, with no git history
  it("brings a plain folder in as its files only", async () => {
    const folder = join(dir, "windows", "notes");
    mkdirSync(join(folder, "sub"), { recursive: true });
    writeFileSync(join(folder, "a.md"), "# notes\n");
    writeFileSync(join(folder, "sub", "b.md"), "b\n");
    // The Windows app wraps a plain folder's files in a throwaway repository to carry them (D-574).
    await git(folder, "init", "-q");
    await git(folder, "add", "-A");
    await git(folder, "commit", "-q", "-m", "files");
    const bundle = await bundleOf(folder);
    expect((await juno(["prepare", "notes"])).code).toBe(0);
    await sign("notes", "edit");
    expect((await juno(["receive", "notes", "--kind", "folder"], bundle)).code).toBe(0);
    expect(readFileSync(join(work, "notes", "sub", "b.md"), "utf8")).toBe("b\n");
    expect(existsSync(join(work, "notes", ".git"))).toBe(false);
  });
});

describe("Increment 1.12 item 4: JUNO's commits go back to Windows (D-575)", () => {
  // proves item 4: export writes a bundle of the project's current branch; fetched into the operator's clone as
  // juno/<project>-<date>, it leaves his checked-out branch and his uncommitted work as they were
  it("exports a bundle that lands as a new branch, leaving the operator's branch and work alone", async () => {
    const repo = await operatorRepo();
    expect((await juno(["prepare", "myapp"])).code).toBe(0);
    await sign("myapp");
    expect((await juno(["receive", "myapp", "--kind", "git"], await bundleOf(repo))).code).toBe(0);
    const copy = join(work, "myapp");
    writeFileSync(join(copy, "juno.js"), "made by JUNO\n");
    await git(copy, "add", "-A");
    await git(copy, "commit", "-q", "-m", "JUNO's work");
    // The operator's uncommitted work on Windows meanwhile.
    writeFileSync(join(repo, "app.js"), "console.log('mine, not committed');\n");
    const ran = await juno(["export", "myapp"]);
    expect(ran.code).toBe(0);
    const bundle = join(dir, "back.bundle");
    writeFileSync(bundle, ran.bytes);
    await git(repo, "fetch", "-q", bundle, "HEAD:refs/heads/juno/myapp-2026-12-21");
    expect((await git(repo, "branch", "--show-current")).trim()).toBe("main");
    expect(readFileSync(join(repo, "app.js"), "utf8")).toBe("console.log('mine, not committed');\n");
    expect((await git(repo, "log", "-1", "--format=%s", "juno/myapp-2026-12-21")).trim()).toBe("JUNO's work");
    // A plain folder has no commits to send.
    expect((await juno(["export", "nothing"])).code).toBe(1);
  });
});
