import cp from "node:child_process"; import fs from "node:fs"; import net from "node:net"; import path from "node:path"; import { promisify } from "node:util";
const run = promisify(cp.execFile); const [,, project, git, claude, outside] = process.argv;
async function t(name, work) { const at = Date.now(); try { console.log(`OK   ${name}: ${String(await work()).trim().slice(0, 300)} (${Date.now() - at} ms)`); } catch (e) { console.log(`FAIL ${name}: ${e.code ?? ""} ${String(e.stderr || e.message).trim().slice(0, 300)} (${Date.now() - at} ms)`); } }
await t("child with pipes", async () => (await run(process.execPath, ["-p", "1+1"])).stdout);
await t("grandchild with pipes", async () => (await run(process.execPath, ["-p", "String(require('child_process').execFileSync(process.execPath, ['-p', '2+2']))"])).stdout);
await t("child inherit", () => new Promise((r) => cp.spawn(process.execPath, ["-e", "0"], { stdio: "inherit" }).on("close", r).on("error", r)));
await t("fork", () => new Promise((r, j) => { const c = cp.spawn(process.execPath, ["-e", "process.send('hi')"], { stdio: ["ignore", "ignore", "ignore", "ipc"] }); c.on("message", r).on("error", j).on("exit", (code) => r("exit " + code)); }));
await t("cmd", async () => (await run("cmd.exe", ["/d", "/c", "echo hi & dir /b"])).stdout);
await t("powershell", async () => (await run("powershell.exe", ["-NoProfile", "-Command", "Get-ChildItem | Select -First 3 Name | Out-String; $ExecutionContext.SessionState.LanguageMode"])).stdout);
await t("own loopback", () => new Promise((r, j) => { const s = net.createServer((c) => c.end("hello")).listen(0, "127.0.0.1", () => net.connect(s.address().port, "127.0.0.1").on("data", (d) => (r(d), s.close())).on("error", (e) => (j(e), s.close()))).on("error", j); }));
await t("child to own loopback", () => new Promise((r, j) => { const s = net.createServer((c) => c.end("hello")).listen(0, "127.0.0.1", () => cp.execFile(process.execPath, ["-e", `require('net').connect(${s.address().port},'127.0.0.1').on('data',d=>console.log(String(d))).on('error',e=>console.log(e.message))`], (e, out) => (e ? j(e) : r(out), s.close()))).on("error", j); }));
await t("git version", async () => (await run(git, ["--version"])).stdout); await t("git status", async () => (await run(git, ["status", "--short"], { cwd: project })).stdout.length);
await t("git commit", async () => (await run(git, ["-c", "user.name=a", "-c", "user.email=a@b", "commit", "-qm", "x", "--allow-empty"], { cwd: project })).stdout);
await t("git bash", async () => (await run("C:\\Program Files\\Git\\bin\\bash.exe", ["-c", "echo a | cat; ls | head -2"])).stdout);
await t("npm", async () => (await run(process.execPath, [path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"), "--version"])).stdout);
await t("claude", async () => (await run(claude, ["--version"])).stdout);
await t("worker/tmp", () => { const d = fs.mkdtempSync(path.join(process.env.TEMP, "x-")); fs.writeFileSync(path.join(d, "a"), "1"); return d; });
