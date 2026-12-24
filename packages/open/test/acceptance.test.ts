import { readFileSync, writeFileSync } from "node:fs";
import { describe, it } from "vitest";
import { type EngineHostModule, type HostedEngine, standInBoxes } from "../../mediated/src/index.js";
import { type AcceptanceRan, type AcceptanceStep, type ToolEngine, runAcceptance, runAgentAcceptance, runPhase2Acceptance, runPluginAcceptance, runSkillAcceptance, runSystemAcceptance, runToolAcceptance } from "../../runner/test/index.js";
import { OPEN_PARAMETERS, OpenEngine, FakeOpenCode, type FakeCall, type FakeTurn, SCRIPTED_MODEL, SCRIPTED_PROVIDERS, openSubject } from "../src/index.js";

/**
 * Phase 1 Increment 1.9 item 1 (D-556): the phase's acceptance on engine `open`, hosted by the real service on the
 * scripted OpenCode (D-002), JUNO's real governor plugin loaded into it, reaching the kernel over its real channel.
 * The steps and what each proves are in packages/runner/test/acceptance.ts.
 */

const TOKENS = { input: 1, output: 1, cache: { read: 0, write: 0 } };

/** Each step as OpenCode 2.5.1's tool call (translate.ts names its tools and fields). */
function openCall(step: AcceptanceStep, at: number): FakeCall | null {
  const id = `call_${String(at)}`;
  switch (step.kind) {
    case "read":
      return { id, tool: "read", input: { path: step.path } };
    case "search":
      return { id, tool: "grep", input: { pattern: step.pattern, path: step.path } };
    case "edit":
      return { id, tool: "edit", input: { path: step.path, oldString: step.from, newString: step.to } };
    case "command":
      return { id, tool: "shell", input: { command: step.command } };
    case "malformed":
      // `workdir`: a field of OpenCode's shell tool the kernel's table does not have; the kernel refuses the call.
      return { id, tool: "shell", input: { command: step.command, workdir: "/" } };
    case "tool":
      return { id, tool: `juno_${step.tool}`, input: step.input };
    case "answer":
      return null;
  }
}

/** What OpenCode's own tool does with an allowed call, on the host's files; each run reported as the witness. */
function effect(ran: (what: AcceptanceRan) => void): (call: FakeCall, input: Readonly<Record<string, unknown>>) => void {
  return (call, input) => {
    switch (call.tool) {
      case "read":
        ran({ kind: "read", detail: String(input["path"]) });
        return;
      case "grep":
        ran({ kind: "search", detail: String(input["pattern"]) });
        return;
      case "edit": {
        const path = String(input["path"]);
        writeFileSync(path, readFileSync(path, "utf8").replace(String(input["oldString"]), String(input["newString"])));
        ran({ kind: "edit", detail: path });
        return;
      }
      case "shell":
        ran({ kind: "command", detail: String(input["command"]) });
        return;
      default:
        ran({ kind: "malformed", detail: call.tool });
    }
  };
}

let fake: FakeOpenCode | null = null;

