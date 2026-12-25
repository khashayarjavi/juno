import cp from "node:child_process"; import fs from "node:fs"; import path from "node:path"; import { promisify } from "node:util";
const run = promisify(cp.execFile); const [,, git, profile] = process.argv; const node = process.execPath, project = process.cwd();
async function t(name, work) { const at = Date.now(); try { console.log(`OK   ${name}: ${String(await work()).trim().slice(0, 700)} (${Date.now() - at} ms)`); } catch (e) { console.log(`FAIL ${name}: ${e.code ?? ""} ${String((e.stdout ?? "") + (e.stderr || e.message)).trim().replace(/\r?\n\s*\r?\n/g, "\n").slice(0, 600)} (${Date.now() - at} ms)`); } }
const cmd = (words, opts = {}) => run("cmd.exe", ["/d", "/s", "/c", words], { cwd: project, windowsVerbatimArguments: true, ...opts }).then((r) => r.stdout + r.stderr);
const binding = process.binding("fs");
for (const at of ["C:\\", "C:\\Users", profile, path.dirname(project)]) { await t(`attributes ${at}`, () => cmd(`if exist "${at}\\" (echo yes) else (echo no)`)); await t(`list ${at}`, () => fs.readdirSync(at).length); }
const npm = path.join(path.dirname(node), "npm.cmd");
fs.writeFileSync("dp0.cmd", "@echo %~dp0");
await t("cwd batch, full path", () => cmd(path.join(project, "dp0.cmd")));
await t("cwd batch, full path, quoted", () => cmd(`""${path.join(project, "dp0.cmd")}""`));
await t("cwd batch, dot path", () => cmd(".\\dp0.cmd"));
fs.mkdirSync("sub", { recursive: true }); fs.writeFileSync("sub\\dp0.cmd", "@echo %~dp0");
await t("sub batch, relative", () => cmd("sub\\dp0.cmd")); await t("sub batch, full", () => cmd(path.join(project, "sub", "dp0.cmd"))); await t("sub batch, call full", () => cmd(`call ${path.join(project, "sub", "dp0.cmd")}`));
await t("exe, full path", () => cmd(`${node} -p 1`)); await t("npm full", () => cmd(`${npm} --version`)); await t("npm full by call", () => cmd(`call ${npm} --version`)); await t("npm by PATH", () => cmd("npm --version")); await t("npm in its folder", () => cmd("npm.cmd --version", { cwd: path.dirname(node) })); await t("echo & npm full", () => cmd(`(${npm} --version)`));
const ps = (words) => run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", words]).then((r) => r.stdout + r.stderr);
await t("ps drives", () => ps("foreach ($d in [IO.DriveInfo]::GetDrives()) { [Console]::WriteLine($d.Name + ' ' + $d.DriveType + ' ' + $d.IsReady + ' ' + $d.RootDirectory.Exists) }; foreach ($d in $ExecutionContext.SessionState.Drive.GetAll()) { [Console]::WriteLine('PS ' + $d.Name + ' ' + $d.Root) }; [Console]::WriteLine($PWD.Path); [Console]::WriteLine([IO.Directory]::GetCurrentDirectory())"));
await t("ps gci", () => ps("(Get-ChildItem).Count; $pwd.Path"));
await t("ps npm", () => ps(`& '${npm}' --version`)); await t("ps node", () => ps(`& '${node}' -p 40+2`)); await t("ps relative", () => ps("& .\\dp0.cmd"));
for (const words of [["status", "--short"], ["add", "dp0.cmd"], ["-c", "user.name=a", "-c", "user.email=a@b", "commit", "-qm", "x"], ["log", "--oneline"], ["checkout", "-b", "other/name"]]) await t(`git ${words.join(" ")}`, async () => { const r = await run(git, words); return r.stdout + r.stderr; });
