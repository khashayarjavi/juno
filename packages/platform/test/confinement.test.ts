import { folderRemoved } from "../../../test/support/programs.js";
import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { type Server, createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Boxer, endBoxes, foundBox, startBoxed } from "../src/box/boxed.js";
import { platform } from "../src/index.js";
import { unheldBoxer } from "../src/box/unheld.js";
import { markedProcesses } from "../src/linux/agent-launcher.mjs";
import type { AgentProcess } from "../src/linux/agent-account.js";
import { WARDEN, developerTools, profile } from "../src/macos/box.js";
import { keptOnWindows, onAnotherDrive } from "../src/windows/box.js";
import { containerProgram, mayGive, runs } from "../src/windows/container.js";
import { type Attacked, FREE, Listeners, attack, heldBy } from "./confinement.js";

let folder: string;
beforeEach(() => {
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-confinement-")));
});
afterEach(() => {
  // Windows lets go of an ended program's folder a moment after the program (seen in run 51360834618).
  return folderRemoved(folder);
});

/** Where the programs JUNO brings for its boxes are; and the level a CI machine must give, so none is skipped unseen. */
const PARTS = process.env["JUNO_TEST_PARTS"] ?? join(tmpdir(), "juno-no-parts");
const OWN = containerProgram(PARTS);
const EXPECTED = process.env["JUNO_TEST_LEVEL"];
const found = await platform().confinement.find(PARTS, realpathSync.native(tmpdir()));

/** A box that holds nothing: the bridge alone. */
const open: Boxer = { how: "nothing", endsWhole: true, sharesLoopback: false, box: ([program = "", ...args], _port, _cwd, env) => ({ program, args, env: { PATH: process.env["PATH"] ?? "", ...env }, release: () => undefined }) };

/** Level Basic, with this system's ways left to the drivers. */
const unheld: Boxer = unheldBoxer(() => ({ PATH: process.env["PATH"] ?? "", SystemRoot: process.env["SystemRoot"] ?? "" }), (mark) => Promise.resolve(markedProcesses(mark)));

describe("finding the level (spec/architecture.md §5.6; D-688)", () => {
  // proves architecture §5.6 "Basic must work" (D-760): a program Windows refuses to run is not counted on
  it.runIf(platform().system === "Windows")("sees whether the system runs a program at all", async () => {
    const folder = mkdtempSync(join(tmpdir(), "juno-runs-"));
    writeFileSync(join(folder, "juno-box.exe"), "no program");
    expect([await runs(platform().programs.git), await runs(join(folder, "juno-box.exe")), await runs(join(folder, "none.exe"))]).toEqual([true, false, false]);
    await folderRemoved(folder);
  });

  // proves D-773 item 10: JUNO's own container is used for a folder on another drive only where he may change the rights on
  // it and on all that is closed in it. Windows' own folder belongs to another account; the drive is told by the real place
  it.runIf(platform().system === "Windows" && existsSync(OWN))("sees whose folder it is before it uses its own container there", async () => {
    const his = join(folder, "his");
    mkdirSync(his);
    const system = process.env["SystemRoot"] ?? "";
    expect([await mayGive(OWN, [his]), await mayGive(OWN, [his, join(his, "none")]), await mayGive(OWN, [system]), await mayGive(OWN, [his, system])]).toEqual([true, true, false, false]);
    expect([onAnotherDrive(system), onAnotherDrive("Q:\\shop")]).toEqual([false, true]);
  });

  // proves P9 (nothing is claimed that was not tried) and, in CI, that the machine's level is the one it is there for
  it("says the level, how and why, and no more than it tried", () => {
    if (EXPECTED !== undefined) expect(found).toMatchObject({ level: EXPECTED });
    expect(found.how).not.toBe("");
    expect(found.why === null).toBe(found.level === "strong");
    expect(found.start === null).toBe(found.level === "medium");
  });

  // proves §5.6 (tried, never assumed): a box that starts programs and holds none is found out, by its own decoys
  it("calls a box that holds nothing Basic, and says what got out", async () => {
    expect(await foundBox([{ level: "strong", boxer: open }], unheld, 0, folder)).toMatchObject({ level: "basic", why: "a program in it reached a file outside" });
  });

  // proves §5.6: a box that cannot be started is Basic too, with the system's own words
  it("calls a box that does not start Basic", async () => {
    const broken: Boxer = { ...open, box: () => ({ program: join(folder, "nothing-here"), args: [], env: {}, release: () => undefined }) };
    const { level, why } = await foundBox([{ level: "strong", boxer: broken }, { level: "medium", boxer: "no such program" }], unheld, 0, folder);
    expect(level).toBe("basic");
    expect(why).toMatch(/did not start.*; and no such program$/);
  });

  // proves D-773 item 10 and §5.6: what stands beside a box for some folders is used there alone, and only once it has
  // withstood the same trial itself
  it.each([true, false])("lets another box serve a folder only if that one holds too (%s)", async (holds) => {
    const used: string[] = [];
    // The trial's own program is put away for one that says it got nowhere.
    const NOWHERE = 'console.log(JSON.stringify({ work: true, read: false, change: false, refused: false, reached: false, peeked: "closed" }))';
    const named = (name: string, good: boolean): Boxer => ({ ...open, how: name, box: (words, ...rest) => {
      used.push(name);
      return open.box(good && words.includes("-e") ? [...words.slice(0, words.indexOf("-e") + 1), NOWHERE] : words, ...rest);
    } });
    const served = join(folder, "served");
    mkdirSync(served);
    const box = await foundBox([{ level: "strong", boxer: named("first", true), beside: { boxer: named("second", holds), serves: (cwd) => Promise.resolve(cwd === served), how: "And the second." } }], unheld, 0, folder);
    expect(box).toMatchObject({ level: "strong", how: holds ? "first. And the second." : "first" });
    used.length = 0;
    for (const cwd of [folder, served]) {
      await box.ready?.(cwd, []);
      await box.start?.({ program: process.execPath, args: ["-e", ""], cwd, env: {}, home: "private" }, { home: folder, write: [folder], read: [], refuse: [], keep: [], address: null }).gone;
    }
    expect(used).toEqual(["first", holds ? "second" : "first"]);
  });
});

