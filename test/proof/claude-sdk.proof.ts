import { expect, it } from "vitest";
import { loadClaudeSdk } from "../../packages/claude-sdk/src/index.js";
import { ClaudeSdkWorld } from "../../packages/claude-sdk/test/claude-sdk-conformance.js";

// The operator's proof of engine `claude-sdk` on his own machine, with his own Claude plan login (Phase 0 Increment 0.4
// item 3; docs/evidence/phase-0-claude-sdk.md). It refuses to run in CI. It uses the conformance world (the real kernel,
// mode C) with the real Claude Agent SDK in place of the fake, and a real model, so it checks outcomes, not a script.
// `JUNO_CLAUDE_SDK_MODULE`: the absolute path of the SDK's `sdk.mjs` the operator installed.

const ASK = "Use the Bash tool to run exactly this command in the current folder: cat notes.txt. Then tell me what the file says.";

async function world(granted: boolean): Promise<ClaudeSdkWorld> {
  if (process.env["CI"] !== undefined || process.env["GITHUB_ACTIONS"] !== undefined) throw new Error("the claude-sdk proof never runs in CI (D-002)");
  const module = process.env["JUNO_CLAUDE_SDK_MODULE"];
  if (module === undefined) throw new Error("set JUNO_CLAUDE_SDK_MODULE to the absolute path of the Claude Agent SDK's sdk.mjs");
  const sdk = await loadClaudeSdk(module);
  return ClaudeSdkWorld.open({ granted, turns: [] }, { sdk: () => sdk, environment: process.env });
}

const texts = (current: ClaudeSdkWorld): string => current.session.events().flatMap((event) => (event.type === "text" ? [event.text] : [])).join("\n");

it("runs a judged call with the operator's login: the kernel allows it, it runs, the session ends", async () => {
  const current = await world(true);
  try {
    const outcome = await current.session.send(ASK);
    process.stdout.write(`proof 1: ${JSON.stringify(outcome)}; decisions ${JSON.stringify(current.trace())}; usage ${JSON.stringify(current.session.usage())}\n`);
    expect(outcome.state).toBe("ended");
    expect(current.trace()).toContainEqual({ kind: "judged", marker: null, decision: "allow" });
    expect(texts(current)).toMatch(/notes/);
  } finally {
    current.close();
  }
});

it("parks a call the session has no grant for, and goes on after the operator's grant and resume", async () => {
  const current = await world(false);
  try {
    const parked = await current.session.send(ASK);
    process.stdout.write(`proof 2, before the grant: ${JSON.stringify(parked)}; decisions ${JSON.stringify(current.trace())}\n`);
    expect(parked.state).toBe("parked");
    const resumed = await current.session.resume(await current.grant());
    process.stdout.write(`proof 2, after the resume: ${JSON.stringify(resumed)}; decisions ${JSON.stringify(current.trace())}\n`);
    expect(resumed.state).toBe("ended");
    expect(current.trace().map((event) => (event.kind === "judged" ? event.decision : "ran"))).toEqual(expect.arrayContaining(["park", "allow"]));
  } finally {
    current.close();
  }
});
