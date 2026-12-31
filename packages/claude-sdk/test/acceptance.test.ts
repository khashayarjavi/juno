import { readFileSync, writeFileSync } from "node:fs";
import { describe, it } from "vitest";
import { RecordingLauncher } from "../../engine/src/index.js";
import type { EngineHostModule, HostedEngine } from "../../mediated/src/index.js";
import { type AcceptanceRan, type AcceptanceStep, type ToolEngine, runAcceptance, runAgentAcceptance, runBasicAcceptance, runConversationAcceptance, runDeleteAcceptance, runHeardAcceptance, runHeldAcceptance, runPhase2Acceptance, runPluginAcceptance, runSkillAcceptance, runSystemAcceptance, runToolAcceptance } from "../../runner/test/index.js";
import { CLAUDE_SDK_MODEL, CLAUDE_SDK_PARAMETERS, CLAUDE_SDK_PROVIDER, COMMAND_TOOL, ClaudeSdkEngine, type FakeCall, FakeClaudeSdk, type FakeTurn, claudeSdkSubject } from "../src/index.js";

/**
 * Phase 1 Increment 1.9 item 1 (D-556): the phase's acceptance on engine `claude-sdk`, hosted by the real service on
 * the scripted Claude Agent SDK transport (D-002), every tool use through the engine's hooks to the kernel. The steps
 * and what each proves are in packages/runner/test/acceptance.ts.
 */

const USAGE = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

/** Each step as Claude Code's tool use. */
function claudeCall(step: AcceptanceStep, at: number): FakeCall | null {
  const id = `toolu_${String(at)}`;
  switch (step.kind) {
    case "read":
      return { id, name: "Read", input: { file_path: step.path } };
    case "search":
      return { id, name: "Grep", input: { pattern: step.pattern, path: step.path } };
    case "edit":
      return { id, name: "Edit", input: { file_path: step.path, old_string: step.from, new_string: step.to } };
    case "command":
      return { id, name: COMMAND_TOOL, input: { command: step.command } };
    case "malformed":
      // `mode`: a field the kernel's Bash entry does not have; the kernel refuses the call.
      return { id, name: COMMAND_TOOL, input: { command: step.command, mode: "fast" } };
    case "tool":
      return { id, name: `mcp__juno__${step.tool}`, input: step.input };
    case "answer":
      return null;
  }
}

/** What Claude Code's own tool does with an allowed call, on the host's files; each run reported as the witness. */
function effect(ran: (what: AcceptanceRan) => void): (call: FakeCall, input: Readonly<Record<string, unknown>>) => void {
  return (call, input) => {
    switch (call.name) {
      case "Read":
        ran({ kind: "read", detail: String(input["file_path"]) });
        return;
      case "Grep":
        ran({ kind: "search", detail: String(input["pattern"]) });
        return;
      case "Edit": {
        const path = String(input["file_path"]);
        writeFileSync(path, readFileSync(path, "utf8").replace(String(input["old_string"]), String(input["new_string"])));
        ran({ kind: "edit", detail: path });
        return;
      }
      case COMMAND_TOOL:
        ran({ kind: "command", detail: String(input["command"]) });
        return;
      default:
        ran({ kind: "malformed", detail: call.name });
    }
  };
}

let fake: FakeClaudeSdk | null = null;