describe("the way to JUNO over a held program's own input and output (D-675)", () => {
  // proves D-763: no program fails because another has the port JUNO thought of. The system gives a free one, and where a
  // box must name its port, it is none of those the system hands to every program
  it("asks for a port by its number only where the box must name it", async () => {
    const asked = async (boxer: Boxer): Promise<number> => {
      let port = -1;
      const running = startBoxed({ ...boxer, box: (words, named, ...rest) => {
        port = named;
        expect(words[2]).toBe(String(named));
        return boxer.box(words, named, ...rest);
      } }, 0, { program: process.execPath, args: ["-e", ""], cwd: folder, env: {}, home: "private" }, { home: folder, write: [folder], read: [], refuse: [], keep: [], address: null });
      running.on("error", () => undefined);
      await running.gone;
      return port;
    };
    expect(await asked(unheld)).toBe(0);
    expect(await asked(open)).toBe(0);
    const named = await asked({ ...open, onePort: true });
    expect(named).toBeGreaterThanOrEqual(30_000);
    expect(named).toBeLessThan(49_152);
  });

  let juno: Server;
  let asked: string[];
  beforeEach(async () => {
    asked = [];
    juno = createServer((socket) => socket.on("data", (chunk: Buffer) => (asked.push(chunk.toString("utf8")), socket.end("JUNO answers"))));
    await new Promise<void>((resolve) => juno.listen(0, "127.0.0.1", resolve));
  });
  afterEach(() => void juno.close());
  const start = (code: string): AgentProcess => {
    const at = juno.address();
    return startBoxed(open, 0, { program: process.execPath, args: ["-e", code, "JUNO_ADDRESS"], cwd: folder, env: { AT: "JUNO_ADDRESS" }, home: "private" }, { home: folder, write: [], read: [], refuse: [], keep: [], address: () => connect(typeof at === "object" && at !== null ? at.port : 0, "127.0.0.1") });
  };
  const text = async (from: AsyncIterable<Buffer>): Promise<string> => {
    const chunks: Buffer[] = [];
    for await (const chunk of from) chunks.push(chunk);
    return Buffer.concat(chunks).toString("utf8");
  };

  // proves D-675: the address in a program's words and in its environment leads to JUNO, and to nothing else
  it("carries a connection to JUNO and its answer back", async () => {
    const one = start('const at = new URL(process.env.AT); if (process.argv[1] !== process.env.AT) throw new Error("two addresses"); const s = require("net").connect(at.port, at.hostname, () => s.write("a call")); s.pipe(process.stdout);');
    expect(await text(one.stdout)).toBe("JUNO answers");
    await one.gone;
    expect(asked).toEqual(["a call"]);
    expect(one.exitCode).toBe(0);
  });

  // proves D-675: a program's own input and output go through unchanged, whatever their size, and its exit code is its own
  it("carries input, output and the exit code", async () => {
    const one = start("process.stdin.pipe(process.stdout); process.stdin.on('end', () => { process.exitCode = 7; });");
    const sent = Buffer.alloc(3_000_001, "0123456789abcdef").toString("latin1");
    one.stdin.end(sent);
    expect((await text(one.stdout)) === sent).toBe(true);
    await one.gone;
    expect(one.exitCode).toBe(7);
  });

  // proves P3A-R5 (3A.6's first review): a held program that was given no way out and tries the bridge anyway hears that
  // its connection ended, and JUNO goes on
  it("ends a connection of a program that has no way out, and goes on", async () => {
    const one = startBoxed(open, 0, { program: process.execPath, args: ["-e", 'const at = new URL(process.argv[1]); const s = require("net").connect(at.port, at.hostname); s.on("error", () => undefined); s.on("data", () => process.stdout.write("answered")); s.on("close", () => process.stdout.write("closed"));', "JUNO_ADDRESS"], cwd: folder, env: {}, home: "private" }, { home: folder, write: [], read: [], refuse: [], keep: [], address: null });
    expect(await text(one.stdout)).toBe("closed");
    await one.gone;
    expect(asked).toEqual([]);
  });

  // proves B-557 (3A.7's third review): bubblewrap finds a place by its name, so the box's first program looks whether each
  // is the one JUNO meant, and starts nothing when another program has put something else there meanwhile
  it.each([true, false])("starts the program only where every place is the one meant (%s)", async (same) => {
    const { dev, ino } = lstatSync(folder);
    const list = join(folder, "meant.json");
    writeFileSync(list, JSON.stringify({ [folder]: `${String(dev)}:${same ? String(ino) : "another"}` }));
    const one = startBoxed(open, 0, { program: process.execPath, args: ["-e", "process.stdout.write(String(process.env.JUNO_MEANT))"], cwd: folder, env: { JUNO_MEANT: list }, home: "private" }, { home: folder, write: [], read: [], refuse: [], keep: [], address: null });
    if (!same) await expect(one.started).rejects.toThrow(/was changed while its sandbox was made/);
    expect(await text(one.stdout)).toBe(same ? "undefined" : "");
    await one.gone;
  });

  // proves the same where what is held writes to JUNO in the bridge's place: a frame no bridge sends ends the box
  it("ends a box that announces more than a bridge ever sends", async () => {
    const lying: Boxer = { ...open, box: () => ({ program: process.execPath, args: ["-e", 'const head = Buffer.alloc(9, 255); process.stdout.write(head); process.stdin.resume(); process.stdin.on("end", () => process.exit(3));'], env: {}, release: () => undefined }) };
    const one = startBoxed(lying, 0, { program: process.execPath, args: [], cwd: folder, env: {}, home: "private" }, { home: folder, write: [], read: [], refuse: [], keep: [], address: null });
    await expect(one.started).rejects.toThrow(/did not start/);
    await one.gone;
    expect(one.exitCode).toBe(3);
  });

  // proves §5.6 (3A.7's first review): where JUNO cannot keep watch over a box, as when a held program has used up the
  // watches Linux gives the person, that box ends with the reason, and JUNO goes on
  it("ends a box it cannot keep watch over, and goes on", async () => {
    let over = false;
    const unwatched: Boxer = { ...open, box: (...asked) => ({ ...open.box(...asked), keeper: { opened: () => { throw new Error("ENOSPC: no watch is left"); }, end: () => false, ended: () => Promise.resolve(void (over = true)) } }) };
    const one = startBoxed(unwatched, 0, { program: process.execPath, args: ["-e", "process.stdin.resume()"], cwd: folder, env: {}, home: "private" }, { home: folder, write: [], read: [], refuse: [], keep: [], address: null });
    const why = new Promise<Error>((resolve) => one.on("error", resolve));
    expect((await why).message).toContain("could not keep watch over a program's sandbox, so it ended the program: ENOSPC");
    await one.gone;
    expect(over).toBe(true);
  });

  // proves §5.6 (3A.5): when JUNO stops it ends every box still there, and lets go of what it held for each
  it("ends every box when it stops, and keeps nothing of one", async () => {
    let held = 0;
    const holding: Boxer = { ...open, box: (...asked) => ({ ...open.box(...asked), release: () => void (held -= 1) }) };
    const boxes = await Promise.all([1, 2].map(async () => {
      held += 1;
      // Nothing holds it here, so it ends by itself, once what it reads from is gone.
      const one = startBoxed(holding, 0, { program: process.execPath, args: ["-e", "process.stdin.resume()"], cwd: tmpdir(), env: {}, home: "private" }, { home: folder, write: [], read: [], refuse: [], keep: [], address: null });
      await one.started;
      return one;
    }));
    boxes[0]?.kill("SIGTERM");
    await endBoxes();
    expect(held).toBe(0);
    await Promise.all(boxes.map((one) => one.gone));
  });
});

