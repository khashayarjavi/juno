import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "../support/source-tree.js";

/**
 * Phase 1 Increment 1.12 item 6 (D-579): the operator's guide is one page, "Using JUNO", with no commands for daily use:
 * JUNO Setup once, then the JUNO shortcut. Every command it names inside JUNO exists; the technical guide stays, for
 * support, and points to it.
 */
const GUIDE = readFileSync(join(ROOT, "docs", "using-juno.md"), "utf8");
const TECHNICAL = readFileSync(join(ROOT, "docs", "operator-install.md"), "utf8");
const TUI = readFileSync(join(ROOT, "packages", "tui", "prompts", "tui.jsonc"), "utf8");

describe("Increment 1.12 item 6: one page, Using JUNO (D-579)", () => {
  // proves item 6: no command line, no terminal, no USB key or passphrase, in a page (under 70 lines)
  it("is one page and asks for no command", () => {
    expect(GUIDE.split("\n").length).toBeLessThan(70);
    expect(GUIDE).not.toContain("```");
    expect(GUIDE).not.toMatch(/\.cmd\b|\.ps1\b|\bwsl\b|\bsudo\b|PowerShell|ssh-add|USB|passphrase|terminal/i);
    expect(GUIDE).not.toMatch(/\bjuno [a-z]/);
    expect(GUIDE).toContain("double-click **JUNO Setup**");
    expect(GUIDE).toContain("Click **JUNO**");
    expect(existsSync(join(ROOT, "JUNO Setup.cmd"))).toBe(true);
  });

  // proves item 6: every /command the guide names is one the JUNO app has
  it("names only commands the app has", () => {
    const named = [...new Set([...GUIDE.matchAll(/\*\*(\/[a-z-]+)\*\*/g)].map((match) => match[1] ?? ""))];
    expect(named.sort()).toEqual(["/add", "/changes", "/help", "/projects", "/quit", "/renew", "/send-back", "/trust", "/undo"]);
    for (const command of named) expect(TUI, command).toContain(`"${command}": {`);
  });

  // proves item 6: the technical guide stays, for support, and sends daily use to this page
  it("keeps the technical guide for support, pointing here", () => {
    expect(TECHNICAL.split("\n")[0]).toContain("the technical guide, for support");
    expect(TECHNICAL.slice(0, 600)).toContain("`docs/using-juno.md`");
  });
});
