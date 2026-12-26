import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { it } from "vitest";
import { endBoxes } from "../src/box/boxed.js";
import { platform } from "../src/index.js";

const PARTS = process.env["JUNO_TEST_PARTS"] ?? "";
const PS = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
it("tries git", async () => {
  const say = (text: string): void => { for (const line of text.split("\n")) process.stdout.write(`TRY ${line}\n`); };
  const found = await platform().confinement.find(PARTS, realpathSync.native(tmpdir()));
  say(`level ${found.level} ${found.how.slice(0, 60)} ${String(found.why)}`);
  for (const base of [realpathSync.native(tmpdir()), "D:\\"]) {
    const top = realpathSync.native(mkdtempSync(join(base, "juno-git-")));
    const project = join(top, "Projects", "my shop");
    mkdirSync(join(project, "sub"), { recursive: true });
    const git = platform().programs.git;
    execFileSync(git, ["init", "-q", project]);
    writeFileSync(join(project, "a.txt"), "one\n");
    process.env["JUNO_TRY_DRIVE"] = project;
    const inBox = async (title: string, program: string, args: readonly string[], cwd: string, env: Record<string, string> = {}): Promise<void> => {
      const one = found.start?.({ program, args: [...args], cwd, env, home: "private" }, { home: join(top, "home"), write: [project], read: [], refuse: [], keep: [join(project, ".git", "config"), join(project, ".git", "hooks")], address: null });
      if (one === undefined) return say("no box");
      const heard: Buffer[] = [];
      one.stdout.on("data", (chunk: Buffer) => heard.push(chunk));
      one.stderr?.on("data", (chunk: Buffer) => heard.push(chunk));
      const ended = await one.gone;
      say(`-- ${title} ${JSON.stringify(ended)}\n${Buffer.concat(heard).toString("utf8").slice(0, 6000)}`);
      await endBoxes();
    };
    await inBox("git itself on J:", git, ["status", "--short"], "J:\\");
    await inBox("git itself in J:\\sub", git, ["status", "--short"], "J:\\sub");
    await inBox("git itself as now", git, ["status", "--short"], project);
    const script = (home: string): string => `const { spawnSync } = require("node:child_process"); const fs = require("node:fs");
for (const p of ["J:\\\\", "K:\\\\", "J:\\\\sub"]) { let l; try { l = fs.readdirSync(p).join(" "); } catch (e) { l = e.code; } console.log("look", p, l); }
const env = { ...process.env, ${home} };
const run = (cwd, args) => { const r = spawnSync(${JSON.stringify(git)}, args, { cwd, env, encoding: "utf8", timeout: 30000 }); return [r.status, r.signal, String(r.error ?? ""), (r.stdout + r.stderr).trim()].join(" "); };
const commit = ["-c", "user.name=a", "-c", "user.email=a@example.com"];
for (const args of [["status", "--short"], ["add", "-A"], [...commit, "commit", "-m", "first"], ["log", "--oneline"], ["diff", "HEAD"], ["checkout", "-b", "x"]]) console.log("git", args.join(" "), run("J:\\\\", args));
fs.writeFileSync("a.txt", "two\\n");
for (const args of [["diff"], [...commit, "stash"], ["stash", "pop"], ["add", "-A"], [...commit, "commit", "-m", "second"], ["rev-parse", "--show-toplevel"], [...commit, "rebase", "HEAD~1"], ["gc"]]) console.log("git", args.join(" "), run("J:\\\\", args));
const bad = {}; for (let i = 0; i < 60; i++) { const s = run("J:\\\\", ["status", "--short"]); bad[s] = (bad[s] ?? 0) + 1; } console.log("60 times", JSON.stringify(bad));`;
    await inBox("node, git on J:, home as now", process.execPath, ["-e", script("")], project);
    await inBox("node, git on J:, home on K:", process.execPath, ["-e", script(`HOME: "K:\\\\", USERPROFILE: "K:\\\\", GIT_CONFIG_NOSYSTEM: "1"`)], project);
    await inBox("PowerShell on J:", PS, ["-NoProfile", "-NonInteractive", "-Command", `Set-Location J:\\; & '${git}' status --short; & '${git}' -c user.name=a -c user.email=a@example.com commit --allow-empty -m third; Get-Location; Get-ChildItem | Select-Object -ExpandProperty Name`], project);
    await inBox("PowerShell started in J:", PS, ["-NoProfile", "-NonInteractive", "-Command", `& '${git}' status --short; Get-Location; Get-ChildItem | Select-Object -ExpandProperty Name`], "J:\\");
  }
}, 900_000);
