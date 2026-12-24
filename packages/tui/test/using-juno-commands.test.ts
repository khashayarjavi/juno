import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Phase 1 Increment 1.12 item 6 (D-579): every command "Using JUNO" (docs/using-juno.md) names inside JUNO is one the
 * terminal app has. Here, beside the app's own commands, so the guide's other checks hold without this optional package.
 */
const GUIDE = readFileSync(new URL("../../../docs/using-juno.md", import.meta.url), "utf8");
const TUI = readFileSync(new URL("../prompts/tui.jsonc", import.meta.url), "utf8");

describe("Increment 1.12 item 6: Using JUNO names only the app's commands (D-579)", () => {
  // proves item 6: every /command the guide names is one the JUNO app has
  it("names only commands the app has", () => {
    const named = [...new Set([...GUIDE.matchAll(/\*\*(\/[a-z-]+)\*\*/g)].map((match) => match[1] ?? ""))];
    expect(named.sort()).toEqual(["/add", "/agent", "/approve", "/changes", "/extensions", "/grant", "/help", "/install", "/keys", "/model", "/projects", "/quit", "/renew", "/send-back", "/server", "/skill", "/trust", "/undo"]);
    for (const command of named) expect(TUI, command).toContain(`"${command}": {`);
  });
});