const open: ToolEngine = {
  name: "open",
  model: SCRIPTED_MODEL,
  // The scripted provider's models, at the ceiling the project's grant reads (internal), as the operator lists his own.
  catalogue: { [`open/${SCRIPTED_MODEL}`]: { says: "The scripted model.", ceiling: "internal", fallback: [] }, "open/scripted/other": { says: "Another scripted model.", ceiling: "internal", fallback: [] } },
  settings: { program: "/opt/opencode/bin/opencode", providers: "/etc/juno/providers.jsonc" },
  module: (steps, ran): EngineHostModule => {
    const turns: FakeTurn[] = steps.map((step, at) => {
      const call = openCall(step, at);
      return call === null ? { calls: [], tokens: TOKENS, text: step.kind === "answer" ? step.text : "" } : { calls: [call], tokens: TOKENS };
    });
    const host = new FakeOpenCode(turns, effect(ran));
    fake = host;
    return {
      ENGINE_PARAMETERS: OPEN_PARAMETERS,
      // As the package's own `hostEngine`, on the scripted OpenCode and the scripted provider (no program, no key).
      hostEngine: (context) => {
        const on: HostedEngine["on"] = (kernel, journal) => new OpenEngine({ host, program: "/opt/opencode/bin/opencode", kernel, journal, parameters: context.parameters, providers: SCRIPTED_PROVIDERS, exchangeFolder: context.exchange, ...(host.boxed ? { boxes: standInBoxes } : {}), environment: { SCRIPTED_KEY: "scripted-stand-in" } });
        return Promise.resolve({ engine: on(context.kernel, context.journal), on, subject: openSubject({ layers: context.layers }) });
      },
    };
  },
  // D-542: within engine open the model changes in place; the session, its transcript and its run stay.
  switchModel: async (client, session) => {
    const answer = await client.request("sessions.switch", { session, model: "scripted/other" });
    if (answer["ok"] !== true) throw new Error(`sessions.switch failed: ${JSON.stringify(answer["error"])}`);
    return session;
  },
  instructed: () => fake?.instructed ?? [],
  offered: () => [...new Set(fake?.offered ?? [])],
  calls: (offered) => `juno_${offered}`,
  answers: () => fake?.served.map(({ content }) => (content as { text: string }[])[0]?.text ?? "") ?? [],
  given: () => JSON.stringify(fake?.launched ?? []),
  modelsAsked: () => fake?.prompted ?? [],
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
    // eighth each): 7.9 s x (1/3) / (1/8) = 21.1 s, about 3 times that is 63 s, rounded up to 90 s.
  }, 90_000);

  // proves Phase 2 Increment 2.2, done when, and P2-R1, P2-R2, P2-R4, on engine open (the steps are in
  // packages/runner/test/skill-acceptance.ts)
  it("uses a skill with a script and a reference file, whose allowed-tools gives it nothing", async () => {
    await runSkillAcceptance(open);
    // Hang guard (D-471): two service starts with the engine's conformance suite, as above, and fewer model turns.
  }, 90_000);

  // proves Phase 2 Increment 2.3, done when, on engine open (the steps are in packages/runner/test/agent-acceptance.ts)
  it("works as an agent from a package, which gains nothing by asking for more than the grant", async () => {
    await runAgentAcceptance(open);
    // Hang guard (D-471): as the skill's above: two service starts with the engine's conformance suite, fewer model turns.
  }, 90_000);

  // proves Phase 2 Increment 2.4, done when, and its items 1 to 4 and 6, on engine open (the steps are in
  // packages/runner/test/tool-acceptance.ts)
  it("uses a local and a remote tool server, each call through the kernel, each key only at its server", async () => {
    await runToolAcceptance(open);
    // Hang guard (D-471): as the skill's above: one service start with the engine's conformance suite, fewer model turns.
  }, 90_000);

  // proves Phase 2 Increment 2.5, done when, on engine open: the monotonic rule and what each point does, in a whole session (the
  // steps are in packages/runner/test/plugin-acceptance.ts)
  it("asks its plugins, which only ever make a call stricter, and turns them off", async () => {
    await runPluginAcceptance(open);
    // Hang guard (D-471): as the skill's above: one service start with the engine's conformance suite, fewer model turns.
  }, 90_000);

  // proves Phase 2 Increment 2.6, done when, on engine open: an invented system with a document of over 23,000 words (the
  // steps are in packages/runner/test/system-acceptance.ts)
  it("works with a system, its large document given whole when it is used and not at all where it does not fit", async () => {
    await runSystemAcceptance(open);
    // Hang guard (D-471): as the skill's above: two service starts with the engine's conformance suite, fewer model turns.
  }, 90_000);

  // proves Phase 2 Increment 2.7 item 1 on engine open: a skill, a tool server, a restricting plugin and a system in one
  // session, across a restart, an upgrade and a step back, and nothing of them left (the steps are in
  // packages/runner/test/phase-2-acceptance.ts)
  it("uses all four kinds in one session across a restart, and is as it was once they are removed", async () => {
    await runPhase2Acceptance(open);
    // Hang guard (D-471): four service starts, each with the engine's conformance suite. Measured: 11.7 s on
    // claude-sdk and 11.6 s on open, this file and its twin sharing one CPU with a busy loop (a third of a CPU each).
    // At an eighth, as verify-slow gives each worker: 11.7 s x (1/3) / (1/8) = 31.2 s; 3 times that is 94 s, rounded up to 120 s.
  }, 120_000);
});