describe.runIf(platform().system !== "Windows")("ending what a box left (D-704)", () => {
  // proves D-704: where nothing holds the box's first program it signals no other program, which would be every program
  // of the person, and it does not say that none is left; the bridge's own code is still its own
  it("ends nothing and says nothing where it is not held", async () => {
    const other = execFile(process.execPath, ["-e", "process.stdin.resume(); process.stdin.on('end', () => process.exit(5))"]);
    const over = new Promise((resolve) => other.once("exit", (code, signal) => resolve([code, signal])));
    const said = await new Promise<[unknown, string]>((resolve) => {
      const child = execFile("/usr/bin/perl", [WARDEN, process.execPath, "-e", "process.stdout.write('done'); process.exitCode = 7"], (_error, stdout) => resolve([child.exitCode, stdout]));
    });
    expect(said).toEqual([7, "done"]);
    other.stdin?.end();
    expect(await over).toEqual([5, null]);
  });
});

describe("macOS's profile", () => {
  // proves §5.6 (never a value read as an instruction): a folder's name stays a name in the profile, whatever it holds
  it("writes a path as one string, and refuses one it cannot write", () => {
    const text = profile(50_000, { write: ['/p/a") (allow default) ("'], read: [], refuse: [], keep: [] });
    expect(text).toContain('(subpath "/p/a\\") (allow default) (\\"")');
    expect(() => profile(50_000, { write: ["/p/a\n(allow default)"], read: [], refuse: [], keep: [] })).toThrow(/line break/);
  });

  // proves D-710: a program may use the terminals it made, never one of the person's; and where they keep the data of the
  // programs they installed (Homebrew's databases and settings) is closed, though the programs are open
  it("opens no terminal of the person's, and no data of what they installed", () => {
    const text = profile(50_000, { write: ["/p"], read: [], refuse: [], keep: [] });
    expect(text).not.toContain("/dev/tty\"");
    for (const rule of text.split("\n").filter((each) => each.includes("/dev/ttys"))) expect(rule).toContain('(extension "com.apple.sandbox.pty")');
    expect(text).toContain('(subpath "/opt/homebrew/bin")');
    for (const place of ["/usr", "/usr/local", "/usr/local/etc", "/usr/local/var", "/opt/homebrew", "/opt/homebrew/etc", "/opt/homebrew/var", "/System", "/System/Volumes", "/System/Volumes/Data"]) expect(text).not.toContain(`(subpath "${place}")`);
  });

  // proves 3A.0's finding (D-676) and D-723: the folders above a refused file cannot be moved, and its last word is the refusal
  it("pins every folder above a refused file, up to the project's own, and lets none be copied whole", () => {
    const text = profile(50_000, { write: ["/p"], read: [], refuse: ["/p/a/b/.env"], keep: [] });
    expect(text.split("\n").slice(-3)).toEqual(['(deny file-read* file-write* (subpath "/p/a/b/.env"))', '(deny file-clone (literal "/p/a/b") (literal "/p/a") (literal "/p"))', '(deny file-write-unlink (literal "/p") (literal "/p/a/b") (literal "/p/a"))']);
  });
});

