import { describe, it } from "vitest";
import { type EngineHostModule, standInBoxes } from "../../mediated/src/index.js";
import { type AcceptanceStep, type ToolEngine, runAcceptance, runAgentAcceptance, runBasicAcceptance, runConversationAcceptance, runDeleteAcceptance, runHeardAcceptance, runHeldAcceptance, runPhase2Acceptance, runPluginAcceptance, runSkillAcceptance, runSystemAcceptance, runToolAcceptance, witnessed } from "../../runner/test/index.js";
import { ENGINE_PARAMETERS, SCRIPTED_MODEL, type ScriptedAnswer, ScriptedProvider, StandInLauncher, hostEngine } from "../src/index.js";
import { scriptedProviders } from "./scripted-providers.js";

/**
 * Phase 1 Increment 1.9 item 1 (D-556): the phase's acceptance on engine `open`, hosted by the real service as on the
 * operator's machine (`hostEngine`; Phase 3A Increment 3A.9): JUNO's own loop and tools, on a scripted provider (D-002).
 * Only a command is played, by a stand-in launcher. The steps and what each proves are in packages/runner/test/acceptance.ts.
 */

/** Each step as this engine's model calls it. */
function openStep(step: AcceptanceStep, at: number): ScriptedAnswer {
  const call = (name: string, input: unknown): ScriptedAnswer => ({ calls: [{ id: `call_${String(at)}`, name, input }], usage: { tokens_in: 1, tokens_out: 1, tokens_cached: 0 } });
  switch (step.kind) {
    case "read":
      return call("Read", { file_path: step.path });
    case "search":
      return call("Grep", { pattern: step.pattern, path: step.path, output_mode: "content" });
    case "edit":
      return call("Edit", { file_path: step.path, old_string: step.from, new_string: step.to });
    case "command":
      return call("Bash", { command: step.command });
    case "malformed":
      // A field the kernel's table does not have: the kernel refuses the call.
      return call("Bash", { command: step.command, workdir: "/" });
    case "tool":
      return call(`mcp__juno__${step.tool}`, step.input);
    case "answer":
      return { text: step.text, usage: { tokens_in: 1, tokens_out: 1, tokens_cached: 0 } };
  }
}

const providers = scriptedProviders();
let provider = new ScriptedProvider([]);
type Asked = { readonly model: string; readonly messages: readonly { readonly role: string; readonly content: string | null; readonly tool_call_id?: string; readonly tool_calls?: readonly { readonly id: string; readonly function: { readonly name: string } }[] }[]; readonly tools?: readonly { readonly function: { readonly name: string } }[] };
const asked = (): readonly Asked[] => provider.asked.map(({ body }) => body as Asked);
/** What the model was told of each call since this start of the service, in order, with the tool's name; the conversation brings the earlier ones along. */
const results = (): readonly { readonly name: string; readonly text: string }[] => {
  const names = new Map<string, string>();
  const seen = new Map<string, string>();
  for (const { messages } of asked()) for (const message of messages) {
    for (const { id, function: { name } } of message.tool_calls ?? []) names.set(id, name);
    if (message.role === "tool" && message.tool_call_id !== undefined) seen.set(message.tool_call_id, message.content ?? "");
  }
  const earlier = new Set((asked()[0]?.messages ?? []).map(({ tool_call_id: id }) => id));
  return [...seen].filter(([id]) => !earlier.has(id)).map(([id, text]) => ({ name: names.get(id) ?? "", text }));
};

