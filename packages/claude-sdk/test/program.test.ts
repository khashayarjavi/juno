import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { claudePackages } from "../../runner/test/index.js";

describe("the list of Claude's programs (D-755)", () => {
  // proves D-755: from the real list, each kind of machine gets its one Claude Code and never the Agent SDK's second one
  it.each([["win32", "x64"], ["win32", "arm64"], ["darwin", "arm64"], ["darwin", "x64"], ["linux", "x64"], ["linux", "arm64"]] as const)("names one Claude Code for %s on %s", (system, cpu) => {
    const places = claudePackages(fileURLToPath(new URL("../program", import.meta.url)), [system, cpu]).map(({ place }) => place);
    expect(places.filter((place) => /claude-(?:code|agent-sdk)-/.test(place))).toEqual([`node_modules/@anthropic-ai/claude-code-${system}-${cpu}`]);
    expect(places).toContain("node_modules/@anthropic-ai/claude-agent-sdk");
  });
});
