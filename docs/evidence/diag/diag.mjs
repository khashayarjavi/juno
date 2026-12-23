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
  execFile(wxc, [f, "--", ...words], { timeout: 90000 }, (e, o, r) => resolve(`[${e?.code ?? 0}] ${(o + r).replace(/\s+/g, " ").slice(0, 900)}`));
});
const ps = (cmd) => ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", cmd];
const show = async (name, p) => console.log(`## ${name}\n${await p}`);

const M = `PSModulePath=${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\Modules`;
const why = "$ErrorActionPreference='Continue'; Import-Module Microsoft.PowerShell.Utility; Import-Module Microsoft.PowerShell.Management; 'policy ' + (Get-ExecutionPolicy); 'drives ' + ((Get-PSDrive | % { $_.Name + '=' + $_.Root }) -join ','); 'list ' + ((Get-Module -ListAvailable | % Name) -join ','); foreach ($p in $env:PSModulePath -split ';') { try { $p + ' ' + [IO.Directory]::GetDirectories($p).Count } catch { $p + ' ' + $_.Exception.InnerException.Message } }; 'lang ' + $ExecutionContext.SessionState.LanguageMode; 'pref ' + $PSModuleAutoLoadingPreference; try { Get-FileHash $PSHOME\\powershell.exe | Out-Null; 'autoload ok' } catch { 'autoload: ' + $_ }; ($Error | select -First 4 | % { $_.ToString() + ' @ ' + $_.Exception.GetType().Name }) -join ' || '";
await show("why", box({}, ps(why), [M]));
await show("why, with more folders readable", box({ filesystem: (f) => ({ ...f, readonlyPaths: [...f.readonlyPaths, "C:\\Program Files\\WindowsPowerShell", "C:\\Windows\\System32\\WindowsPowerShell"] }), processContainer: { filesystem: { enumeratePaths: ["C:\\", "C:\\Windows", "C:\\Windows\\System32", "C:\\Program Files", ...above(project)] } } }, ps(why), [M]));
await show("cold autoload", box({}, ps("Test-Path C:\\Windows; Write-Output done; $Error[0].Exception.ToString()"), [M]));
await show("inherit default env", box({ process: (p) => ({ cwd: p.cwd, inheritDefaultEnv: true, env: [] }) }, ps("Test-Path C:\\Windows; Get-ChildItem Env: | % { $_.Name + '=' + $_.Value }")));
await show("set-content relative", box({}, ps("Import-Module Microsoft.PowerShell.Management; Set-Content -Path x.txt -Value hi; Get-Content x.txt; Get-Location"), [M]));
const paths = [project, work, path.dirname(work), process.env.USERPROFILE, "C:\\Users", "C:\\"];
const look = [process.execPath, "-e", `const fs=require('fs');for(const [n,f] of [['native',fs.realpathSync.native],['js',fs.realpathSync]]){try{console.log(n,f(${JSON.stringify(project)}))}catch(e){console.log(n,e.code,e.path)}};for(const p of ${JSON.stringify([...paths, outside, path.join(process.env.USERPROFILE, "Documents")])}){let a;try{a='names '+fs.readdirSync(p).length}catch(e){a=e.code};let b;try{fs.statSync(p);b='stat'}catch(e){b=e.code};console.log(p,a,b)}`];
const nodeFolder = path.dirname(process.execPath);
for (const [name, list, ro] of [["none", [], []], ["root only", ["C:\\"], []], ["root readonly", [], ["C:\\"]], ["parent only", [work], []], ["root and Users", ["C:\\", "C:\\Users"], []], ["all above", above(project), []]])
  await show(`paths: ${name}`, box({ filesystem: (f) => ({ ...f, readonlyPaths: [nodeFolder, ...ro] }), processContainer: { filesystem: { enumeratePaths: list } } }, look));
await show("paths: all above, with the sibling denied", box({ filesystem: (f) => ({ ...f, deniedPaths: [outside] }), processContainer: { filesystem: { enumeratePaths: above(project) } } }, look));
process.exit(0);