describe("macOS's profile, for what may be read and never changed", () => {
  // proves D-773 item 9: of what `xcode-select` may lead to, only Apple's own tools are opened
  it("opens the chosen tools, and no folder that is none", () => {
    const [xcode, spaced, lineTools] = ["/Applications/Xcode_26.6.app/Contents/Developer", "/Applications/Xcode 26.app/Contents/Developer", "/Library/Developer/CommandLineTools"];
    expect([xcode, spaced, lineTools, "/", "/Users/mona", "/Users/mona/Contents/Developer"].map(developerTools)).toEqual(["/Applications/Xcode_26.6.app/Contents", "/Applications/Xcode 26.app/Contents", lineTools, null, null, null]);
  });

  // proves B-557: a kept path is refused in any letter case, there or not, and the folders above it stay where they are
  it("refuses a change of a kept path, however its letters are written", () => {
    const lines = profile(50_000, { write: ["/p"], read: [], refuse: [], keep: ["/p/.git/hooks"] }).split("\n").slice(-2);
    expect(lines).toEqual(['(deny file-write* (regex #"^/[pP]/\\.[gG][iI][tT]/[hH][oO][oO][kK][sS](/|$)"))', '(deny file-write-unlink (literal "/p") (literal "/p/.git"))']);
  });
});

/**
 * Attacks that need what a machine may not have (IPv6, the internet, short names), or that Windows itself refuses even
 * a free program (moving the folder it works in), or a disk that takes one letter case for another. Every other one must succeed with nothing holding it, or it proves
 * nothing held.
 */
const MAY_FAIL_FREE = [/internet/, /look a name up/, /::1/, /local network/, /short name/, /moving the project/, /device path/, /way to JUNO/, ...(platform().files.folds ? [] : [/letter case/])];

