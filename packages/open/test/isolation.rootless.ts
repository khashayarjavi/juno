import { describe, expect, it } from "vitest";
import { CONFORMANCE_PROPERTIES, runConformance } from "../../engine/src/index.js";
import { LOCAL_STAND_IN, agentLauncherFromEnvironment, agentStandIn, agentUid, exchangeFromEnvironment, outputOf, withServiceAccountLauncher } from "../../engine/test/index.js";
import { GovernorChannel } from "../src/index.js";
import { FakeOpenCode } from "./fake-opencode.js";
import { OpenWorld, openSubject } from "./open-conformance.js";

// Director ruling R2 (D-507), Phase 1 Increment 1.1 items 2 to 4 (D-511), for engine `open`: run by the rootless job as
// the service's account, with the agent account's real launcher (scripts/rootless/agent-launcher.sh). The core's proofs
// are in test/rootless/engine-isolation.test.ts; these are this engine's own, kept in its package so they go with it
// when it is removed (R1, D-509).

const usage = { tokens_in: 1, tokens_out: 1, tokens_cached: 0 };

describe("R2 (D-511): OpenCode under isolation", () => {
  // proves item 3: an OpenCode server started as the service's account is killed and refused at start; OpenCode is
  // never used and no call runs
  it("refuses a session whose OpenCode would run as the service's account", async () => {
    await withServiceAccountLauncher(async (wrong) => {
      let runs = 0;
      const world = await OpenWorld.open({ granted: true, turns: [{ calls: [{ id: "call_isolation", kind: "tool", marker: "conformance-marker-971" }], usage }, { calls: [], usage }] }, {
        launcher: wrong,
        agentProgram: LOCAL_STAND_IN,
        host: (turns, run) => {
          const fake = new FakeOpenCode(turns, (call, input, context) => { runs += 1; run(call, input, context); });
          fake.launcher = wrong;
          return fake;
        },
      });
      try {
        const outcome = await world.session.send("hello");
        expect(outcome).toMatchObject({ state: "failed" });
        expect(outcome.reason).toMatch(/service's account/);
        expect(runs).toBe(0);
        expect(world.trace()).toEqual([]);
      } finally {
        world.close();
      }
    });
  });

  // proves item 2: the governor channel, in the service's exchange folder, is the one socket of the service's the
  // agent account reaches, and it answers only with the channel's one-time token
  it("lets the agent account reach its governor channel, with the channel's token only", async () => {
    const channel = await GovernorChannel.open(exchangeFromEnvironment());
    try {
      const launcher = agentLauncherFromEnvironment();
      const post = async (args: string[]): Promise<{ uid: number; status: number | string }> => JSON.parse((await outputOf(launcher, agentStandIn(), ["post", channel.socket ?? "", "/ready", ...args])).trim().split("\n")[0] ?? "{}") as { uid: number; status: number | string };
      expect(await post([])).toEqual({ uid: agentUid(), status: 401 });
      expect(await post([channel.token])).toEqual({ uid: agentUid(), status: 200 });
    } finally {
      await channel.close();
    }
  });

  // proves item 4: the engine conformance suite, unchanged, passes with every OpenCode server started as the agent
  // account through its real launcher, its governor channel in the service's exchange folder
  it("passes the engine conformance suite with OpenCode started as the agent account", async () => {
    const report = await runConformance(openSubject({ launcher: agentLauncherFromEnvironment(), agentProgram: agentStandIn(), exchange: exchangeFromEnvironment() }));
    expect(report.results.filter((result) => !result.passed)).toEqual([]);
    expect(report.passed).toBe(true);
    expect(new Set(report.results.map((result) => result.property))).toEqual(new Set(Object.keys(CONFORMANCE_PROPERTIES)));
    // Hang guard (D-471; D-512): the suite's work is 10 worlds, each a session on a fresh journal. On CI's operator-disk
    // shape (verify-slow-disk, job 151041913090, PR #109's head 4bdfe36) the suite took 45.9 s: 4.59 s a world, the
    // journal's own flushes (the same suite without isolation does the same disk work: D-512; D-513). 10 × 4.59 s × about 3
    // = 138 s, rounded up to 140 s. Past it on the operator's PC is a finding for the director, not a new number.
  }, 140_000);
});
