import { execFile } from "node:child_process";
import { chmodSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ServiceJournal } from "../../service/src/index.js";
import { Extensions, SYSTEM_GIT, packZip, runExtensionsCli } from "../src/index.js";
import { noPlugins, noServers } from "../src/conformance.js";
import { DEFAULTS, LIMITS, fixture, secret, values, writeFiles } from "./support.js";

/**
 * Phase 2 Increment 2.1 items 2 and 7: `/install`'s Windows side (scripts/windows/juno-app.ps1) under PowerShell: what
 * it copies out of a picked folder or zip file is what JUNO's own reader judges and installs. Stood in for: the pickers
 * (JUNO_UI_SCRIPT) and wsl.exe, which hands JUNO's command to this machine's `runExtensionsCli`. The real ones are driven
 * in packages/open/test/windows-real. CI provides pwsh and requires it (JUNO_PWSH_REQUIRED=1).
 *
 * Hang guard (D-471): one pwsh start (0.9 s here, about 4 s at half a CPU, D-469) and two node starts of about 0.1 s each
 * is under 5 s of work on the slowest supported machine, x 3 for it, x 3 for a busy runner, rounded to 60 s.
 */
const GUARD_MS = 60_000;
const SCRIPT = fileURLToPath(new URL("../../../scripts/windows/juno-app.ps1", import.meta.url));
const PWSH = process.env["JUNO_PWSH"] ?? "pwsh";
const REQUIRED = process.env["JUNO_PWSH_REQUIRED"] === "1";

let dir: string;
let extensions: Extensions;

type Ran = { readonly code: number; readonly out: string; readonly err: string; readonly missing: boolean };

/** `juno-app.ps1 install <kind>`, with what the pickers answer. The stand-in keeps what JUNO was sent in `sent.zip`. */
async function windows(kind: "folder" | "zip", picked: string | null, bound = 1_000_000): Promise<Ran> {
  writeFileSync(
    join(dir, "wsl"),
    `#!${process.execPath}\nconst fs = require("node:fs");\nconst argv = process.argv.slice(process.argv.indexOf("/usr/local/bin/juno") + 1);\nfs.appendFileSync(${JSON.stringify(join(dir, "calls"))}, JSON.stringify(argv) + "\\n");\nif (argv[1] === "bounds") console.log(${JSON.stringify(JSON.stringify({ source_bytes: bound }))});\nelse { fs.writeFileSync(${JSON.stringify(join(dir, "sent.zip"))}, fs.readFileSync(0)); console.log(JSON.stringify({ upload: "u1" })); }\n`,
  );
  chmodSync(join(dir, "wsl"), 0o755);
  writeFileSync(join(dir, "answers.json"), JSON.stringify(picked === null ? {} : { [kind]: picked }));
  const env = { PATH: process.env["PATH"] ?? "", HOME: join(dir, "profile"), TMPDIR: join(dir, "scratch"), JUNO_WSL: join(dir, "wsl"), JUNO_STATE_DIR: join(dir, "state"), JUNO_UI_SCRIPT: join(dir, "answers.json"), JUNO_UI_LOG: join(dir, "ui.log") };
  return new Promise((resolve) => {
    execFile(PWSH, ["-NoProfile", "-NonInteractive", "-File", SCRIPT, "install", kind], { env }, (error, out, err) =>
      resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, out, err, missing: error?.code === ("ENOENT" as unknown) }),
    );
  });
}

function ran(result: Ran): boolean {
  if (result.missing && !REQUIRED) {
    console.log("windows-install: no pwsh on this machine; CI runs these tests (JUNO_PWSH_REQUIRED=1)");
    return false;
  }
  expect(result).toMatchObject({ code: 0, err: "", missing: false });
  return true;
}

const calls = (): string[][] => readFileSync(join(dir, "calls"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]);
const said = (): string => readFileSync(join(dir, "ui.log"), "utf8");