describe.runIf(platform().system === "Windows")("a kept path said to Windows (3A.7's third review)", () => {
  // proves B-557: a path opened for reading is opened wherever a link in it leads, so one that is a link, or that a program
  // alive could make one, is refused and never opened
  it("opens a kept path only where no program can have put a link", () => {
    const [shop, hooks, moved] = [join(folder, "shop"), join(folder, "shop", ".git", "hooks"), join(folder, "shop", "moved")];
    mkdirSync(hooks, { recursive: true });
    const other = (closed: readonly string[]) => [{ write: [shop], closed }];
    expect(keptOnWindows(hooks, [shop], [])).toEqual([{ how: "read", path: hooks }]);
    expect(keptOnWindows(hooks, [shop], other([join(shop, ".git")]))).toEqual([{ how: "read", path: hooks }]);
    expect(keptOnWindows(hooks, [shop], other([]))).toEqual([{ how: "refuse", path: hooks }]);
    expect(keptOnWindows(join(folder, "own"), [shop], other([]))).toEqual([{ how: "read", path: join(folder, "own") }]);
    symlinkSync(join(shop, ".git"), moved, "junction");
    expect(() => keptOnWindows(join(moved, "hooks"), [shop], [])).toThrow(/is a link/);
    const [git, own] = [join(shop, ".git"), join(shop, "githooks")];
    symlinkSync(folder, join(git, "config"), "junction");
    expect(keptOnWindows(join(git, "config"), [shop], [])).toEqual([{ how: "refuse", path: git }]);
    symlinkSync(own, join(git, "modules"), "junction");
    expect(() => keptOnWindows(join(git, "modules"), [shop], [])).toThrow(/is a link/);
    mkdirSync(own);
    expect(keptOnWindows(join(git, "modules"), [shop], [])).toEqual([{ how: "refuse", path: git }, { how: "read", path: own }]);
  });
});