const open: ToolEngine = {
  name: "open",
  model: SCRIPTED_MODEL,
  // The scripted provider's models, at the ceiling the project's grant reads (internal), as the operator lists his own.
  catalogue: { [`open/${SCRIPTED_MODEL}`]: { says: "The scripted model.", ceiling: "internal", fallback: [] }, "open/scripted/other": { says: "Another scripted model.", ceiling: "internal", fallback: [] } },
  settings: { providers },
  module: (steps, ran): EngineHostModule => {
    provider = new ScriptedProvider(steps.map(openStep));
    const playing = provider;
    return {
      ENGINE_PARAMETERS,
      hostEngine: (context) => hostEngine({ ...context, launcher: new StandInLauncher(() => ({ prints: "ran\n" })), boxes: context.boxes ?? standInBoxes, kernel: witnessed(context.kernel, ran) }, undefined, playing.send),
    };
  },
  // D-542: within engine open the model changes in place; the session, its transcript and its run stay.
  switchModel: async (client, session) => {
    const answer = await client.request("sessions.switch", { session, model: "scripted/other" });
    if (answer["ok"] !== true) throw new Error(`sessions.switch failed: ${JSON.stringify(answer["error"])}`);
    return session;
  },
  instructed: () => asked().map(({ messages }) => messages.filter(({ role }) => role === "system").map(({ content }) => content ?? "").join("\n")),
  offered: () => [...new Set(asked().flatMap(({ tools = [] }) => tools.map((tool) => tool.function.name)).filter((name) => name.startsWith("mcp__juno__")))],
  calls: (offered) => `mcp__juno__${offered}`,
  answers: () => results().filter(({ name, text }) => name.startsWith("mcp__juno__") && !/^JUNO (denied|parked) this call/.test(text)).map(({ text }) => text),
  given: () => JSON.stringify(provider.asked),
  modelsAsked: () => asked().map(({ model }) => `scripted/${model}`),
  switchedTo: "scripted/other",
};

