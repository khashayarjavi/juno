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
const own = (where: string): string => {
  try { return execFileSync("icacls", [where], { encoding: "utf8" }); } catch (error) { return String(error); }
};
it("tries git", async () => {
  const say = (text: string): void => void process.stdout.write(`TRY ${text}\n`);
  for (const where of ["C:\\", "C:\\Users", "D:\\"]) say(own(where));
  for (const rights of ["", "isolatedWin32-profilesRootMinimal", "isolatedWin32-profilesRootMinimal isolatedWin32-volumeRootMinimal"]) {
    process.env["JUNO_TRY_RIGHTS"] = rights;
    const found = await platform().confinement.find(PARTS, realpathSync.native(tmpdir()));
    say(`== rights "${rights}" level ${found.level} ${found.how.slice(0, 80)} ${String(found.why)}`);
    for (const base of [realpathSync.native(tmpdir()), "D:\\"]) {
      const top = realpathSync.native(mkdtempSync(join(base, "juno-git-")));
      const project = join(top, "Projects", "my shop");
      mkdirSync(project, { recursive: true });
      const git = platform().programs.git;
      execFileSync(git, ["init", "-q", project]);
      writeFileSync(join(project, "a.txt"), "one\n");
      const tries = `const { spawnSync } = require("node:child_process"); const fs = require("node:fs");
for (const p of ["C:\\\\", "C:\\\\Users", process.env.USERPROFILE, "D:\\\\", ${JSON.stringify(top)}, ${JSON.stringify(join(top, "Projects"))}]) { let s; try { fs.lstatSync(p); s = "seen"; } catch (e) { s = e.code; } let l; try { l = fs.readdirSync(p).length; } catch (e) { l = e.code; } console.log("look", p, s, l); }
for (const args of [["--version"], ["status", "--short"], ["add", "a.txt"], ["-c", "user.name=a", "-c", "user.email=a@example.com", "commit", "-m", "first"], ["log", "--oneline"], ["diff", "HEAD"], ["checkout", "-b", "x"], ["stash", "list"]]) { const r = spawnSync(${JSON.stringify(git)}, args, { encoding: "utf8", timeout: 30000 }); console.log("git", args.join(" "), r.status, r.signal, String(r.error ?? ""), (r.stdout + r.stderr).trim()); }`;
      const one = found.start?.({ program: process.execPath, args: ["-e", tries], cwd: project, env: {}, home: "private" }, { home: join(top, "home"), write: [project], read: [], refuse: [], keep: [join(project, ".git", "config"), join(project, ".git", "hooks")], address: null });
      if (one === undefined) { say("no box"); continue; }
      const heard: Buffer[] = [];
      one.stdout.on("data", (chunk: Buffer) => heard.push(chunk));
      one.stderr?.on("data", (chunk: Buffer) => heard.push(chunk));
      await one.gone;
      say(`-- ${project}\n${Buffer.concat(heard).toString("utf8")}`);
      await endBoxes();
    }
  }
}, 900_000);