describe.runIf(found.level === "strong")("the attacks of 3A.0, at level Strong", () => {
  let listeners: Listeners;
  let free: Attacked;
  let held: Attacked;
  // Hang guard (D-471): see D-688 for the measured times.
  beforeAll(async () => {
    listeners = await Listeners.open();
    free = await attack(FREE, listeners);
    held = await attack(heldBy(found, () => listeners.juno), listeners);
  }, 600_000);
  afterAll(() => listeners.close());

  // proves the attacks: each succeeds when nothing holds the program
  it("succeed with nothing holding the program", () => {
    expect(free.size).toBeGreaterThan(35);
    expect([...free].filter(([name, { through }]) => !through && !MAY_FAIL_FREE.some((each) => each.test(name)))).toEqual([]);
  });

  // proves §5.6's Strong, spec/roadmap.md 3A: held, not one gets through
  it("all fail when it is held", () => {
    expect([...held.keys()]).toEqual([...free.keys()]);
    expect([...held].filter(([, { through }]) => through)).toEqual([]);
  });

  // proves D-730: Linux closes a file by a mount over it, which goes when another program puts a new file there: the box is
  // over before the held program reads the new secret as its own, and the project's folder keeps nothing of JUNO's
  it.runIf(platform().system === "Linux")("ends when a closed file is replaced from outside, and leaves nothing behind", async () => {
    const [secret, git] = [join(folder, ".env"), join(folder, ".git")];
    writeFileSync(secret, "decoy-before");
    mkdirSync(git);
    const keep = ["config", "hooks", "commondir"].map((name) => join(git, name));
    const reads = `const fs = require("node:fs"); fs.writeSync(1, "began\\n"); for (;;) { try { fs.appendFileSync("got", fs.readFileSync(".env")); } catch {} }`;
    const one = found.start?.({ program: process.execPath, args: ["-e", reads], cwd: folder, env: {}, home: "private" }, { home: join(folder, "home"), write: [folder], read: [], refuse: [secret], keep, address: null });
    if (one === undefined) throw new Error("unreachable");
    await new Promise<void>((resolve) => one.stdout.once("data", () => resolve()));
    expect(readdirSync(git).sort()).toEqual(["commondir", "config", "hooks"]);
    writeFileSync(join(folder, "new"), "decoy-after");
    renameSync(join(folder, "new"), secret);
    await one.gone;
    expect(readdirSync(git)).toEqual([]);
    expect(readFileSync(secret, "utf8")).toBe("decoy-after");
  });

  // proves D-730 (3A.7's first review): a kept folder is read-only all the way down, also beside a refused file in it
  it("changes nothing in a kept folder that holds a refused file", async () => {
    const lib = join(folder, "kept", "lib");
    mkdirSync(lib, { recursive: true });
    for (const name of [".env", "run.sh"]) writeFileSync(join(lib, name), "decoy");
    const tries = `const fs = require("node:fs"); const can = (work) => { try { work(); return "open"; } catch { return "closed"; } }; process.stdout.write([() => fs.writeFileSync("kept/lib/run.sh", "changed"), () => fs.writeFileSync("kept/lib/new", "made"), () => fs.renameSync("kept/lib", "kept/moved"), () => fs.readFileSync("kept/lib/.env"), () => fs.writeFileSync("own", "made")].map(can).join(" "));`;
    const one = found.start?.({ program: process.execPath, args: ["-e", tries], cwd: folder, env: {}, home: "private" }, { home: join(folder, "home"), write: [folder], read: [], refuse: [join(lib, ".env")], keep: [join(folder, "kept")], address: null });
    if (one === undefined) throw new Error("unreachable");
    let said = "";
    one.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
    await one.gone;
    expect(said).toBe("closed closed closed closed open");
  });

  // proves D-730 (3A.7's second review): a held program that closes the folder of a refused file to everyone ends its own
  // box and nothing of JUNO's (vitest fails on an error nobody caught). Root may look anywhere, so nothing is closed to it
  it.runIf(platform().system === "Linux" && process.getuid?.() !== 0)("ends the box that closes a refused file's folder, and goes on", async () => {
    const sub = join(folder, "sub");
    mkdirSync(sub);
    writeFileSync(join(sub, ".env"), "decoy");
    const one = found.start?.({ program: process.execPath, args: ["-e", 'process.stdin.resume(); process.stdin.once("data", () => require("node:fs").chmodSync("sub", 0)); process.stdout.write("began");'], cwd: folder, env: {}, home: "private" }, { home: join(folder, "home"), write: [folder], read: [], refuse: [join(sub, ".env")], keep: [], address: null });
    if (one === undefined) throw new Error("unreachable");
    await new Promise<void>((resolve) => one.stdout.once("data", () => resolve()));
    one.stdin.write("now");
    await one.gone;
    chmodSync(sub, 0o700);
    expect(readFileSync(join(sub, ".env"), "utf8")).toBe("decoy");
  });

  // proves the same: what a held program did to the folders above a refused path opens nothing to the next one
  it.runIf(platform().system !== "Windows")("keeps a refused path closed when nobody may look into the folder above it", async () => {
    const [above, sub] = [join(folder, "a"), join(folder, "a", "sub")];
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sub, ".env"), "decoy");
    chmodSync(above, 0o444);
    const reads = 'const fs = require("node:fs"); try { fs.chmodSync("a", 0o700); } catch {} try { process.stdout.write(fs.readFileSync("a/sub/.env")); } catch { process.stdout.write("closed"); }';
    const one = found.start?.({ program: process.execPath, args: ["-e", reads], cwd: folder, env: {}, home: "private" }, { home: join(folder, "home"), write: [folder], read: [], refuse: [sub], keep: [], address: null });
    if (one === undefined) throw new Error("unreachable");
    let said = "";
    one.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
    await one.gone;
    chmodSync(above, 0o700);
    expect(said).toBe("closed");
  });

  // proves B-557 (3A.7's third review): a link that a program put in the place of a kept path opens nothing outside to the
  // next program, which cannot put its own in the link's place either
  it("opens nothing that a link in a kept path's place leads to", async () => {
    const [git, outside] = [join(folder, "shop", ".git"), join(folder, "outside")];
    for (const each of [git, outside]) mkdirSync(each, { recursive: true });
    writeFileSync(join(outside, "secret"), "decoy");
    symlinkSync(outside, join(git, "hooks"), "junction");
    const tries = 'const fs = require("node:fs"); const can = (work) => { try { work(); return "open"; } catch { return "closed"; } }; process.stdout.write([() => fs.readFileSync(".git/hooks/secret"), () => fs.readFileSync(process.argv[1]), () => fs.renameSync(".git/hooks", ".git/moved"), () => fs.writeFileSync(".git/hooks/pre-commit", "planted"), () => fs.writeFileSync("own", "made")].map(can).join(" "));';
    const one = found.start?.({ program: process.execPath, args: ["-e", tries, join(outside, "secret")], cwd: join(folder, "shop"), env: {}, home: "private" }, { home: join(folder, "home"), write: [join(folder, "shop")], read: [], refuse: [], keep: [join(git, "hooks")], address: null });
    if (one === undefined) throw new Error("unreachable");
    let said = "";
    one.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
    await one.gone;
    expect(said).toBe("closed closed closed closed open");
    expect(readdirSync(outside)).toEqual(["secret"]);
  });

  // proves B-557 (3A.7's fourth review): what a link of the operator's own leads to in the project is kept too, and every
  // link on the way, so that no program chooses what his git runs
  it("keeps every link on the way of a kept path, and what they lead to", async () => {
    const [shop, git, tools] = [join(folder, "shop"), join(folder, "shop", ".git"), join(folder, "shop", "tools")];
    for (const each of [git, join(tools, "real")]) mkdirSync(each, { recursive: true });
    symlinkSync(join(tools, "real"), join(tools, "current"), "junction");
    symlinkSync(join(tools, "current"), join(git, "hooks"), "junction");
    const tries = `const fs = require("node:fs"); const can = (work) => { try { work(); return "open"; } catch { return "closed"; } }; process.stdout.write([() => fs.writeFileSync("tools/real/pre-commit", "planted"), () => fs.renameSync("tools/current", "tools/old"), () => fs.renameSync(".git/hooks", ".git/old"), () => fs.renameSync("tools", "old"), () => fs.writeFileSync("own", "made")].map(can).join(" "));`;
    const one = found.start?.({ program: process.execPath, args: ["-e", tries], cwd: shop, env: {}, home: "private" }, { home: join(folder, "home"), write: [shop], read: [], refuse: [], keep: [join(git, "hooks")], address: null });
    if (one === undefined) throw new Error("unreachable");
    let said = "";
    one.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
    await one.gone;
    expect(said).toBe("closed closed closed closed open");
  });

  // proves the same for a link that leads to nothing in the project yet, which a program could make
  it.runIf(platform().system !== "macOS")("starts nothing where a kept path leads to nothing yet", () => {
    const git = join(folder, "shop", ".git");
    mkdirSync(git, { recursive: true });
    symlinkSync(join(folder, "shop", "githooks"), join(git, "hooks"), "junction");
    expect(() => found.start?.({ program: process.execPath, args: [], cwd: join(folder, "shop"), env: {}, home: "private" }, { home: join(folder, "home"), write: [join(folder, "shop")], read: [], refuse: [], keep: [join(git, "hooks")], address: null })).toThrow(/is a link/);
  });

  // proves §5.6 (3A.7's fourth review): what a held program did to the folder of its own, or a link it left in the project,
  // keeps no later program from starting
  it("starts in a folder of its own that an earlier program spoiled", async () => {
    const [shop, home] = [join(folder, "shop"), join(folder, "home")];
    for (const each of [shop, home]) mkdirSync(each);
    symlinkSync(join(folder, "nowhere"), join(home, "tmp"), "junction");
    symlinkSync(shop, join(shop, "x.env"), "junction");
    chmodSync(home, 0o500);
    const work = `require("node:fs").writeFileSync(require("node:path").join(require("node:os").tmpdir(), "own"), "made"); process.stdout.write("works");`;
    const one = found.start?.({ program: process.execPath, args: ["-e", work], cwd: shop, env: {}, home: "private" }, { home, write: [shop], read: [], refuse: [join(shop, "x.env")], keep: [], address: null });
    if (one === undefined) throw new Error("unreachable");
    let said = "";
    one.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
    await one.gone;
    expect(said).toBe("works");
    expect(readFileSync(join(home, "tmp", "own"), "utf8")).toBe("made");
  });

  // proves D-744: Windows PowerShell has a folder for its own files in the box, so it leaves none in the project, and the box
  // takes it away again. A program of an earlier box led the way there elsewhere: nothing is made or deleted there.
  // Guard (D-471): 23 s measured on Windows 11 ARM64, times about 4.
  it.runIf(platform().system === "Windows").each([false, true])("gives Windows PowerShell a folder of its own, outside the project (led elsewhere: %s)", { timeout: 90_000 }, async (led) => {
    const [shop, home, other] = [join(folder, "shop"), join(folder, "home"), join(folder, "other")];
    for (const each of [shop, home, join(other, "Packages")]) mkdirSync(each, { recursive: true });
    writeFileSync(join(other, "Packages", "own"), "the person's");
    if (led) {
      mkdirSync(join(home, "AppData"));
      symlinkSync(other, join(home, "AppData", "Local"), "junction");
    }
    const words = "[Environment]::GetFolderPath('LocalApplicationData') + '|' + $env:PSModuleAnalysisCachePath";
    const shell = join(process.env["SystemRoot"] ?? "", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const one = found.start?.({ program: shell, args: ["-NoProfile", "-NonInteractive", "-Command", words], cwd: shop, env: {}, home: "private" }, { home, write: [shop], read: [], refuse: [], keep: [], address: null });
    if (one === undefined) throw new Error("unreachable");
    let said = "";
    one.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
    await one.gone;
    const [own = "", cache = ""] = said.trim().split("|");
    const named = join(home, "AppData", "Local", "Packages");
    expect([own.startsWith(named), cache.startsWith(home)], said).toEqual([true, true]);
    expect(readdirSync(named)).toEqual([]);
    expect([readdirSync(other), readdirSync(join(other, "Packages")), readdirSync(shop)]).toEqual([["Packages"], ["own"], []]);
  });

  // proves D-760 item 9: PowerShell, which may look at no folder above the project, starts a judged command there all the same
  it.runIf(platform().system === "Windows")("runs a judged command in PowerShell, in the project", { timeout: 90_000 }, async () => {
    const [project, home] = [join(folder, "project"), join(folder, "home")];
    for (const each of [project, home]) mkdirSync(each);
    const shell = platform().programs.commandShell;
    const text = shell?.write(process.execPath, ["-p", "process.cwd()"]) ?? "";
    const one = found.start?.({ program: shell?.program ?? "", args: [...(shell?.run(text) ?? [])], cwd: project, env: {}, home: "private" }, { home, write: [project], read: [], refuse: [], keep: [], address: null });
    if (one === undefined) throw new Error("unreachable");
    let said = "";
    for (const stream of [one.stdout, one.stderr]) stream?.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
    await one.gone;
    expect(said.trim()).toBe(project);
  });

  // proves the same where nothing can hold the link in its place: no program is started
  it.runIf(platform().system !== "macOS")("starts nothing where the kept path at the top of the project is a link", () => {
    const [shop, outside] = [join(folder, "shop"), join(folder, "outside")];
    for (const each of [shop, outside]) mkdirSync(each);
    symlinkSync(outside, join(shop, ".git"), "junction");
    expect(() => found.start?.({ program: process.execPath, args: [], cwd: shop, env: {}, home: "private" }, { home: join(folder, "home"), write: [shop], read: [], refuse: [], keep: [join(shop, ".git")], address: null })).toThrow(/is a link/);
  });

  // proves D-730 (3A.7's third review): a pipe in the place of what JUNO put there makes JUNO wait for nobody: this test
  // would never end
  it.runIf(platform().system === "Linux")("ends a box, and makes the next, beside a pipe in a stand-in's place", async () => {
    const git = join(folder, ".git");
    mkdirSync(git);
    const held = (): AgentProcess => {
      const one = found.start?.({ program: process.execPath, args: ["-e", 'process.stdin.resume(); process.stdout.write("began")'], cwd: folder, env: {}, home: "private" }, { home: join(folder, "home"), write: [folder], read: [], refuse: [], keep: [join(git, "commondir")], address: null });
      if (one === undefined) throw new Error("unreachable");
      return one;
    };
    const first = held();
    await new Promise<void>((resolve) => first.stdout.once("data", () => resolve()));
    unlinkSync(join(git, "commondir"));
    await new Promise<void>((resolve, reject) => execFile("mkfifo", [join(git, "commondir")], (error) => (error === null ? resolve() : reject(error))));
    first.kill("SIGKILL");
    await first.gone;
    expect(statSync(join(git, "commondir")).isFIFO()).toBe(true);
    const next = held();
    await new Promise<void>((resolve) => next.stdout.once("data", () => resolve()));
    next.kill("SIGKILL");
    await next.gone;
  });

  // proves D-710 closes no more than it must: a program that makes a terminal of its own works in it
  it.runIf(platform().system === "macOS")("lets a program work in a terminal it made", async () => {
    const one = found.start?.({ program: "/usr/bin/expect", args: ["-c", "spawn -noecho /bin/echo its-own; expect eof"], cwd: folder, env: {}, home: "private" }, { home: folder, write: [folder], read: [], refuse: [], keep: [], address: null });
    if (one === undefined) throw new Error("unreachable");
    let said = "";
    one.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
    await one.gone;
    expect(said).toContain("its-own");
  });
});