describe("Increment 1.9 item 1: Phase 1's acceptance on engine open (D-556)", () => {
  // proves plan 1.9 item 1 on engine open: a build project; read, search, edit, the test command; a deny; a park resumed
  // after the operator's grant; undo; a model switch; a restart mid-session and its resume; the journal verifies
  it("works through a session end to end, across a restart of the service", async () => {
    await runAcceptance(open);
    // Hang guard (D-471): two service starts, each running the engine's whole conformance suite, and 12 model turns.
    // Measured: 7.9 s with this file and its claude-sdk/open twin sharing one CPU with a busy loop (about a third of a
    // CPU each). verify-slow holds every test process together to half of one CPU, shared by up to 4 vitest workers (an
    // eighth each): 7.9 s x (1/3) / (1/8) = 21.1 s, about 3 times that is 63 s. Slower yet is Windows 11 ARM64
    // (run 51744105945): 84.2 s beside the engine's other files; 3 times that is 253 s, rounded up to 260 s.
    // On Windows 11 ARM64 (run 51889956269): 118.7 s; 3 times that is 356 s, rounded up to 360 s (D-774).
  }, 360_000);

  // proves the director's point 4 (D-793 to D-795) on engine open: a deleted conversation's words, files and kept copies
  // are gone from the disk, the journal verifies, and the service starts on it again
  it("deletes a conversation for good and keeps the others", async () => {
    await runDeleteAcceptance(open);
    // Hang guard (D-471): two service starts with the engine's conformance suite and fewer model turns than the first
    // test above, whose guard it takes.
  }, 360_000);

  // proves Phase 2 Increment 2.2, done when, and P2-R1, P2-R2, P2-R4, on engine open (the steps are in
  // packages/runner/test/skill-acceptance.ts)
  it("uses a skill with a script and a reference file, whose allowed-tools gives it nothing", async () => {
    await runSkillAcceptance(open);
    // Hang guard (D-471): two service starts with the engine's conformance suite, as above, and fewer model turns.
    // On Windows Server 2025 (run 51906216846): 170.4 s; 3 times that is 511 s, rounded up to 520 s (D-774).
  }, 520_000);

  // proves Phase 2 Increment 2.3, done when, on engine open (the steps are in packages/runner/test/agent-acceptance.ts)
  it("works as an agent from a package, which gains nothing by asking for more than the grant", async () => {
    await runAgentAcceptance(open);
    // Hang guard (D-471): as the skill's above: two service starts with the engine's conformance suite, fewer model turns.
    // On Windows 11 ARM64 (run 51889956269): 105.4 s; 3 times that is 316 s, rounded up to 320 s (D-774).
  }, 320_000);

  // proves Phase 2 Increment 2.4, done when, and its items 1 to 4 and 6, on engine open (the steps are in
  // packages/runner/test/tool-acceptance.ts)
  it("uses a local and a remote tool server, each call through the kernel, each key only at its server", async () => {
    await runToolAcceptance(open);
    // Hang guard (D-471): one service start with the engine's conformance suite.
    // On Windows 11 ARM64 (run 51889956269): 58.3 s; 3 times that is 175 s, rounded up to 180 s (D-774).
  }, 180_000);

  // proves Phase 2 Increment 2.5, done when, on engine open: the monotonic rule and what each point does, in a whole session (the
  // steps are in packages/runner/test/plugin-acceptance.ts)
  it("asks its plugins, which only ever make a call stricter, and turns them off", async () => {
    await runPluginAcceptance(open);
    // Hang guard (D-471): one service start with the engine's conformance suite.
    // On Windows Server 2025 (run 51889732432): 76.5 s; 3 times that is 230 s, rounded up to 230 s (D-774).
  }, 230_000);

  // proves Phase 2 Increment 2.6, done when, on engine open: an invented system with a document of over 23,000 words (the
  // steps are in packages/runner/test/system-acceptance.ts)
  it("works with a system, its large document given whole when it is used and not at all where it does not fit", async () => {
    await runSystemAcceptance(open);
    // Hang guard (D-471): as the skill's above: two service starts with the engine's conformance suite, fewer model turns.
  }, 260_000);

  // proves Phase 2 Increment 2.7 item 1 on engine open: a skill, a tool server, a restricting plugin and a system in one
  // session, across a restart, an upgrade and a step back, and nothing of them left (the steps are in
  // packages/runner/test/phase-2-acceptance.ts)
  it("uses all four kinds in one session across a restart, and is as it was once they are removed", async () => {
    await runPhase2Acceptance(open);
    // Hang guard (D-471): four service starts, each with the engine's conformance suite. Measured: 11.7 s on
    // claude-sdk and 11.6 s on open, this file and its twin sharing one CPU with a busy loop (a third of a CPU each).
    // At an eighth, as verify-slow gives each worker: 11.7 s x (1/3) / (1/8) = 31.2 s; 3 times that is 94 s. On Windows 11 ARM64
    // (run 51744105945): 93.7 s; 3 times that is 281 s, rounded up to 290 s.
    // On Windows 11 ARM64 (run 51889956269): 106.2 s; 3 times that is 319 s, rounded up to 320 s (D-774).
  }, 320_000);

  // proves D-764: what no trust level lists may be allowed once or always, or declined, and the work goes on (the steps are
  // in packages/runner/test/held-acceptance.ts)
  it("lets him allow a held command once or always, or go on without it", async () => {
    await runHeldAcceptance(open);
    // Hang guard (D-471): as the basic one's below: one service start with the engine's conformance suite, few model turns.
    // On Windows 11 ARM64 (run 51896639915): 43.7 s; 3 times that is 131 s, rounded up to 140 s (D-774).
  }, 140_000);

  // proves D-766: a conversation goes on after a stop, a held call, a restart and the loss of the engine's own record (the
  // steps are in packages/runner/test/conversation-acceptance.ts)
  it("goes on with the conversation after a stop, a held call and a restart, and says so when its record is gone", async () => {
    await runConversationAcceptance(open);
    // Hang guard (D-471): as the first one's above: two service starts with the engine's conformance suite, fewer model turns.
  }, 260_000);

  // proves D-766, spec §3.1: what a conversation has read stays counted when it goes on after a stop and a restart (the steps
  // are in packages/runner/test/conversation-acceptance.ts)
  it("still counts what the conversation has read when it goes on", async () => {
    await runHeardAcceptance(open);
    // Hang guard (D-471): as the one's above: two service starts with the engine's conformance suite, fewer model turns.
  }, 260_000);

  // proves D-749 item B4 and architecture §5.6: level Basic works on this engine (the steps are in packages/runner/test/basic-acceptance.ts)
  it("works where nothing holds a program, and asks for each command, word for word", async () => {
    await runBasicAcceptance(open);
    // Hang guard (D-471): as the skill's above: one service start with the engine's conformance suite, fewer model turns.
  }, 260_000);
});
