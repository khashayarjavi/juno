import { execFile } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sshPublicKeyBlob, sshsigVerify, trustAnchorFromPem } from "../../enforcement/src/index.js";
import { pwshHere, runPwsh } from "./pwsh.js";
import { helloFakeKey } from "./windows-hello-fake.js";

/**
 * The Windows scripts of a JUNO installed for one person, under pwsh: `juno-move.ps1`, which takes over from an earlier
 * JUNO inside WSL (Phase 3A Increment 3A.7 item 5; D-575, D-597, D-736), and `juno-own-approve.ps1`, the approval key
 * Windows holds (D-733). git is the real one, on a real repository; wsl.exe is a stand-in that checks how it was asked and
 * answers `juno project export` with a bundle; the keys are RSA keys in files. The same approver on a real Windows, with
 * Windows' own key store and windows, is CI's verify-windows job; the real earlier JUNO is scripts/rootless/upgrade-check.sh.
 *
 * Hang guard (D-471): the longest test starts pwsh twice (cold 0.9 s here, about 4 s at half a CPU, D-469) and git about
 * 50 times (under 30 ms each): about 4 s here, x 3 for the slowest supported machine, x 3 for a busy runner, is 36 s,
 * rounded to 60 s.
 */
const GUARD_MS = 60_000;
const runFile = promisify(execFile);
const script = (name: string): string => fileURLToPath(new URL(`../../../scripts/windows/${name}`, import.meta.url));