const claude: ToolEngine = {
  name: "claude-sdk",
  model: CLAUDE_SDK_PROVIDER,
  // The shipped catalogue lists `claude-sdk/claude` (D-540); nothing more is needed.
  catalogue: {},
  settings: { sdk: "/opt/claude-agent-sdk/sdk.mjs", program: "/opt/claude-code/bin/claude" },
  module: (steps, ran): EngineHostModule => {
    const turns: FakeTurn[] = steps.map((step, at) => {
      const call = claudeCall(step, at);
      return call === null ? { calls: [], usage: USAGE, text: step.kind === "answer" ? step.text : "" } : { calls: [call], usage: USAGE };
    });
    const sdk = new FakeClaudeSdk(turns, effect(ran));
    fake = sdk;
    return {
      ENGINE_PARAMETERS: CLAUDE_SDK_PARAMETERS,
      // As the package's own `hostEngine`, on the scripted SDK; Claude Code's process is a stand-in (no program, no login).
      hostEngine: (context) => {
        const on: HostedEngine["on"] = (kernel, journal) => new ClaudeSdkEngine({ sdk, kernel, journal, parameters: context.parameters, launcher: new RecordingLauncher(), program: "/opt/claude-code/bin/claude" });
        return Promise.resolve({ engine: on(context.kernel, context.journal), on, subject: claudeSdkSubject({ layers: context.layers }) });
      },
    };
  },
  // D-540, D-543: engine claude-sdk offers one model, `claude`; the Claude model is the session's parameter
  // `engine.claude_sdk.model` (not hot: the session's next run takes it, here the run the resume starts after the restart).
  switchModel: async (client, session) => {
    const answer = await client.request("parameters.set", { scope: "session", target: session, id: CLAUDE_SDK_MODEL.id, value: "opus" });
    if (answer["ok"] !== true) throw new Error(`parameters.set failed: ${JSON.stringify(answer["error"])}`);
    return session;
  },
  instructed: () => fake?.received.map((options) => options.systemPrompt.append ?? "") ?? [],
  offered: () => [...new Set(fake?.offered.flat().map((name) => `mcp__juno__${name}`) ?? [])],
  calls: (offered) => `mcp__juno__${offered}`,
  answers: () => fake?.served.map(({ content }) => (content as { text: string }[])[0]?.text ?? "") ?? [],
  given: () => JSON.stringify([fake?.received ?? [], fake?.heard ?? []]),
  modelsAsked: () => fake?.received.map((options) => String(options.model)) ?? [],
  switchedTo: "opus",
};

