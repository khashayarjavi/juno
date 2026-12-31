import { type ChildProcess, execFile } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, watch, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * The window of a start (D-788), on the program and web view this system has: his click, with a `juno` command that stands
 * in for JUNO's own and does what each test names. What the window showed and heard is read from its `start.log`.
 */

const program = process.env["JUNO_WINDOW"] ?? "";
const windows = process.platform === "win32";

/** The stand-in for `juno app --opened`: it notes that it was started, and does what the file `does` says. */
const STAND_IN = `
const { appendFileSync, existsSync, readFileSync, watch } = require("node:fs");
const { join, dirname } = require("node:path");
const root = dirname(__dirname);
appendFileSync(join(root, "started"), "once\\n");
const does = readFileSync(join(root, "does"), "utf8");
if (does === "fails") {
  process.stderr.write("node:internal/x:1\\n    throw e;\\n\\nError: the journal is damaged\\n    at verify (journal.js:1:1)\\n\\nNode.js v22.0.0\\n");
  process.exitCode = 1;
} else if (does === "updates") {
  process.stdout.write("Putting the newer JUNO in place...\\njuno-start: shown\\n");
} else {
  // Stays until the test says to end.
  const end = () => existsSync(join(root, "end")) && (process.stdout.write("juno-start: shown\\n"), process.exit(0));
  watch(root, end);
  end();
}
`;

let root: string;
let window: string;
let running: ChildProcess[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "juno-start-"));
  running = [];
  mkdirSync(join(root, "app", "window"), { recursive: true });
  mkdirSync(join(root, "bin"));
  window = join(root, "app", "window", windows ? "juno-window.exe" : "juno-window");
  copyFileSync(program, window);
  chmodSync(window, 0o755);
  if (windows) {
    writeFileSync(join(root, "bin", "stand-in.cjs"), STAND_IN);
    writeFileSync(join(root, "bin", "juno.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0stand-in.cjs" %*\r\n`);
  } else writeFileSync(join(root, "bin", "juno"), `#!${process.execPath}\n${STAND_IN}`, { mode: 0o755 });
});
afterEach(async () => {
  writeFileSync(join(root, "end"), "");
  // On a Mac the window of a start is a process of its own, which the program his click opened leaves behind.
  if (process.platform === "darwin") await new Promise((resolve) => execFile("/usr/bin/pkill", ["-f", root.replace(/[.+*?^$()[\]{}|\\]/g, "\\$&")], { shell: false }, resolve));
  await Promise.all(running.map((each) => each.kill() && new Promise((resolve) => (each.exitCode === null && each.signalCode === null ? each.once("exit", resolve) : resolve(null)))));
  while (existsSync(root)) await rm(root, { recursive: true, force: true }).catch(() => undefined);
});

/** His click: the program, and its end. */
function click(does: "fails" | "updates" | "stays"): { readonly ended: Promise<number | null> } {
  writeFileSync(join(root, "does"), does);
  let settle: (code: number | null) => void = () => undefined;
  const ended = new Promise<number | null>((resolve) => (settle = resolve));
  const child = execFile(window, [], { shell: false }, () => undefined);
  child.once("exit", (code) => settle(code));
  running.push(child);
  return { ended };
}

/** A file of JUNO's folder once it says `words`; the log of a start, unless another is named. */
async function logged(words: string, name = "start.log"): Promise<string> {
  const log = join(root, name);
  let wake: () => void = () => undefined;
  // The folder's watcher sees the log made; macOS tells what is written into it only to a watcher of the file itself.
  const watched = [watch(root, () => wake())];
  try {
    for (;;) {
      const next = new Promise<void>((resolve) => (wake = resolve));
      if (watched.length === 1 && existsSync(log)) watched.push(watch(log, () => wake()));
      const said = existsSync(log) ? readFileSync(log, "utf8") : "";
      if (said.includes(words)) return said;
      await next;
    }
  } finally {
    for (const each of watched) each.close();
  }
}

describe("the window of a start (D-788)", () => {
  // proves the director's point 3: a start that fails is not silent; its words are shown, with a way on
  it("is up, and says why JUNO did not start", async () => {
    click("fails");
    const said = await logged("failed:");
    expect(said).toContain("starting window shown");
    expect(said).toContain("failed: Error: the journal is damaged\n");
  });

  // proves it: what an update says as it goes is shown, and the window goes once JUNO's own is up
  it("shows what an update says, and goes when JUNO's window is up", async () => {
    const { ended } = click("updates");
    expect(await ended).toBe(0);
    const said = await logged("JUNO's window is up");
    expect(said).toContain("starting window shown");
    expect(said.indexOf("starting window shown")).toBeLessThan(said.indexOf("Putting the newer JUNO in place..."));
  });

  // proves it: two quick clicks start JUNO once; the second ends and leaves the first
  it("starts JUNO once for two clicks", async () => {
    click("stays");
    await logged("starting window shown");
    expect(await click("stays").ended).toBe(0);
    // On a Mac the second click's own window of a start goes on after the program ends: it says when it has looked.
    await logged("clicked again while JUNO starts");
    // The window is up before the command it started has run.
    await logged("once", "started");
    expect(readFileSync(join(root, "started"), "utf8")).toBe("once\n");
  });

  // proves D-793: on a Mac the program his click opened ends at once, so that a second `open` never meets one on its way out
  it.runIf(process.platform === "darwin")("ends at once on a Mac, while the window of a start goes on", async () => {
    expect(await click("stays").ended).toBe(0);
    await logged("starting window shown");
  });
});
