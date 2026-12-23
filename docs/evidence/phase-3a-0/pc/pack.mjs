// Makes JUNO-proof.cmd, the one file the operator double-clicks: a short batch file, and after its last command every
// file it needs, as plain text anyone can read. `node pack.mjs --check` says whether the committed file is up to date.
import console from "node:console";
import fs from "node:fs";
import process from "node:process";
import { URL } from "node:url";

const at = (name) => new URL(name, import.meta.url);
const read = (name) => fs.readFileSync(at(name), "utf8").replaceAll("\r\n", "\n");
const files = { "start.ps1": read("start.ps1") };
for (const name of ["prove.mjs", "attack.mjs", "bridge.mjs", "helpers.mjs", "beat.mjs", "juno.mjs", "leave.ps1"]) files[`proof/${name}`] = read(`../${name}`);
files["proof/governor.js"] = read("../../../../packages/open/plugin/index.js");
for (const arch of ["x64", "arm64"]) for (const name of ["package.json", "package-lock.json"]) files[`programs-${arch}/${name}`] = read(`programs-${arch}/${name}`);

const HEAD = `@echo off
rem JUNO, Phase 3A, Increment 3A.0: the proof for one PC. Made by docs/evidence/phase-3a-0/pc/pack.mjs; do not edit.
rem It runs start.ps1, the first of the files written below as plain text. Everything it does is in those files.
title JUNO: a test of the sandbox
set "JUNO_PROOF_FILE=%~f0"
powershell.exe -NoLogo -NoProfile -Command "$t = [IO.File]::ReadAllText($env:JUNO_PROOF_FILE); $f = @{}; foreach ($m in [regex]::Matches($t, '(?ms)^:::: (\\S+)\\r?\\n(.*?)(?=^:::: |\\z)')) { $f[$m.Groups[1].Value] = $m.Groups[2].Value }; & ([scriptblock]::Create($f['start.ps1'])) $f"
exit /b %ERRORLEVEL%
`;
for (const [name, text] of Object.entries(files)) {
  if (/^:::: /m.test(text)) throw new Error(`${name} holds a line that begins as this file's own dividers do`);
}
const whole = (HEAD + Object.entries(files).map(([name, text]) => `:::: ${name}\n${text.endsWith("\n") ? text : `${text}\n`}`).join("")).replaceAll("\n", "\r\n");
const target = at("JUNO-proof.cmd");
if (process.argv[2] === "--check") {
  const same = fs.readFileSync(target, "utf8").replaceAll("\r\n", "\n") === whole.replaceAll("\r\n", "\n");
  console.log(same ? "JUNO-proof.cmd is up to date" : "JUNO-proof.cmd is out of date: run node docs/evidence/phase-3a-0/pc/pack.mjs");
  process.exit(same ? 0 : 1);
}
fs.writeFileSync(target, whole);
