import { describe, expect, it } from "vitest";
import { CONFORMANCE_PROPERTIES, runConformance } from "../../engine/src/index.js";
import { LOCAL_STAND_IN, agentLauncherFromEnvironment, agentStandIn, withServiceAccountLauncher } from "../../engine/test/index.js";
import { ClaudeSdkWorld, claudeSdkSubject } from "./claude-sdk-conformance.js";

// Director ruling R2 (D-507), Phase 1 Increment 1.1 items 3 and 4 (D-511), for engine `claude-sdk`: run by the rootless
// job as the service's account, with the agent account's real launcher (scripts/rootless/agent-launcher.sh). The core's
// proofs (an agent command cannot reach the service's state) are in test/rootless/engine-isolation.test.ts; these are
// this engine's own, kept in its package so they go with it when it is removed (R1, D-509).

const usage = { tokens_in: 1, tokens_out: 1, tokens_cached: 0 };

describe("R2 (D-511): Claude Code under isolation", () => {
  // proves item 3: a Claude Code process started as the service's account (a launcher run as the wrong account) is
  // killed and refused at start; the conversation never begins and no call runs
  it("refuses a session whose Claude Code would run as the service's account", async () => {
    await withServiceAccountLauncher(async (wrong) => {
      const world = await ClaudeSdkWorld.open({ granted: true, turns: [{ calls: [{ id: "toolu_isolation", kind: "tool", marker: "conformance-marker-970" }], usage }, { calls: [], usage }] }, { launcher: wrong, program: LOCAL_STAND_IN });
      try {
        const outcome = await world.session.send("hello");
        expect(outcome).toMatchObject({ state: "failed" });
        expect(outcome.reason).toMatch(/service's account/);
        expect(world.trace()).toEqual([]);
      } finally {
        world.close();
      }
    });
  });

  // proves item 4: the engine conformance suite, unchanged, passes with every Claude Code process started as the
  // agent account through its real launcher
  it("passes the engine conformance suite with Claude Code started as the agent account", async () => {
    const report = await runConformance(claudeSdkSubject({ launcher: agentLauncherFromEnvironment(), program: agentStandIn() }));
    expect(report.results.filter((result) => !result.passed)).toEqual([]);
    expect(report.passed).toBe(true);
    expect(new Set(report.results.map((result) => result.property))).toEqual(new Set(Object.keys(CONFORMANCE_PROPERTIES)));
    // Hang guard (D-471; D-512): the suite's work is 14 worlds, each a session on a fresh journal. On CI's operator-disk
    // shape (verify-slow-disk, job 151041913090, PR #109's head 4bdfe36) the suite took 69.0 s: 4.93 s a world, the
    // journal's own flushes (the same suite without isolation does the same disk work: D-512; D-513). 14 × 4.93 s × about 3
    // = 207 s, rounded up to 210 s. Past it on the operator's PC is a finding for the director, not a new number.
  }, 210_000);
});