/** What JUNO makes of the file it was sent. */
async function judged(): Promise<unknown> {
  let answer = "";
  await runExtensionsCli(["receive", "--kind", "folder", "--place", "C:\\x"], { root: join(dir, "store"), parameters: DEFAULTS, stdin: createReadStream(join(dir, "sent.zip")) as AsyncIterable<Buffer>, out: (text) => (answer += text), err: (text) => (answer += text) });
  return extensions.install({ upload: (JSON.parse(answer) as { upload: string }).upload });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-win-install-"));
  mkdirSync(join(dir, "scratch"));
  const entries: ReturnType<ServiceJournal["read"]>[number][] = [];
  extensions = new Extensions({ root: join(dir, "store"), journal: { record: (_record, note) => entries.push({ seq: entries.length, note }), read: () => entries }, limits: () => LIMITS, values, secret, git: SYSTEM_GIT, servers: noServers(dir), plugins: noPlugins() });
});

afterEach(async () => {
  for (const { name } of extensions.list(null)) await extensions.remove(name);
  await extensions.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("Increment 2.1: /install's Windows side (items 2, 4, 7)", () => {
  // proves item 2: every file of the picked folder arrives as it is, names in any script too; .git stays behind; the
  // folder is not changed, and nothing of the copy is left on Windows
  it(
    "copies a picked folder to JUNO, whole and without its .git",
    async () => {
      const folder = join(dir, "picked", "my skill");
      const persian = "\u0631\u0627\u0647\u0646\u0645\u0627.md";
      const files = [...fixture("skill", "v1"), { path: `docs/${persian}`, content: "\u0633\u0644\u0627\u0645\n" }];
      writeFiles(folder, [...files, { path: ".git/config", content: "x" }]);
      if (!ran(await windows("folder", folder))) return;
      expect(calls()).toEqual([["extensions", "bounds"], ["extensions", "receive", "--kind", "folder", "--place", folder]]);
      expect(await judged()).toMatchObject({ outcome: "installed", package: { kind: "skill", files: files.map(({ path }) => path).sort() } });
      expect(existsSync(join(folder, ".git", "config"))).toBe(true);
    },
    GUARD_MS,
  );

  // proves item 4 across the copy: a link goes in as a link, so JUNO refuses one that leaves the package, and nothing of
  // what it points to was read or sent
  it(
    "sends a link as a link, which JUNO refuses when it leaves the folder",
    async () => {
      const folder = join(dir, "picked");
      writeFiles(folder, fixture("skill", "v1"));
      writeFileSync(join(dir, "private.txt"), "his own words");
      symlinkSync("../private.txt", join(folder, "notes.txt"));
      if (!ran(await windows("folder", folder))) return;
      expect(readFileSync(join(dir, "sent.zip")).includes("his own words")).toBe(false);
      await expect(judged()).rejects.toThrow(/link notes\.txt leaves the package/);
    },
    GUARD_MS,
  );

  // proves item 2: a zip file goes as it is; and item 7: cancelling a picker installs nothing and says so
  it(
    "sends a picked zip file as it is, and nothing when he cancels",
    async () => {
      const zip = join(dir, "package.zip");
      writeFileSync(zip, packZip(fixture("plugin", "v1")));
      if (!ran(await windows("zip", null))) return;
      expect(said()).toContain("You chose no file, so nothing was installed.");
      expect(existsSync(join(dir, "sent.zip"))).toBe(false);
      ran(await windows("zip", zip));
      expect(readFileSync(join(dir, "sent.zip"))).toEqual(readFileSync(zip));
      expect(await judged()).toMatchObject({ outcome: "installed", package: { kind: "plugin" } });
    },
    2 * GUARD_MS,
  );

  // proves item 4: a folder larger than JUNO takes is refused before it is copied, with the reason
  it(
    "stops at the most JUNO takes at once",
    async () => {
      writeFiles(join(dir, "picked"), [{ path: "SKILL.md", content: "x".repeat(2_000) }]);
      if (!ran(await windows("folder", join(dir, "picked"), 1_000))) return;
      expect(said()).toContain("This folder holds more than 1000 bytes, the most JUNO takes at once");
      expect(calls()).toEqual([["extensions", "bounds"]]);
    },
    GUARD_MS,
  );
});
