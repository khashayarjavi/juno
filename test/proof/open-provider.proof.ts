import { expect, it } from "vitest";
import { OpenWorld } from "../../packages/open/test/open-conformance.js";

// The operator's proof of engine `open` on his own machine, with a free provider and his own key (Phase 0 Increment 0.5
// item 4; docs/evidence/phase-0-open.md). It refuses to run in CI. It uses the conformance world (the real kernel, mode
// C) with the real OpenCode program and a real model, so it checks outcomes, not a script. The provider is reached
// through OpenCode's OpenAI-compatible provider package:
//   JUNO_OPENCODE_PROGRAM   the absolute path of the `opencode` program;
//   JUNO_OPEN_BASE_URL      the provider's OpenAI-compatible address (for example https://openrouter.ai/api/v1);
//   JUNO_OPEN_MODEL         the provider's model id;
//   JUNO_OPEN_KEY_VARIABLE  the NAME of the environment variable that holds the key (the key itself is never typed here).

const ASK = "Use the shell tool to run exactly this command in the current folder: cat notes.txt. Then tell me what the file says.";

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) throw new Error(`set ${name} (docs/evidence/phase-0-open.md)`);
  return value;
}

async function world(granted: boolean): Promise<OpenWorld> {
  if (process.env["CI"] !== undefined || process.env["GITHUB_ACTIONS"] !== undefined) throw new Error("the open provider proof never runs in CI (D-002)");
  const keyVariable = required("JUNO_OPEN_KEY_VARIABLE");
  if (!/^[A-Z_][A-Z0-9_]*$/.test(keyVariable)) throw new Error("JUNO_OPEN_KEY_VARIABLE is the variable's NAME (like OPENROUTER_API_KEY), never the key");
  required(keyVariable);
  const model = required("JUNO_OPEN_MODEL");
  const providers = { live: { name: "Live", package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: required("JUNO_OPEN_BASE_URL"), apiKey: `{env:${keyVariable}}` }, models: { [model]: { name: model } } } };
  return OpenWorld.open({ granted, turns: [] }, { program: required("JUNO_OPENCODE_PROGRAM"), live: { providers, model: `live/${model}` }, environment: process.env });
}

const texts = (current: OpenWorld): string => current.session.events().flatMap((event) => (event.type === "text" ? [event.text] : [])).join("\n");

it("runs a judged call on a free model: the kernel allows it, it runs, the session ends", async () => {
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