let dir: string;
let repo: string;
let copy: string;
let env: Record<string, string>;

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await runFile("git", ["-c", "user.name=JUNO", "-c", "user.email=juno@example.com", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" })).stdout;
}
const commit = async (where: string, path: string, text: string, words: string): Promise<void> => {
  mkdirSync(join(where, path, ".."), { recursive: true });
  writeFileSync(join(where, path), text);
  await git(where, "add", "-A");
  await git(where, "commit", "-q", "-m", words);
};
/** What the earlier JUNO's `project export shop` answers: a bundle of its copy as it is now. */
const exported = (): Promise<string> => git(copy, "bundle", "create", join(dir, "back.bundle"), "HEAD");
const cameFrom = (project: Record<string, unknown>): void => writeFileSync(join(dir, "state", "projects.json"), JSON.stringify({ shop: { kind: "git", windows: repo, ...project } }));

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-windows-move-"));
  [repo, copy] = [join(dir, "\u0641\u0631\u0648\u0634\u06af\u0627\u0647", "my shop"), join(dir, "copy")];
  for (const folder of [repo, join(dir, "state")]) mkdirSync(folder, { recursive: true });
  await git(repo, "init", "-q");
  await commit(repo, "app.js", "one();\n", "first");
  const wsl = join(dir, "wsl");
  writeFileSync(wsl, `#!${process.execPath}\nconst fs = require("node:fs");\nconst asked = process.argv.slice(2).join(" ");\nif (asked !== "-d Ubuntu-24.04 -u juno-runner --cd /srv/juno-work --exec /usr/local/bin/juno project export shop") { process.stderr.write("asked: " + asked); process.exit(9); }\nprocess.stdout.write(fs.readFileSync(${JSON.stringify(join(dir, "back.bundle"))}));\n`);
  chmodSync(wsl, 0o755);
  env = { HOME: dir, TMPDIR: dir, JUNO_WSL: wsl, JUNO_STATE_DIR: join(dir, "state"), JUNO_TODAY: "2026-12-21" };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const send = async (): Promise<{ status: string; text: string }> => {
  const ran = await runPwsh([script("juno-move.ps1"), "send", "shop"], env);
  expect([ran.code, ran.err]).toEqual([0, ""]);
  return JSON.parse(ran.out) as { status: string; text: string };
};

describe("D-736: an earlier JUNO's commits go back to the Windows folder their project came from", () => {
  // proves D-575: JUNO's commits arrive on a new branch, a second time on another one; his branch and uncommitted work stay
  it("sends the commits back on a new branch, and touches nothing of his", { timeout: GUARD_MS }, async () => {
    if (!pwshHere("windows-move")) return;
    await git(dir, "clone", "-q", repo, copy);
    await commit(copy, "juno.js", "two();\n", "\u06a9\u0627\u0631 JUNO");
    await exported();
    cameFrom({});
    writeFileSync(join(repo, "app.js"), "his, not committed\n");
    const before = await git(repo, "rev-parse", "HEAD");
    expect(await send()).toEqual({ status: "done", text: expect.stringContaining("on the new branch juno/shop-2026-12-21.") as unknown });
    expect((await send()).text).toContain("juno/shop-2026-12-21-2.");
    expect(await git(repo, "log", "-1", "--format=%s", "juno/shop-2026-12-21")).toBe("\u06a9\u0627\u0631 JUNO\n");
    expect([await git(repo, "rev-parse", "HEAD"), await git(repo, "branch", "--show-current")]).toEqual([before, "main\n"]);
    expect(readFileSync(join(repo, "app.js"), "utf8")).toBe("his, not committed\n");
  });

  // proves D-597: for a project that came in without its history and without its secrets, JUNO's commits, words, authors
  // and merges kept, go on top of his own commit, with the files left out as they were
  it("puts the commits of a copy without history on top of his own", { timeout: GUARD_MS }, async () => {
    if (!pwshHere("windows-move")) return;
    await commit(repo, "\u06a9\u0644\u06cc\u062f/prod.pem", "not a real key\n", "a secret");
    const base = (await git(repo, "rev-parse", "HEAD")).trim();
    const [mode, , oid] = (await git(repo, "ls-tree", "-r", "-z", "HEAD", "\u06a9\u0644\u06cc\u062f/prod.pem")).split(/[ \t]/);
    mkdirSync(copy);
    await git(copy, "init", "-q");
    await commit(copy, "app.js", "one();\n", "the files as they came in");
    const start = (await git(copy, "rev-parse", "HEAD")).trim();
    await commit(copy, "juno.js", "two();\n", "\u06a9\u0627\u0631 JUNO\n\nSecond paragraph.");
    await git(copy, "checkout", "-q", "-b", "side", start);
    await commit(copy, "side.js", "three();\n", "side");
    await git(copy, "checkout", "-q", "main");
    await git(copy, "merge", "-q", "--no-ff", "-m", "merge", "side");
    await exported();
    cameFrom({ base, start, left_out: [{ mode, oid, path: "\u06a9\u0644\u06cc\u062f/prod.pem" }] });
    expect((await send()).status).toBe("done");
    const branch = "juno/shop-2026-12-21";
    expect((await git(repo, "rev-list", "--count", `${base}..${branch}`)).trim()).toBe("3");
    expect((await git(repo, "log", "-1", "--format=%B", `${branch}^1`)).trim()).toBe("\u06a9\u0627\u0631 JUNO\n\nSecond paragraph.");
    expect(await git(repo, "log", "-1", "--format=%an %aI", `${branch}^1`)).toBe(await git(copy, "log", "-1", "--format=%an %aI", "main^1"));
    expect((await git(repo, "diff", "--name-status", base, branch)).trim()).toBe("A\tjuno.js\nA\tside.js");
    await git(repo, "fsck", "--strict");
  });

  // proves item 5: what cannot go back is said, in words, and never lost in silence
  it("says why when there is nowhere to send them", { timeout: GUARD_MS }, async () => {
    if (!pwshHere("windows-move")) return;
    writeFileSync(join(dir, "state", "projects.json"), "{}");
    expect(await send()).toEqual({ status: "problem", text: expect.stringContaining("did not come from a git repository") as unknown });
    cameFrom({ windows: join(dir, "gone") });
    expect(await send()).toEqual({ status: "problem", text: expect.stringContaining("is no longer there") as unknown });
  });
});

describe("D-742: the JUNO Setup of an earlier JUNO, once the new JUNO is on GitHub", () => {
  // proves D-742: that Setup moves its folder to the latest JUNO and starts juno-setup.ps1 there; the folder is put back,
  // with the app his shortcut opens, and a window says how the new JUNO is set up. The real one is upgrade-check.sh's
  it("puts the earlier JUNO's folder back and says how to get the new one", { timeout: GUARD_MS }, async () => {
    if (!pwshHere("windows-move")) return;
    const said = join(dir, "said.txt");
    const windows = join(repo, "scripts", "windows");
    await commit(repo, "scripts/windows/juno-app.ps1", "exit 0\n", "the earlier JUNO's app");
    await commit(repo, "scripts/windows/juno-lib.ps1", `function Show-Info([string]$title, [string]$text) { [IO.File]::WriteAllText('${said}', $text) }\n`, "its windows");
    const earlier = (await git(repo, "rev-parse", "HEAD")).trim();
    await git(repo, "rm", "-q", "scripts/windows/juno-app.ps1");
    writeFileSync(join(windows, "juno-lib.ps1"), readFileSync(script("juno-lib.ps1")));
    writeFileSync(join(windows, "juno-setup.ps1"), readFileSync(script("juno-setup.ps1")));
    const guide = readFileSync(fileURLToPath(new URL("../../../docs/using-juno.md", import.meta.url)), "utf8");
    await commit(repo, "docs/using-juno.md", guide, "the new JUNO");
    const latest = (await git(repo, "rev-parse", "HEAD")).trim();
    await git(repo, "checkout", "-q", "--detach", earlier);
    await git(repo, "checkout", "-q", "--detach", latest);
    const ran = await runPwsh([join(windows, "juno-setup.ps1"), "--updated"], env);
    expect([ran.code, ran.err]).toEqual([0, ""]);
    expect((await git(repo, "rev-parse", "HEAD")).trim()).toBe(earlier);
    expect(readFileSync(join(windows, "juno-app.ps1"), "utf8")).toBe("exit 0\n");
    expect(readFileSync(said, "utf8")).toMatch(/There is a new JUNO[^]*juno-setup\.cmd[^]*works as before/);
  });
});

describe("D-733: the approval key Windows holds", () => {
  // proves D-573, D-584, D-585 for one person's JUNO: Windows Hello where the PC has it, else the device key; what it signs
  // JUNO's service accepts; a no signs nothing; the key's private half is never printed
  it("gives the key's public line and signs with it", { timeout: GUARD_MS }, async () => {
    if (!pwshHere("windows-move")) return;
    const grant = join(dir, "grant");
    writeFileSync(grant, "the grant");
    for (const method of ["hello", "device"] as const) {
      const key = generateKeyPairSync("rsa", { modulusLength: 2048 });
      const fake = helloFakeKey(key.privateKey);
      writeFileSync(join(dir, `${method}.xml`), fake.xml, { mode: 0o600 });
      const name = method.toUpperCase();
      const held = { ...env, JUNO_HELLO_FAKE: join(dir, "hello.xml"), JUNO_HELLO_FAKE_ANSWER: method === "hello" ? "ok" : "missing", [`JUNO_${name}_FAKE`]: join(dir, `${method}.xml`), [`JUNO_${name}_FAKE_LOG`]: join(dir, `${method}.log`) };
      const made = await runPwsh([script("juno-own-approve.ps1"), "key", "auto"], held);
      const line = `ssh-rsa ${sshPublicKeyBlob(key.publicKey).toString("base64")} JUNO ${method === "hello" ? "Windows Hello" : "device key"}`;
      expect(JSON.parse(made.out)).toEqual({ method, line });
      const signed = await runPwsh([script("juno-own-approve.ps1"), "sign", method, grant], held);
      expect(sshsigVerify(Buffer.from("the grant"), signed.out, trustAnchorFromPem(line))).toBe(true);
      expect(made.out + made.err + signed.out + signed.err).not.toContain(fake.secret.slice(0, 40));
      const no = await runPwsh([script("juno-own-approve.ps1"), "sign", method, grant], { ...held, [`JUNO_${name}_FAKE_ANSWER`]: "cancel" });
      expect([no.code, no.out]).toEqual([11, ""]);
    }
  });
});
