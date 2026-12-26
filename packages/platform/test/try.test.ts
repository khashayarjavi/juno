import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { profile } from "../src/macos/box.js";

it("tries", () => {
  const chosen = execFileSync("/usr/bin/xcode-select", ["-p"]).toString().trim();
  const tries: [string, string[], Record<string, string>, string][] = [
    ["as it is", [], {}, "/usr/bin/git"],
    ["licence file", ['(allow file-read* (literal "/Library/Preferences/com.apple.dt.Xcode.plist"))'], {}, "/usr/bin/git"],
    ["licence file, preferences service", ['(allow file-read* (literal "/Library/Preferences/com.apple.dt.Xcode.plist"))', '(allow mach-lookup (global-name "com.apple.cfprefsd.daemon"))'], {}, "/usr/bin/git"],
    ["all preferences files", ['(allow file-read* (subpath "/Library/Preferences"))'], {}, "/usr/bin/git"],
    ["the real git", [], {}, `${chosen}/usr/bin/git`],
    ["command line tools", [], { DEVELOPER_DIR: "/Library/Developer/CommandLineTools" }, "/usr/bin/git"],
  ];
  for (const [name, lines, env, git] of tries) {
    const home = realpathSync.native(mkdtempSync(join(homedir(), "t", "h-")));
    const rules = [profile(50_000, { write: [home], read: [], refuse: [], keep: [] }), ...lines].join("\n");
    for (const words of [["--version"], ["init", "p"], ["-C", "p", "status", "--short"]]) {
      const began = Date.now();
      const said = spawnSync("/usr/bin/sandbox-exec", ["-p", rules, git, ...words], { cwd: home, env: { HOME: home, TMPDIR: home, PATH: "/usr/bin:/bin", ...env } });
      console.log(`== ${name}: ${words.join(" ")}: ${String(said.status)} in ${String(Date.now() - began)} ms: ${said.stdout.toString().slice(0, 200)} ${said.stderr.toString().slice(0, 400)}`);
    }
  }
  console.log(spawnSync("/bin/ls", ["-la", "/Library/Developer", "/Library/Preferences/com.apple.dt.Xcode.plist"]).stdout.toString(), spawnSync("/usr/bin/plutil", ["-p", "/Library/Preferences/com.apple.dt.Xcode.plist"]).stdout.toString());
}, 300_000);
