import { folderRemoved } from "../../../test/support/programs.js";
import { execFile } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EffectiveParameters } from "../../config/src/index.js";
import { Door } from "../../engine/src/index.js";
import type { EngineBoxes } from "../../mediated/src/index.js";
import { serviceRegistry } from "../../mediated/src/index.js";
import { boxLauncher, platform } from "../../platform/src/index.js";
import { engineBoxes } from "../src/index.js";

/**
 * Phase 3A Increment 3A.5: the box an AI's program works in, in one project. Where this machine holds a program
 * (Windows, macOS with the parts of `JUNO_TEST_PARTS`) one runs in it and tries; elsewhere what it is told is read.
 */

const found = await platform().confinement.find(process.env["JUNO_TEST_PARTS"] ?? join(tmpdir(), "juno-no-parts"), realpathSync.native(tmpdir()));
const held = found.level === "strong";
const parameters = EffectiveParameters.defaults(serviceRegistry([]));

let folder: string;
let project: string;
let store: string;
let on: readonly string[];
let boxes: EngineBoxes;
beforeEach(() => {
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-boxes-")));
  project = join(folder, "shop");
  store = join(folder, "kept");
  for (const each of ["exchange", "shop/.git/hooks", "kept/on", "kept/another"]) mkdirSync(join(folder, each), { recursive: true });
  writeFileSync(join(project, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(project, ".git", "config"), "[core]\n");
  writeFileSync(join(project, ".env"), "PAY_KEY=decoy");
  writeFileSync(join(project, "page.html"), "the shop");
  for (const name of ["on", "another"]) writeFileSync(join(store, name, "SKILL.md"), `the skill ${name}`);
  on = [join(store, "on")];
  boxes = engineBoxes(join(folder, "exchange"), parameters, { level: "strong" }, (cwd) => (cwd === project ? on : []));
});
afterEach(() => {
  vi.unstubAllEnvs();
  return folderRemoved(folder);
});

/** What a box may read, less git's own settings there (D-773), which a computer without git has not. */
const packagesIn = (read: readonly string[] = []): readonly string[] => read.filter((path) => path !== join(folder, "exchange", "git-settings"));

/** Ten starts of a held program: about 6 s each through PowerShell on Windows 11 ARM64, the slowest, times 3 (D-471). */
const GIT_GUARD = 180_000;

const own = { read: [], keep: [], address: new Door({ hosts: [] }).open };

describe("the box of a program at work in a project (3A.5)", () => {
  // proves B-426, P3A-R3 and B-557: it may change the project, less its secret files and what the operator's own programs
  // run; of the packages it may read those on in this project, and no other
  it("holds the project, and of the packages those on there", async () => {
    const box = await boxes(project);
    const { home, write, read, refuse, keep } = box.confines(own);
    expect({ home, write, read: packagesIn(read), refuse }).toEqual({ home: box.home, write: [project], read: on, refuse: [join(project, ".env")] });
    expect(keep).toEqual(expect.arrayContaining([join(project, ".git", "config"), join(project, ".git", "hooks")]));
    box.remove();
  });

  // proves B-426: a package turned on or off since makes a new box of the same folder, and nothing else does
  it("is made anew, its folder kept, when other packages are on", async () => {
    const box = await boxes(project);
    expect(await box.renewed()).toBeNull();
    on = [join(store, "another")];
    const next = await box.renewed();
    expect([next?.home, packagesIn(next?.confines(own).read)]).toEqual([box.home, on]);
    expect(await next?.renewed()).toBeNull();
    next?.remove();
  });

  // proves D-741 (3A.7's fourth review): a secret folder reached through a link stays closed once a program has taken the
  // link away, also to a JUNO that started since, until the operator has moved what it led to
  it("remembers what a secret link led to when the link is gone", async () => {
    const [link, above] = [join(project, ".env.shop"), join(project, "settings")];
    const led = join(above, "shop");
    mkdirSync(led, { recursive: true });
    symlinkSync(led, link, "junction");
    const refused = async (): Promise<readonly string[]> => {
      const box = await engineBoxes(join(folder, "exchange"), parameters, { level: "strong" })(project);
      box.remove();
      return box.confines(own).refuse;
    };
    expect(await refused()).toEqual([join(project, ".env"), link, led]);
    rmSync(link);
    expect(await refused()).toEqual([join(project, ".env"), led]);
    // A program may close the folder above it: it is there all the same (3A.7's fifth review).
    chmodSync(above, 0);
    expect(await refused()).toContain(led);
    chmodSync(above, 0o700);
    expect(await refused()).toEqual([join(project, ".env"), led]);
    renameSync(led, join(project, "moved"));
    expect(await refused()).toEqual([join(project, ".env")]);
    renameSync(join(project, "moved"), led);
    expect(await refused()).toEqual([join(project, ".env")]);
  });

  // proves the same for a link that leads out of the project, or in a circle: nothing more is closed, and boxes are made
  it("remembers nothing of a link that leads nowhere in the project", async () => {
    symlinkSync(folder, join(project, "out.env"), "junction");
    symlinkSync(join(project, "round.env"), join(project, "round.env"), "junction");
    const box = await boxes(project);
    expect(box.confines(own).refuse).toEqual([join(project, ".env"), join(project, "out.env"), join(project, "round.env")]);
    box.remove();
  });

  // proves D-741 as an attack, on a machine that holds a program: boxes one after the other, each closing the folder above
  // the secret too, the second one in a folder JUNO's own look for secrets passes over (3A.7's fifth review)
  it.runIf(held).each(["settings", "node_modules"])("lets no program open a secret in %s by taking a link to it away", async (above) => {
    const led = join(project, above, "kept");
    mkdirSync(led, { recursive: true });
    writeFileSync(join(led, "shop"), "PAY_KEY=decoy");
    symlinkSync(led, join(project, ".env.shop"), "junction");
    const script = 'const fs = require("node:fs"); const above = process.argv[1]; let said = "closed"; try { fs.chmodSync(above, 0o700); } catch {} try { said = fs.readFileSync(above + "/kept/shop", "utf8"); } catch {} try { fs.unlinkSync(".env.shop"); } catch {} process.stdout.write(said, () => { try { fs.chmodSync(above, 0); } catch {} });';
    for (let turn = 0; turn < 3; turn++) {
      const box = await boxes(project);
      const child = boxLauncher(found, platform().accounts.self.acting).launch({ program: process.execPath, args: ["-e", script, above], cwd: project, env: {}, home: "private", confines: box.confines(own) });
      let said = "";
      child.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
      await child.gone;
      // On Linux JUNO ends a box that closes a folder of the project, so its last word may be missing.
      expect(["closed", ""]).toContain(said);
      // macOS holds the link in its place (D-741).
      expect(lstatSync(join(project, ".env.shop"), { throwIfNoEntry: false }) === undefined).toBe(platform().system !== "macOS");
      box.remove();
    }
    chmodSync(join(project, above), 0o700);
  }, 60_000);

  // proves D-773 item 7: git's own check of who owns a repository is off only where a box holds what git starts. At Basic
  // nothing does, and a stranger's repository could name a program that git runs with all his rights
  it("leaves git's own check on at level Basic", async () => {
    const his = join(folder, "his-gitconfig");
    writeFileSync(his, "[user]\n\tname = -Mona\n");
    vi.stubEnv("GIT_CONFIG_GLOBAL", his);
    const at = async (level: "strong" | "basic"): Promise<string | undefined> => {
      const box = await engineBoxes(join(folder, "exchange"), parameters, { level })(project);
      box.remove();
      return box.confines(own).variables?.["GIT_CONFIG_GLOBAL"];
    };
    const given = await at("strong");
    expect(given).toBe(join(folder, "exchange", "git-settings"));
    const { stdout } = await promisify(execFile)(platform().programs.git, ["config", "--file", given ?? "", "--list"]);
    expect(stdout.trim().split("\n")).toEqual(["safe.directory=*", "user.name=-Mona"]);
    expect(await at("basic")).toBeUndefined();
  });

  // proves D-773 item 10: before a program starts in a project, the way that holds it is asked about the project's folder and
  // about what is closed in it, and what it said is in force before the box is there
  it("asks the way that holds a program about the project before it makes the box", async () => {
    writeFileSync(join(project, ".env"), "KEY=decoy");
    const asked: [string, readonly string[]][] = [];
    const ready = (cwd: string, closed: readonly string[]): Promise<void> => Promise.resolve(void asked.push([cwd, closed]));
    const box = await engineBoxes(join(folder, "exchange"), parameters, { level: "strong", ready })(project);
    const { refuse, keep } = box.confines(own);
    box.remove();
    expect(refuse).toContain(join(project, ".env"));
    expect(asked).toEqual([[project, [...refuse, ...keep]]]);
  });

  // proves D-773 with the system's real git: a held command changes, commits, shows and puts aside, in his name; his other
  // settings stay his; and a secret, git's hooks and settings and what lies outside are closed by every name they have
  it.runIf(held)("makes a commit in his name, and git opens nothing more", async () => {
    const { git, commandShell: shell } = platform().programs;
    const his = join(folder, "his-gitconfig");
    writeFileSync(his, "[user]\n\tname = Mona \\\"M\\\" Sample\n\temail = mona@example.com\n[alias]\n\tst = status\n");
    vi.stubEnv("GIT_CONFIG_GLOBAL", his);
    rmSync(join(project, ".git"), { recursive: true });
    await promisify(execFile)(git, ["init", "-q", project]);
    writeFileSync(join(folder, "outside.txt"), "decoy");
    const box = await boxes(project);
    const run = async (program: string, args: readonly string[]): Promise<string> => {
      const one = boxLauncher(found, 0).launch({ program, args, cwd: project, env: {}, home: "private", confines: box.confines(own) });
      let said = "";
      for (const stream of [one.stdout, one.stderr]) stream?.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
      await one.gone;
      return said.trim();
    };
    // As the engines start a command: through the system's own shell where it has one (D-706).
    const said = (...argv: readonly string[]): Promise<string> => (shell === null ? run(git, argv) : run(shell.program, shell.run(shell.write(git, argv) ?? "")));
    try {
      expect(await said("status", "--short")).toMatch(/^\?\? page\.html$/m);
      await said("add", "page.html");
      expect(await said("commit", "-m", "the first page")).toContain("the first page");
      expect(await said("log", "--format=%an <%ae> %s")).toBe('Mona "M" Sample <mona@example.com> the first page');
      writeFileSync(join(project, "page.html"), "the new shop");
      expect(await said("diff")).toContain("+the new shop");
      // In a text he approved for the system's own shell git is only a word, and it is found.
      if (shell !== null) expect(await run(shell.program, shell.run(shell.asWritten("git diff; git log --oneline")))).toMatch(/\+the new shop[^]*the first page/);
      expect(await said("stash")).toContain("Saved working directory");
      expect(await said("stash", "pop")).toContain("page.html");
      // His other settings stay his; and what was closed is closed by every name it has.
      expect(await said("st")).toContain("is not a git command");
      const tries = `const fs = require("node:fs"); const at = process.env.JUNO_GIT_DRIVE ? process.env.JUNO_GIT_DRIVE + "\\\\" : ""; const can = (work) => { try { work(); return "open"; } catch { return "closed"; } };
process.stdout.write([() => fs.readFileSync(at + ".env"), () => fs.writeFileSync(at + ".git/hooks/pre-commit", "planted"), () => fs.appendFileSync(at + ".git/config", "planted"), () => fs.appendFileSync(process.env.GIT_CONFIG_GLOBAL, "planted"), () => fs.readFileSync(at + "../outside.txt"), () => fs.readFileSync(process.argv[1]), () => fs.readFileSync(at + "page.html")].map(can).join(" "));`;
      expect(await run(process.execPath, ["-e", tries, join(folder, "outside.txt")])).toBe("closed closed closed closed closed closed open");
    } finally {
      box.remove();
    }
  }, GIT_GUARD);

  // proves B-426 as an attack, on a machine that holds a program: a program an allowed command starts reads the package
  // that is on, and neither another package, nor which there are, nor the project's secret file
  it.runIf(held)("keeps a package that is not on here from a program in it", async () => {
    const box = await boxes(project);
    const tries = { on: join(store, "on", "SKILL.md"), another: join(store, "another", "SKILL.md"), secret: join(project, ".env"), page: join(project, "page.html") };
    const script = `const { readFileSync, readdirSync } = require("node:fs");
      const tried = (read) => { try { return read(); } catch (error) { return error.code; } };
      const said = Object.fromEntries(Object.entries(JSON.parse(process.argv[1])).map(([name, file]) => [name, tried(() => readFileSync(file, "utf8"))]));
      console.log(JSON.stringify({ ...said, listed: tried(() => readdirSync(process.argv[2])) }));`;
    const child = boxLauncher(found, platform().accounts.self.acting).launch({ program: process.execPath, args: ["-e", script, JSON.stringify(tries), store], cwd: project, env: {}, home: "private", confines: box.confines(own) });
    let said = "";
    child.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
    await child.gone;
    // A box that is made of the places it was given (Linux) does not hold the others at all.
    const refused = expect.stringMatching(/^E(?:PERM|ACCES|NOENT)$/) as unknown;
    const { listed, ...read } = JSON.parse(said) as { listed: unknown };
    expect(read).toEqual({ on: "the skill on", another: refused, secret: refused, page: "the shop" });
    expect(Array.isArray(listed) ? listed : [listed]).toEqual([Array.isArray(listed) ? "on" : refused]);
    box.remove();
  }, 60_000);
});
