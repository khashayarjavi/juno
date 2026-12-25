import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "../support/source-tree.js";

/**
 * The operator's guide is one page for Windows, macOS and Linux (Phase 1 Increment 1.12 item 6, D-579; Phase 3A Increment
 * 3A.8 item 3, D-739): one pasted line sets JUNO up, and after that JUNO is clicked.
 */
const GUIDE = readFileSync(join(ROOT, "docs", "using-juno.md"), "utf8");

describe("Increment 3A.8 item 3: one page, Using JUNO, for all three systems (D-579, D-739)", () => {
  // proves item 3: one page (under 70 lines), and no program to install first
  it("is one page, and names every system", () => {
    expect(GUIDE.split("\n").length).toBeLessThan(70);
    for (const system of ["**Windows 11:**", "**macOS and Linux:**"]) expect(GUIDE).toContain(system);
    expect(GUIDE).not.toMatch(/\.ps1\b|\bsudo\b|\bnpm\b|docker|PowerShell|ssh-add|USB|passphrase/i);
  });

  // proves item 3 and NS-9: the only lines typed outside JUNO are the setup line of each system, once, and the uninstall
  it("asks for one line for each system, and for the uninstall", () => {
    expect([...GUIDE.matchAll(/`([^`]*)`/g)].map((match) => match[1])).toEqual([
      'cmd /c "curl -fsSLo %TEMP%\\juno.cmd https://github.com/khashayarjavi/juno/releases/download/next/juno-setup.cmd && %TEMP%\\juno.cmd"',
      "curl -fsSL https://github.com/khashayarjavi/juno/releases/download/next/juno-setup.sh | sh",
      // D-755: the whole JUNO in one file, for a computer that cannot fetch it by the line.
      'cmd /c "tar -xf %USERPROFILE%\\Downloads\\juno-whole-windows-x64.zip -C %TEMP% && %TEMP%\\juno-setup.cmd"',
      "sh ~/Downloads/juno-whole-macos-arm64.sh",
      "sh ~/Downloads/juno-whole-linux-x64.sh",
      // Only for someone who wants JUNO in a terminal: its window is opened by a click (DECISIONS.md D-1021).
      "juno",
      ".env",
      "~/Library/JUNO/bin/juno uninstall",
      "~/.local/share/juno/bin/juno uninstall",
    ]);
    expect(GUIDE).toContain("Click **JUNO**");
  });

  // (every /command the guide names is one the app has: packages/tui/test/using-juno-commands.test.ts, so this test
  // holds without the optional tui package, architecture §5.3)
});
