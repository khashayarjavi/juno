import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { it } from "vitest";
import { endBoxes } from "../src/box/boxed.js";
import { platform } from "../src/index.js";
const ic = (path: string) => { try { return execFileSync("icacls", [path], { encoding: "utf8" }).trim(); } catch (e) { return String(e).slice(0, 200); } };
it("tries", async () => {
  for (const path of ["C:\\", "C:\\Users", homedir(), "C:\\Windows", "C:\\Program Files"]) console.log(ic(path));
  const sddl = (path: string) => { try { return execFileSync("powershell.exe", ["-NoProfile", "-Command", `(Get-Acl '${path}').Sddl`], { encoding: "utf8", env: { SystemRoot: process.env["SystemRoot"] } }).trim(); } catch (e) { return String(e).slice(0, 200); } };
  for (const path of ["C:\\", "C:\\Users", homedir()]) console.log(sddl(path));
  const inside = fileURLToPath(new URL("./try-inside.mjs", import.meta.url));
  for (const mode of ["none"]) {
    process.env["JUNO_TRY"] = mode;
    const found = await platform().confinement.find(process.env["JUNO_TEST_PARTS"] ?? "", realpathSync.native(process.env["TEMP"] ?? ""));
    console.log("==== MODE", mode, "LEVEL", found.level, found.how.slice(0, 60), "WHY", found.why);
    if (mode === "own") console.log(execFileSync("icacls", [homedir(), "/grant", "*S-1-15-2-1:(RA,X,S)"], { encoding: "utf8" }));
    const base = realpathSync.native(mkdtempSync(join(homedir(), "try-")));
    const [shop, home] = [join(base, "shop"), join(base, "home")];
    mkdirSync(shop); mkdirSync(home); writeFileSync(join(shop, ".env"), "SECRET"); writeFileSync(join(shop, "dp0.txt"), "HELLO");
    const git = "C:\\Program Files\\Git\\cmd\\git.exe";
    execFileSync(git, ["init", "-q"], { cwd: shop });
    execFileSync(git, ["-c", "user.name=a", "-c", "user.email=a@b", "commit", "-qm", "x", "--allow-empty"], { cwd: shop });
    const [was, wasDir] = [ic(join(shop, ".env")), sddl(join(shop, ".env"))];
    const one = found.start?.({ program: process.execPath, args: [inside, git, homedir()], cwd: shop, env: { JUNO_TRY: mode }, home: "private" }, { home, write: [shop], read: [inside], refuse: [join(shop, ".env")], keep: ["config", "hooks", "commondir"].map((name) => join(shop, ".git", name)), address: null });
    if (one === undefined) throw new Error("none");
    one.stdout.on("data", (chunk: Buffer) => process.stdout.write(chunk.toString("utf8").replace(/^/gm, "  ")));
    one.stderr?.on("data", (chunk: Buffer) => process.stdout.write(chunk));
    one.started.catch((error: unknown) => console.log("START", String(error)));
    await one.gone;
    await endBoxes();
    console.log("ENV BEFORE", was, wasDir, "\nENV AFTER", ic(join(shop, ".env")), sddl(join(shop, ".env")));
  }
}, 900_000);
