import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMachineProgram } from "../../mediated/src/index.js";
import { type PlatformPlaces, placesUnder, platform } from "../src/index.js";
import { withAccounts } from "../src/linux/index.js";

// Phase 3A Increment 3A.7 (D-733): what this system's driver tells JUNO Setup. Its `juno` command is run for real, on a
// JUNO that only writes down what it was asked.

const { setup, places } = platform();
let dir: string;
let at: PlatformPlaces;

/** A JUNO in `folder` whose program says its name and its words, and does `then`. */
function juno(folder: string, name: string, then = ""): void {
  const program = join(folder, "app", "dist", "runner", "src", "juno.js");
  mkdirSync(dirname(program), { recursive: true });
  writeFileSync(program, `const fs = require("node:fs"), path = require("node:path"); console.log(["${name}", ...process.argv.slice(2)].join("|")); ${then}`);
}

/** The Node.js of a JUNO: this one, started from its place. A copy would be over 100 MB for each. */
function node(folder: string): void {
  const file = join(folder, "node", basename(at.node));
  mkdirSync(dirname(file), { recursive: true });
  if (platform().system !== "Windows") writeFileSync(file, `#!/bin/sh\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-setup-of-")));
  // A name no command file may trip over.
  const name = "it's a $HOME \"name\"";
  at = placesUnder(join(dir, platform().system === "Windows" ? name.replace(/[$"]/g, "") : name), "person", join, basename(places.node));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("D-733: what each system tells JUNO Setup", () => {
  it("runs on this system, names its download, and starts JUNO from files of the person's own", () => {
    expect(setup.refusal()).toBeNull();
    expect(setup.target).toMatch(/^(?:windows|macos|linux)-(?:x64|arm64)$/);
    const files = (["window", "terminal"] as const).flatMap((opens) => setup.files(at, opens));
    expect(files.length).toBeGreaterThan(0);
    for (const { path } of files) expect(path.startsWith(dir) || path.startsWith(realpathSync.native(process.env["LOCALAPPDATA"] ?? process.env["HOME"] ?? "/")) || path.startsWith(process.env["HOME"] ?? dir), path).toBe(true);
    // proves D-733 and D-1021: an uninstall, and a JUNO that opens another way from now on, find every file of the other
    for (const { path } of files) if (!path.startsWith(dir)) expect(setup.outside(at).some((mine) => path === mine || path.startsWith(join(mine, "/"))), path).toBe(true);
  });

  // proves D-725 item 2, the director's ruling of 2026-12-24: before anything is installed, setup names each of the four
  // events and says that they cannot be switched off, where Microsoft's program holds the AIs, and nowhere else
  it("says what the sandbox tells its maker, where it does", () => {
    const says = setup.before.join("\n");
    if (platform().system !== "Windows") expect(says).toBe("");
    else expect(says).toMatch(/four events[\s\S]*started[\s\S]*done[\s\S]*failed[\s\S]*ended[\s\S]*neither you nor JUNO can switch them off[\s\S]*https:\/\/github\.com\/microsoft\/mxc/);
  });

  // proves D-734 and the end of an uninstall: the command first puts a ready update in place, once, and takes the last
  // folders away when JUNO left a word for it; the exit code is JUNO's own
  it.runIf(platform().system !== "Windows")("its juno command starts JUNO, puts a ready update in place first, and ends an uninstall", async () => {
    const base = dirname(at.code);
    const command = setup.files(at, "terminal").find(({ path }) => path === at.command);
    if (command === undefined || !("text" in command)) throw new Error("there is no juno command");
    mkdirSync(dirname(at.command), { recursive: true });
    writeFileSync(at.command, command.text, { mode: command.mode });
    juno(base, "old", "process.exit(3)");
    node(base);
    expect(await runMachineProgram(at.command, ["doctor", "a b", "$HOME"])).toMatchObject({ code: 3, stdout: "old|doctor|a b|$HOME\n" });

    const next = join(base, "next");
    // The update stands in the old one's place once its own setup ran.
    juno(next, "new", `if (process.argv[2] === "setup") fs.cpSync(path.join(__dirname, "../../../../app"), ${JSON.stringify(at.code)}, { recursive: true, force: true });`);
    node(next);
    writeFileSync(join(next, "ready"), "");
    expect((await runMachineProgram(at.command, ["doctor"])).stdout).toBe("old|doctor\n");
    expect((await runMachineProgram(at.command, [])).stdout).toBe("new|setup|--update\nnew\n");
    expect(existsSync(next)).toBe(false);

    // proves D-1021: opened by a click it does the same, and goes on as it was asked
    juno(next, "newer", `if (process.argv[2] === "setup") fs.cpSync(path.join(__dirname, "../../../../app"), ${JSON.stringify(at.code)}, { recursive: true, force: true });`);
    node(next);
    writeFileSync(join(next, "ready"), "");
    expect((await runMachineProgram(at.command, ["app", "--opened"])).stdout).toBe("newer|setup|--update\nnewer|app|--opened\n");

    juno(base, "gone", `fs.rmSync(${JSON.stringify(at.code)}, { recursive: true }); fs.writeFileSync(${JSON.stringify(join(base, "leave"))}, "");`);
    expect((await runMachineProgram(at.command, ["uninstall"])).stdout).toBe("gone|uninstall\n");
    expect(existsSync(base)).toBe(false);
  });

  // proves D-1021: a program of someone else's that has JUNO's name on a Mac is neither written into nor taken away
  it.runIf(platform().system === "macOS")("leaves a program of someone else's alone", () => {
    const home = process.env["HOME"];
    process.env["HOME"] = dir;
    try {
      const theirs = join(dir, "Applications", "JUNO.app");
      const touches = (): boolean => [...setup.files(at, "window").map(({ path }) => path), ...setup.outside(at)].some((path) => path.startsWith(theirs));
      expect(touches()).toBe(true);
      mkdirSync(theirs, { recursive: true });
      expect(touches()).toBe(false);
      expect(setup.files(at, "window").length).toBeGreaterThan(2);
    } finally {
      process.env["HOME"] = home;
    }
  });

  it("takes a download apart with the system's own program", async () => {
    const [tar = "", ...argv] = setup.unpack(join(dir, "a.tar.gz"), join(dir, "out"));
    mkdirSync(join(dir, "in"));
    mkdirSync(join(dir, "out"));
    writeFileSync(join(dir, "in", "file"), "whole");
    expect((await runMachineProgram(tar, ["-czf", join(dir, "a.tar.gz"), "-C", join(dir, "in"), "file"])).code).toBe(0);
    expect((await runMachineProgram(tar, argv)).code).toBe(0);
    expect(readFileSync(join(dir, "out", "file"), "utf8")).toBe("whole");
  });
});

describe.runIf(platform().system !== "Windows")("which installation of Linux this JUNO is (D-729)", () => {
  // proves D-729 (3A.7's first review): the installation an administrator made is known where its installer runs from too,
  // before it is put in place and after it was replaced; one person's own is not taken for it
  it("knows the installation with accounts by where its code lies", () => {
    const named = process.env["JUNO_TEST_ACCOUNTS"];
    delete process.env["JUNO_TEST_ACCOUNTS"];
    try {
      for (const place of ["/opt/juno", "/opt/juno.next", "/opt/juno.previous"]) expect(withAccounts(`file://${place}/dist/platform/src/linux/index.js`), place).toBe(true);
      for (const place of ["/opt/junk", "/opt/juno.other", "/home/me/.local/share/juno/app"]) expect(withAccounts(`file://${place}/dist/platform/src/linux/index.js`), place).toBe(false);
    } finally {
      if (named !== undefined) process.env["JUNO_TEST_ACCOUNTS"] = named;
    }
  });
});
