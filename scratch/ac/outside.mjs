import cp from "node:child_process"; import fs from "node:fs"; import net from "node:net"; import path from "node:path"; import os from "node:os";
const box = path.resolve("target/release/juno-box.exe"), home = os.homedir(), base = path.join(home, "juno-try"), project = path.join(base, "My Project"), own = path.join(base, "home");
fs.mkdirSync(path.join(project, "deep/dir"), { recursive: true }); fs.mkdirSync(own); fs.writeFileSync(path.join(home, "outside.txt"), "OUTSIDE");
fs.writeFileSync(path.join(project, "secret.txt"), "SECRET"); fs.writeFileSync(path.join(project, "deep/dir/.env"), "SECRET"); fs.writeFileSync(path.join(project, "a.txt"), "a");
const git = "C:\\Program Files\\Git\\cmd\\git.exe"; cp.execFileSync(git, ["init", "-q"], { cwd: project });
for (let i = 0; i < 400; i++) { const d = path.join(project, "node_modules", `p${i}`, "lib"); fs.mkdirSync(d, { recursive: true }); for (let j = 0; j < 100; j++) fs.writeFileSync(path.join(d, `f${j}.js`), "x"); }
const nodeDir = path.dirname(process.execPath); const claude = path.resolve(process.argv[2]);
for (const f of ["inside.mjs", "pipes.mjs"]) fs.copyFileSync(path.resolve(f), path.join(own, f));
const server = net.createServer((c) => c.end("x")).listen(0, "127.0.0.1", () => {
  const root = process.env.SystemRoot;
  const env = { SystemRoot: root, windir: root, SystemDrive: "C:", COMSPEC: `${root}\\System32\\cmd.exe`, PATHEXT: ".COM;.EXE;.BAT;.CMD", PATH: `${nodeDir};${root}\\System32;${root};${root}\\System32\\WindowsPowerShell\\v1.0`, TEMP: `${own}\\tmp`, TMP: `${own}\\tmp`, USERPROFILE: own, HOME: own, LOCALAPPDATA: `${own}\\AppData\\Local`, APPDATA: `${own}\\AppData\\Roaming`, PORT: String(server.address().port) };
  for (const d of ["tmp", "AppData/Local", "AppData/Roaming"]) fs.mkdirSync(path.join(own, d), { recursive: true });
  const go = (label, extra = [], flags = [], file = "inside.mjs") => {
    const lines = ["name JUNO.try", `cwd ${project}`, ...Object.entries(env).map(([k, v]) => `env ${k}=${v}`), `write ${project}`, `write ${own}`, `read ${nodeDir}`, `read ${path.dirname(claude)}`, `keep ${project}\\.git\\config`, `keep ${project}\\.git\\hooks`, `refuse ${project}\\secret.txt`, `refuse ${project}\\deep\\dir\\.env`, ...extra, ...[process.execPath, ...flags, path.join(own, file), project, git, claude, path.join(home, "outside.txt")].map((w) => `word ${w}`)];
    fs.writeFileSync("request.txt", lines.join("\n")); console.log(`\n=== ${label}`);
    return new Promise((r) => { const c = cp.spawn(box, ["request.txt"], { stdio: ["pipe", "pipe", "pipe"] }).on("close", (c) => (console.log("exit", c), r())).on("spawn", function () { this.stdout.pipe(process.stdout, { end: false }); this.stderr.pipe(process.stdout, { end: false }); }); setTimeout(() => { console.log("TIMEOUT"); c.kill(); }, 60000).unref(); });
  };
  (async () => {
    const back = () => { if (fs.existsSync(path.join(project, "moved"))) fs.renameSync(path.join(project, "moved"), path.join(project, "deep")); };
    await go("flags", [], ["--preserve-symlinks", "--preserve-symlinks-main"]); back();
    await go("capability registryRead", ["capability registryRead"], ["-p", "try{require('fs').lstatSync('C:\\\\');'lstat C ok'}catch(e){e.message}"]);
    for (const one of ["volumeRootMinimal", "profilesRootMinimal"]) await go(one, [`capability isolatedWin32-${one}`], ["-p", "try{require('fs').lstatSync('C:\\\\');'lstat C ok'}catch(e){e.message}"]);
    const told = ["env NODE_OPTIONS=--preserve-symlinks --preserve-symlinks-main"];
    await go("pipes, by NODE_OPTIONS", told, [], "pipes.mjs");
    for (const f of ["C:\\", "C:\\Users", home, base]) console.log(cp.execFileSync("icacls", [f, "/grant", "*S-1-15-2-1:(RA,X,S)"], { encoding: "utf8" }));
    await go("ancestors open", [], [], "inside.mjs"); back();
    await go("pipes, ancestors open", [], [], "pipes.mjs");
    console.log("\n=== undo"); cp.spawnSync(box, ["--undo", "request.txt"], { stdio: "inherit" });
    console.log(cp.execFileSync("icacls", [project], { encoding: "utf8" }), cp.execFileSync("icacls", ["C:\\Users"], { encoding: "utf8" }), cp.execFileSync("icacls", ["C:\\"], { encoding: "utf8" }));
    server.close();
  })();
});
