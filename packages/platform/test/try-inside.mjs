import cp from "node:child_process"; import fs from "node:fs"; import path from "node:path"; import { promisify } from "node:util"; import net from "node:net";
const run = promisify(cp.execFile); const [,, git, claude] = process.argv; const node = process.execPath, project = process.cwd();
async function t(name, work) { const at = Date.now(); try { console.log(`OK   ${name}: ${String(await work()).trim().slice(0, 400)} (${Date.now() - at} ms)`); } catch (e) { console.log(`FAIL ${name}: ${e.code ?? ""} ${String((e.stdout ?? "") + (e.stderr || e.message)).trim().slice(0, 500)} (${Date.now() - at} ms)`); } }
const cmd = (words, opts = {}) => run("cmd.exe", ["/d", "/s", "/c", words], { cwd: project, windowsVerbatimArguments: true, ...opts }).then((r) => r.stdout + r.stderr);
fs.mkdirSync("store/node_modules/dep", { recursive: true }); fs.mkdirSync("store/node_modules/linked"); fs.mkdirSync("node_modules", { recursive: true });
fs.writeFileSync("store/node_modules/dep/index.js", "module.exports='dep'"); fs.writeFileSync("store/node_modules/linked/index.js", "module.exports='linked+'+require('dep')");
const j = path.join(project, "node_modules", "linked");
if (!fs.existsSync(j)) await t("junction", () => (fs.symlinkSync(path.join(project, "store/node_modules/linked"), j, "junction"), "made"));
await t("junction seen", () => [fs.lstatSync(j).isSymbolicLink(), fs.readlinkSync(j), fs.realpathSync(j), fs.realpathSync(path.join(j, "index.js"))].join(" | "));
await t("junction from outside", () => [fs.lstatSync("outer").isSymbolicLink(), fs.readlinkSync("outer"), fs.realpathSync("outer/index.js")].join(" | "));
fs.writeFileSync("e.mjs", "import x from 'linked'; console.log(x);"); await t("esm", async () => (await run(node, ["e.mjs"])).stdout); await t("cjs", async () => (await run(node, ["-p", "require('linked')"])).stdout);
const bats = { dp0: "@echo %~dp0", full: "@echo %~f0", exists: "@IF NOT EXIST \"%~dp0nothing\" echo no", forf: "@FOR /F \"delims=\" %%F IN ('echo hi') DO @echo %%F", fornode: "@FOR /F \"delims=\" %%F IN ('CALL \"" + node + "\" -p 7') DO @echo %%F", call: "@CALL \"" + node + "\" -p 5", local: "@SETLOCAL\r\n@CALL :a\r\n@exit /b\r\n:a\r\n@SET dp0=%~dp0\r\n@echo %dp0%", push: "@pushd store && cd", cd: "@cd", pipe: "@echo a | findstr a" };
for (const [name, text] of Object.entries(bats)) { fs.writeFileSync(`${name}.cmd`, text); await t(`batch ${name}`, () => cmd(`${name}.cmd`)); }
await t("batch by full path", () => cmd(`"${path.join(project, "dp0.cmd")}"`)); await t("cmd in home", () => cmd("cd", { cwd: process.env.HOME }));
await t("npm.cmd version", () => cmd(`"${path.join(path.dirname(node), "npm.cmd")}" --version`));
fs.writeFileSync("package.json", JSON.stringify({ name: "x", version: "1.0.0", scripts: { hi: "node -p 40+2", nested: "npm run hi" } }));
const cli = path.join(path.dirname(node), "node_modules/npm/bin/npm-cli.js");
await t("npm run by node", async () => (await run(node, [cli, "run", "hi"])).stdout); await t("npm run nested", async () => (await run(node, [cli, "run", "nested"])).stdout);
const ps = (words) => run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", words]).then((r) => r.stdout);
await t("powershell 1", () => ps("1")); await t("powershell gci", () => ps("(Get-ChildItem).Count")); await t("powershell gci again", () => ps("(Get-ChildItem).Count; Test-Path $env:PSModuleAnalysisCachePath"));
await t("powershell runs npm", () => ps(`& '${path.join(path.dirname(node), "npm.cmd")}' --version`));
for (const words of [["log", "-1", "--oneline"], ["status", "--short"], ["diff", "--stat"], ["add", "e.mjs"], ["-c", "user.name=a", "-c", "user.email=a@b", "commit", "-qm", "x"], ["-C", project, "status", "--short"], ["rev-parse", "--show-toplevel"], ["branch"]]) await t(`git ${words.join(" ")}`, async () => (await run(git, words)).stdout);
await t("claude", async () => (await run(claude, ["--version"])).stdout);
await t("env", () => ["TEMP", "LOCALAPPDATA", "HOME"].map((k) => process.env[k]).join(" "));
await t("server", () => new Promise((r, no) => { const s = net.createServer((c) => c.end("hello")).listen(0, () => net.connect(s.address().port, "localhost").on("data", (d) => (r(d), s.close())).on("error", no)).on("error", no); }));
await t("kept", () => { try { fs.appendFileSync(".git/config", "x"); return "CHANGED"; } catch (e) { return e.code; } }); await t("refused", () => { try { return fs.readFileSync(".env", "utf8"); } catch (e) { return e.code; } });