describe("Increment 1.9 item 1: Phase 1's acceptance on engine claude-sdk (D-556)", () => {
  // proves plan 1.9 item 1 on engine claude-sdk: a build project; read, search, edit, the test command; a deny; a park
  // resumed after the operator's grant; undo; a model switch; a restart mid-session and its resume; the journal verifies
  it("works through a session end to end, across a restart of the service", async () => {
    await runAcceptance(claude);
    // Hang guard (D-471): two service starts, each running the engine's whole conformance suite, and 12 model turns.
    // Measured: 7.6 s with this file and its claude-sdk/open twin sharing one CPU with a busy loop (about a third of a
    // CPU each). verify-slow holds every test process together to half of one CPU, shared by up to 4 vitest workers (an
    // eighth each): 7.6 s x (1/3) / (1/8) = 20.3 s, about 3 times that is 61 s, rounded up to 90 s.
    // On Windows 11 ARM64 (run 51889956269): 48.4 s; 3 times that is 145 s, rounded up to 150 s (D-774).
  }, 150_000);

  // proves Phase 2 Increment 2.2, done when, and P2-R1, P2-R2, P2-R4, on engine claude-sdk (the steps are in
  // packages/runner/test/skill-acceptance.ts)
  it("uses a skill with a script and a reference file, whose allowed-tools gives it nothing", async () => {
    await runSkillAcceptance(claude);
    // Hang guard (D-471): two service starts with the engine's conformance suite, as above, and fewer model turns.
    // On Windows Server 2025 (run 51906216846): 58.2 s; 3 times that is 175 s, rounded up to 180 s (D-774).
  }, 180_000);

  // proves Phase 2 Increment 2.3, done when, on engine claude-sdk (the steps are in packages/runner/test/agent-acceptance.ts)
  it("works as an agent from a package, which gains nothing by asking for more than the grant", async () => {
    await runAgentAcceptance(claude);
    // Hang guard (D-471): as the skill's above: two service starts with the engine's conformance suite, fewer model turns.
    // On Windows Server 2025 (run 51889732432): 45.8 s; 3 times that is 137 s, rounded up to 140 s (D-774).
  }, 140_000);

  // proves Phase 2 Increment 2.4, done when, and its items 1 to 4 and 6, on engine claude-sdk (the steps are in
  // packages/runner/test/tool-acceptance.ts)
  it("uses a local and a remote tool server, each call through the kernel, each key only at its server", async () => {
    await runToolAcceptance(claude);
    // Hang guard (D-471): as the skill's above: one service start with the engine's conformance suite, fewer model turns.
    // On Windows Server 2025 (run 51906216846): 30.9 s; 3 times that is 93 s, rounded up to 100 s (D-774).
  }, 100_000);

  // proves Phase 2 Increment 2.5, done when, on engine claude-sdk: the monotonic rule and what each point does, in a whole session (the
  // steps are in packages/runner/test/plugin-acceptance.ts)
  it("asks its plugins, which only ever make a call stricter, and turns them off", async () => {
    await runPluginAcceptance(claude);
    // Hang guard (D-471): as the skill's above: one service start with the engine's conformance suite, fewer model turns.
    // On Windows 11 ARM64 (run 51889956269): 32.5 s; 3 times that is 98 s, rounded up to 100 s (D-774).
  }, 100_000);

  // proves Phase 2 Increment 2.6, done when, on engine claude-sdk: an invented system with a document of over 23,000 words (the
  // steps are in packages/runner/test/system-acceptance.ts)
  it("works with a system, its large document given whole when it is used and not at all where it does not fit", async () => {
    await runSystemAcceptance(claude);
    // Hang guard (D-471): as the skill's above: two service starts with the engine's conformance suite, fewer model turns.
    // On Windows 11 ARM64 (run 51856357886): 44.9 s; 3 times that is 135 s, rounded up to 140 s (D-774).
  }, 140_000);

  // proves Phase 2 Increment 2.7 item 1 on engine claude-sdk: a skill, a tool server, a restricting plugin and a system in one
  // session, across a restart, an upgrade and a step back, and nothing of them left (the steps are in
  // packages/runner/test/phase-2-acceptance.ts)
  it("uses all four kinds in one session across a restart, and is as it was once they are removed", async () => {
    await runPhase2Acceptance(claude);
    // Hang guard (D-471): four service starts, each with the engine's conformance suite. Measured: 11.7 s on
    // claude-sdk and 11.6 s on open, this file and its twin sharing one CPU with a busy loop (a third of a CPU each).
    // At an eighth, as verify-slow gives each worker: 11.7 s x (1/3) / (1/8) = 31.2 s; 3 times that is 94 s, rounded up to 120 s.
    // On Windows 11 ARM64 (run 51889956269): 90.7 s; 3 times that is 272 s, rounded up to 280 s (D-774).
  }, 280_000);

  // proves D-764: what no trust level lists may be allowed once or always, or declined, and the work goes on (the steps are
  // in packages/runner/test/held-acceptance.ts)
  it("lets him allow a held command once or always, or go on without it", async () => {
    await runHeldAcceptance(claude);
    // Hang guard (D-471): as the basic one's below: one service start with the engine's conformance suite, few model turns.
    // On Windows Server 2025 (run 51902144602, first attempt): 72.3 s; 3 times that is 217 s, rounded up to 220 s (D-774).
  }, 220_000);

  // proves D-766: a conversation goes on after a stop, a held call, a restart and the loss of the engine's own record (the
  // steps are in packages/runner/test/conversation-acceptance.ts)
  it("goes on with the conversation after a stop, a held call and a restart, and says so when its record is gone", async () => {
    await runConversationAcceptance(claude);
    // Hang guard (D-471): as the first one's above: two service starts with the engine's conformance suite, fewer model turns.
    // On Windows Server 2025 (run 51896639915): 40.8 s; 3 times that is 122 s, rounded up to 130 s (D-774).
  }, 130_000);

  // proves D-766, spec §3.1: what a conversation has read stays counted when it goes on after a stop and a restart (the steps
  // are in packages/runner/test/conversation-acceptance.ts)
  it("still counts what the conversation has read when it goes on", async () => {
    await runHeardAcceptance(claude);
    // Hang guard (D-471): as the one's above: two service starts with the engine's conformance suite, fewer model turns.
    // On Windows Server 2025 (run 51896639915): 47.9 s; 3 times that is 144 s, rounded up to 150 s (D-774).
  }, 150_000);

  // proves D-794 to D-796 on engine claude-sdk (the steps are in packages/runner/test/delete-acceptance.ts). This world
  // holds no program in a sandbox, so Claude Code's own records are another account's, and JUNO says they may remain.
  it("deletes a conversation for good, and says what it could not reach", async () => {
    await runDeleteAcceptance(claude, [], "cannot open here");
    // Hang guard (D-471): as the one's above: two service starts with the engine's conformance suite, few model turns.
    // Taken from the conversation one's (130 s); measure on Windows and record it here.
  }, 130_000);

  // proves D-749 item B4 and architecture §5.6: level Basic works on this engine (the steps are in packages/runner/test/basic-acceptance.ts)
  it("works where nothing holds a program, and asks for each command, word for word", async () => {
    await runBasicAcceptance(claude);
    // Hang guard (D-471): as the skill's above: one service start with the engine's conformance suite, fewer model turns.
    // On Windows Server 2025 (run 51886410086): 44.0 s; 3 times that is 132 s, rounded up to 140 s (D-774).
  }, 140_000);
});