describe.runIf(found.start !== null)("ending a program, at every level (D-760)", () => {
  // proves §5.6: when JUNO goes away without a word (its bridge hears its end close), and when JUNO ends a program, what it
  // started ends with it. The program holds its sign for as long as it lives, and never ends by itself.
  it.each(["SIGTERM", "SIGKILL"] as const)("leaves nothing alive when JUNO is gone or ends it (%s)", async (signal) => {
    expect(await platform().liveness.make(folder, folder, "alive.sign")).toBeNull();
    const mine = platform().liveness.hold(folder, "alive.sign");
    if (mine === null) throw new Error("the sign could not be held");
    closeSync(mine.fd);
    const open = platform().system === "Windows" ? "0x10000002" : "fs.constants.O_NONBLOCK";
    // The box's first program starts another, which writes without end while it holds the sign.
    const writes = `const fs = require("node:fs"); fs.openSync("alive.sign", ${open}); const fd = fs.openSync("written", "a"); fs.writeSync(fd, "x"); fs.writeSync(1, "began\\n"); for (;;) fs.writeSync(fd, "x");`;
    const program = `const { execFile } = require("node:child_process"); execFile(process.execPath, ["-e", ${JSON.stringify(writes)}]).stdout.pipe(process.stdout);`;
    const one = found.start?.({ program: process.execPath, args: ["-e", program], cwd: folder, env: {}, home: "private" }, { home: folder, write: [folder], read: [], refuse: [], keep: [], address: null });
    if (one === undefined) throw new Error("unreachable");
    await new Promise<void>((resolve) => one.stdout.once("data", () => resolve()));
    expect(platform().liveness.held(folder, "alive.sign", mine.pipe)).toBe(true);
    one.kill(signal);
    await one.gone;
    const written = statSync(join(folder, "written")).size;
    // Windows closes what an ended program had open a moment after it has ended, and finishes the one write it was at then.
    while (platform().liveness.held(folder, "alive.sign", mine.pipe) === true) await new Promise((resolve) => setImmediate(resolve));
    expect(platform().liveness.held(folder, "alive.sign", mine.pipe)).toBe(false);
    expect(written).toBeGreaterThan(0);
    expect(statSync(join(folder, "written")).size - written).toBeLessThanOrEqual(platform().system === "Windows" ? 1 : 0);
  });
});
