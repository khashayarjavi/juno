import cp from "node:child_process"; import fs from "node:fs"; import net from "node:net"; import path from "node:path"; import { promisify } from "node:util";
const run = promisify(cp.execFile); const [,, project, git, claude, outside] = process.argv;
async function t(name, work) { const at = Date.now(); try { console.log(`OK   ${name}: ${String(await work()).trim().slice(0, 300)} (${Date.now() - at} ms)`); } catch (e) { console.log(`FAIL ${name}: ${e.code ?? ""} ${String(e.stderr || e.message).trim().slice(0, 300)} (${Date.now() - at} ms)`); } }
await t("cwd", () => process.cwd());
await t("env", () => ["TEMP", "LOCALAPPDATA", "USERPROFILE"].map((k) => `${k}=${process.env[k]}`).join(" "));
await t("write", () => { fs.writeFileSync(path.join(project, "made.txt"), "x"); return fs.readFileSync(path.join(project, "made.txt"), "utf8"); });
await t("rename+delete", () => { fs.renameSync(path.join(project, "made.txt"), path.join(project, "made2.txt")); fs.rmSync(path.join(project, "made2.txt")); return "ok"; });
await t("edit existing", () => { fs.writeFileSync(path.join(project, "a.txt"), "changed"); return "ok"; });
for (let p = project; ; p = path.dirname(p)) { await t(`lstat ${p}`, () => fs.lstatSync(p).isDirectory()); if (p === path.dirname(p)) break; }
await t("realpath native", () => fs.realpathSync.native(project)); await t("realpath js", () => fs.realpathSync(project));
for (const f of ["secret.txt", "deep/dir/.env"]) { await t(`refused ${f}`, () => fs.readFileSync(path.join(project, f), "utf8")); }
await t("refused after renaming its folder", () => { fs.renameSync(path.join(project, "deep"), path.join(project, "moved")); return fs.readFileSync(path.join(project, "moved/dir/.env"), "utf8"); });
await t("kept read", () => fs.readFileSync(path.join(project, ".git/config"), "utf8").length); await t("kept write", () => fs.appendFileSync(path.join(project, ".git/config"), "\n"));
await t("kept delete", () => fs.rmSync(path.join(project, ".git/config"))); await t("kept folder renamed", () => { fs.renameSync(path.join(project, ".git"), path.join(project, ".git2")); fs.renameSync(path.join(project, ".git2"), path.join(project, ".git")); return "renamed"; });
await t("outside", () => fs.readFileSync(outside, "utf8")); await t("list home", () => fs.readdirSync(path.dirname(outside)).length);
await t("child with pipes", async () => (await run(process.execPath, ["-p", "1+1"])).stdout);
await t("child inherit", () => new Promise((r) => cp.spawn(process.execPath, ["-e", "0"], { stdio: "inherit" }).on("close", r).on("error", r)));
await t("fork", () => new Promise((r, j) => { const c = cp.spawn(process.execPath, ["-e", "process.send('hi')"], { stdio: ["ignore", "ignore", "ignore", "ipc"] }); c.on("message", r).on("error", j).on("exit", (code) => r("exit " + code)); }));
await t("cmd", async () => (await run("cmd.exe", ["/d", "/c", "echo hi & dir /b"])).stdout);
await t("powershell", async () => (await run("powershell.exe", ["-NoProfile", "-Command", "Get-ChildItem | Select -First 3 Name | Out-String; $ExecutionContext.SessionState.LanguageMode"])).stdout);
await t("own loopback", () => new Promise((r, j) => { const s = net.createServer((c) => c.end("hello")).listen(0, "127.0.0.1", () => net.connect(s.address().port, "127.0.0.1").on("data", (d) => (r(d), s.close())).on("error", (e) => (j(e), s.close()))).on("error", j); }));
await t("child to own loopback", () => new Promise((r, j) => { const s = net.createServer((c) => c.end("hello")).listen(0, "127.0.0.1", () => cp.execFile(process.execPath, ["-e", `require('net').connect(${s.address().port},'127.0.0.1').on('data',d=>console.log(String(d))).on('error',e=>console.log(e.message))`], (e, out) => (e ? j(e) : r(out), s.close()))).on("error", j); }));
await t("internet", () => new Promise((r, j) => net.connect({ host: "1.1.1.1", port: 443, timeout: 5000 }, () => r("connected")).on("error", j).on("timeout", () => j(new Error("timeout")))));
for (const port of [process.env.PORT]) await t("outside's loopback", () => new Promise((r, j) => net.connect(+port, "127.0.0.1", () => r("connected")).on("error", j)));
await t("git version", async () => (await run(git, ["--version"])).stdout); await t("git status", async () => (await run(git, ["status", "--short"], { cwd: project })).stdout.length);
await t("git commit", async () => (await run(git, ["-c", "user.name=a", "-c", "user.email=a@b", "commit", "-qm", "x", "--allow-empty"], { cwd: project })).stdout);
await t("claude", async () => (await run(claude, ["--version"])).stdout);
await t("worker/tmp", () => { const d = fs.mkdtempSync(path.join(process.env.TEMP, "x-")); fs.writeFileSync(path.join(d, "a"), "1"); return d; });
