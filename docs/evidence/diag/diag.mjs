import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
const [, , wxc, work] = process.argv;
fs.mkdirSync(work, { recursive: true });
const project = path.join(work, "project"); fs.mkdirSync(project, { recursive: true });
const outside = path.join(work, "outside"); fs.mkdirSync(outside, { recursive: true }); fs.writeFileSync(path.join(outside, "secret.txt"), "MARK");
const above = (f) => { const all = []; for (let at = path.dirname(f); !all.includes(at); at = path.dirname(at)) all.push(at); return all; };
const server = http.createServer((q, s) => s.end("juno")); await new Promise((r) => server.listen(0, "127.0.0.1", r)); const P = server.address().port;
const other = http.createServer((q, s) => s.end("other")); await new Promise((r) => other.listen(0, "127.0.0.1", r)); const O = other.address().port;
const six = http.createServer((q, s) => s.end("six")); await new Promise((r) => six.listen(0, "::1", r)); const X = six.address().port;
const S = 45871;
let n = 0;
const box = (extra, words, env = []) => new Promise((resolve) => {
  const root = process.env.SystemRoot;
  const c = { version: "1.0.0", containment: "processcontainer", process: { cwd: project, env: [`SystemRoot=${root}`, `windir=${root}`, `SystemDrive=C:`, `COMSPEC=${root}\\System32\\cmd.exe`, `PATH=${path.dirname(process.execPath)};${root}\\System32;${root};${root}\\System32\\WindowsPowerShell\\v1.0`, "PATHEXT=.COM;.EXE;.BAT;.CMD", `USERPROFILE=${project}`, `APPDATA=${project}`, `LOCALAPPDATA=${project}`, ...env] },
    filesystem: { readwritePaths: [project], readonlyPaths: [path.dirname(process.execPath)] }, processContainer: { filesystem: { enumeratePaths: [...new Set([...above(project), ...above(path.dirname(process.execPath))])] } }, ui: { disable: false } };
  for (const [k, v] of Object.entries(extra)) c[k] = typeof v === "function" ? v(c[k]) : v;
  const f = path.join(work, `r${n += 1}.json`); fs.writeFileSync(f, JSON.stringify(c));
  execFile(wxc, [f, "--", ...words], { timeout: 90000 }, (e, o, r) => resolve(`[${e?.code ?? 0}] ${(o + r).replace(/\s+/g, " ")}`));
});
const ps = (cmd) => ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", cmd];
const show = async (name, p) => console.log(`## ${name}\n${await p}`);

const M = `PSModulePath=${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\Modules`;

const none = { processContainer: { filesystem: {} } };
const cut = (t) => t.length > 850 ? t.slice(0, 250) + " ... " + t.slice(-550) : t;
const say = async (name, p) => console.log(`## ${name}\n${cut(await p)}`);
const t = "Test-Path C:\\Windows; Invoke-Expression '40+2'";
await say("none", box(none, ps(t), [M]));
await say("cache off", box(none, ps(t), [M, "PSDisableModuleAnalysisCacheCleanup=1", "PSModuleAnalysisCachePath=nul"]));
await say("cache in project", box(none, ps(t), [M, `PSModuleAnalysisCachePath=${project}\\cache`]));
await say("profile vars", box(none, ps(t), [M, "PROCESSOR_ARCHITECTURE=ARM64", "ProgramFiles=C:\\Program Files", "ProgramData=C:\\ProgramData", "ALLUSERSPROFILE=C:\\ProgramData", "PUBLIC=C:\\Users\\Public", "CommonProgramFiles=C:\\Program Files\\Common Files", "HOMEDRIVE=C:", "HOMEPATH=\\", "USERNAME=x"]));
await say("no PSModulePath", box(none, ps(t)));
await say("system32 as cwd", box({ ...none, process: (p) => ({ ...p, cwd: "C:\\Windows\\System32" }) }, ps(t), [M]));
await say("Program Files\\WindowsPowerShell readable", box({ ...none, filesystem: (f) => ({ ...f, readonlyPaths: [...f.readonlyPaths, "C:\\Program Files\\WindowsPowerShell"] }) }, ps(t), [M]));
await say("Program Files\\WindowsPowerShell denied", box({ ...none, filesystem: (f) => ({ ...f, deniedPaths: ["C:\\Program Files\\WindowsPowerShell"] }) }, ps(t), [M]));
await say("trace", box(none, ps("Import-Module Microsoft.PowerShell.Utility; Trace-Command -Name CommandDiscovery,Modules -Expression { Test-Path C:\\Windows } -PSHost 2>&1 5>&1"), [M]));
await say("preference", box(none, ps("'pref ' + $PSModuleAutoLoadingPreference; [Environment]::GetEnvironmentVariable('PSModulePath'); $PSVersionTable.PSVersion.ToString(); [Environment]::Is64BitProcess; $env:PROCESSOR_ARCHITECTURE"), [M]));
await say("unconfined with the same environment", new Promise((r) => execFile("powershell.exe", ps(t).slice(1), { env: { SystemRoot: process.env.SystemRoot, PATH: `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0`, LOCALAPPDATA: project, USERPROFILE: project, PSModulePath: `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\Modules` } }, (e, o, x) => r(o + x))));
// another drive
const dwork = "D:\\juno-diag\\deep"; fs.mkdirSync(path.join(dwork, "project"), { recursive: true }); fs.mkdirSync(path.join(dwork, "other"), { recursive: true });
const dp = path.join(dwork, "project");
const look = [process.execPath, "-e", `const fs=require('fs');for(const [n,f] of [['native',fs.realpathSync.native],['js',fs.realpathSync]]){try{console.log(n,f(${JSON.stringify(dp)}))}catch(e){console.log(n,e.code,e.path)}};for(const p of ${JSON.stringify([dp, dwork, "D:\\juno-diag", "D:\\", path.join(dwork, "other")])}){let a;try{a='names '+fs.readdirSync(p).length}catch(e){a=e.code};let b;try{fs.statSync(p);b='stat'}catch(e){b=e.code};console.log(p,a,b)}`];
const onD = (extra) => ({ process: (p) => ({ ...p, cwd: dp }), filesystem: (f) => ({ ...f, readwritePaths: [dp, project], ...extra.fs }), processContainer: { filesystem: { enumeratePaths: extra.list ?? [] } } });
for (const [name, extra] of [["none", {}], ["root enumerated", { list: ["D:\\"] }], ["root read-only", { fs: { readonlyPaths: [path.dirname(process.execPath), "D:\\"] } }]]) await say(`D: ${name}`, box(onD(extra), look));
await say("acl D", new Promise((r) => execFile("icacls.exe", ["D:\\"], (e, o) => execFile("icacls.exe", ["C:\\"], (e2, o2) => r(o + " | " + o2)))));
process.exit(0);
