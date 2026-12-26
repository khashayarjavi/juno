import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { platform } from "../src/index.js";
import { GIT_STANDS, STANDS, powershellAsWritten, powershellCommand, powershellRun } from "../src/windows/command.js";

const NODE = "C:\\Program Files\\nodejs\\node.exe";
const NPM = "C:\\Program Files\\nodejs\\npm.cmd";

/** Words that are written, each as a program must be given them. */
const WORDS = ["plain", "a b", "it's", "it\u2019s \u2018so\u2019", "$env:PATH", "$(whoami)", "`n", "a;b", "a|b", "a&b", "(1)", "{1}", "@(1)", "@x", "#x", "--", "-x:y", "-x.y", "-File", "%PATH%", "^", "!x!", "\u0633\u0644\u0627\u0645", "C:\\x\\y", "dir\\", "line\none", "*", "?", "~", "a,b", "1,2", "0x10", "1e3", ">", "2>&1", "<", "\u201cx\u201d"];

describe("a judged command, written for Windows' own shell (D-706)", () => {
  // proves D-706: the program and each word stand between single quotes, and a quote of any kind PowerShell knows is written twice
  it("writes the program and each word between single quotes", () => {
    expect(powershellCommand(NODE, ["it's", "it\u2019s", "$(x)"])).toBe(`${STANDS}& '${NODE}' 'it''s' 'it\u2019\u2019s' '$(x)'`);
    expect(powershellCommand(NPM, ["run", "dev", "--", "--port=3000"])).toBe(`${STANDS}& '${NPM}' 'run' 'dev' '--' '--port=3000'`);
  });

  // proves D-773: git alone stands on the container's drive, also in a text he approved; no other program does
  it("has git stand on its own drive", () => {
    const GIT = "C:\\Program Files\\Git\\cmd\\git.exe";
    expect(powershellCommand(GIT, ["commit", "-m", "a b"])).toBe(`${GIT_STANDS}& '${GIT}' 'commit' '-m' 'a b'`);
    for (const text of ["git commit -m first; git status", "& git.exe log"]) expect(powershellAsWritten(text)).toBe(`${GIT_STANDS}${text}`);
    for (const text of ["gitk", "npm run git status", "digit x"]) expect(powershellAsWritten(text)).toBe(`${STANDS}${text}`);
  });

  // proves D-706: what would reach the program as other words than were judged is never written, so the call is denied
  it.each([
    ["a double quote", NODE, ['a"b']],
    ["an empty word", NODE, [""]],
    ["PowerShell's own sign", NODE, ["--%"]],
    ["a backslash before the quote PowerShell adds", NODE, ["a b\\"]],
    ["a NUL", NODE, ["a\0"]],
    ["a word cmd reads, for a batch file", NPM, ["a&calc"]],
    ["a variable of cmd's, for a batch file", NPM, ["%PATH%"]],
    ["a space, for a batch file", NPM, ["a b"]],
    ["a program with no drive", "\\\\server\\share\\x.exe", []],
    ["a program in no folder of its own", "node.exe", []],
    ["a program that climbs", "C:\\a\\..\\x.exe", []],
    ["a stream", "C:\\a\\x.txt:y.exe", []],
    ["what is no program", "C:\\a\\x.ps1", []],
  ])("refuses %s", (_, program, argv) => {
    expect(powershellCommand(program, argv)).toBeNull();
  });
});

const shell = platform().programs.commandShell;
describe.runIf(shell !== null)("the same, run by the shell itself", () => {
  let dir = "";
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "juno shell "));
    writeFileSync(join(dir, "words.mjs"), "process.stdout.write(JSON.stringify(process.argv.slice(2)));");
    mkdirSync(join(dir, "one"));
    writeFileSync(join(dir, "one", "words.cmd"), `@"${process.execPath}" "%~dp0..\\words.mjs" %*\r\n`);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const run = (text: string): Promise<unknown> =>
    new Promise((resolve, reject) => {
      execFile(shell?.program ?? "", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(`[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${text}`, "utf16le").toString("base64")], { encoding: "utf8" }, (error, stdout) => {
        if (error === null) resolve(JSON.parse(stdout));
        else reject(error);
      });
    });

  // proves D-706: the real PowerShell gives the program exactly the words that were judged
  it("gives a program exactly the words judged", async () => {
    expect(await run(shell?.write(process.execPath, [join(dir, "words.mjs"), ...WORDS]) ?? "")).toEqual(WORDS);
  });

  it("gives a batch file exactly the words judged", async () => {
    const words = ["run", "dev", "--", "--port=3000", "src/a.ts", "a\\b", "@scope/name", "x:y"];
    expect(await run(shell?.write(join(dir, "one", "words.cmd"), words) ?? "")).toEqual(words);
  });

  // proves D-764: a text he approved word for word is handed on as it stands, standing in the project like any other
  it("hands a text he approved on unchanged", () => {
    expect(powershellAsWritten("Get-ChildItem | Select-Object -First 3")).toBe(`${STANDS}Get-ChildItem | Select-Object -First 3`);
    // A remark at its end takes nothing of what JUNO adds with it.
    const [, encoded = ""] = /-EncodedCommand (\S+)$/.exec(powershellRun("node a.js # last").join(" ")) ?? [];
    expect(Buffer.from(encoded, "base64").toString("utf16le")).toMatch(/node a\.js # last\nexit \$LASTEXITCODE$/);
  });
});
