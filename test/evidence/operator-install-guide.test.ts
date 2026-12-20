import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { INSTALL_LAYOUT as L } from "../../packages/runner/src/layout.js";
import { ROOT } from "../support/source-tree.js";

/**
 * Phase 1 Increment 1.11 item 4 (D-571): the operator's install guide names only windows and commands that exist. On his
 * PC (2026-12-20) the guide sent him to type `juno provider add` and `juno doctor` in "the JUNO terminal", which is the
 * window juno.cmd opens running JUNO's app, not a prompt; and to add a project from inside WSL, where his key never is.
 */
const GUIDE = readFileSync(join(ROOT, "docs", "operator-install.md"), "utf8");
const WINDOWS = join(ROOT, "scripts", "windows");

describe("Increment 1.11 item 4: the JUNO command prompt, and a guide that names only what exists (D-571)", () => {
  // proves item 4: juno-prompt.cmd opens Windows Terminal into WSL as the service's account, in the workspace, at a
  // shell (the install's own layout, D-413), with CRLF line ends as every .cmd file
  it("juno-prompt.cmd opens a shell as the service's account in the workspace", () => {
    const launcher = readFileSync(join(WINDOWS, "juno-prompt.cmd"), "utf8");
    expect(launcher).toContain(`wt.exe new-tab --title "JUNO command prompt" wsl.exe -d %JUNO_DISTRO% -u ${L.runner} --cd ${L.workspace} --exec /bin/bash --login`);
    expect(launcher).not.toContain(L.command);
    expect(launcher.replaceAll("\r\n", "")).not.toContain("\n");
  });

  // proves item 4: every Windows command the guide names is shipped in scripts/windows, and the guide never sends the
  // operator to a window that does not exist
  it("names only shipped Windows commands and existing windows", () => {
    const named = new Set([...GUIDE.matchAll(/\b(juno[a-z-]*\.cmd)\b/g)].map((match) => match[1] ?? ""));
    expect([...named].sort()).toEqual(["juno-keepup.cmd", "juno-project.cmd", "juno-prompt.cmd", "juno.cmd"]);
    for (const name of named) expect(existsSync(join(WINDOWS, name)), name).toBe(true);
    expect(GUIDE).not.toMatch(/JUNO terminal|runner terminal/);
    // Steps 4 and 7 run their juno commands in the command prompt; step 6 adds the project from Windows.
    const step = (n: number): string => GUIDE.slice(GUIDE.indexOf(`## ${String(n)}. `), GUIDE.indexOf(`## ${String(n + 1)}. `) > 0 ? GUIDE.indexOf(`## ${String(n + 1)}. `) : undefined);
    expect(step(4)).toContain("**JUNO command prompt**");
    expect(step(7)).toContain("**JUNO command prompt:**");
    expect(step(6)).toContain(".\\juno-project.cmd add myapp --trust build");
    expect(step(6)).not.toMatch(/juno project add/);
    expect(step(5)).toContain(".\\juno-keepup.cmd");
  });
});
