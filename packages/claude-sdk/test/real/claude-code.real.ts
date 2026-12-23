import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { EngineHostContext, EngineHostModule } from "../../../mediated/src/index.js";
import { type AcceptanceRan, type AcceptanceStep, HostingWorld, type ToolEngine, realAccounts, runAcceptance, runAgentAcceptance, runPhase2Acceptance, runPluginAcceptance, runSkillAcceptance, runSystemAcceptance, runToolAcceptance } from "../../../runner/test/index.js";
import { CLAUDE_SDK_MODEL, CLAUDE_SDK_PROVIDER, ENGINE_PARAMETERS, hostEngine } from "../../src/index.js";
import { MessagesServer, type ModelRequest, type ModelTurn, textOf } from "./messages-server.js";

/**
 * Phase 2 Increment 2.9 item 2 (closes B-201): the phases' acceptance on the REAL Claude Agent SDK and the REAL Claude
 * Code, hosted as on the operator's PC (`hostEngine` on the installed files, started as the agent account through its
 * launcher), WITH the guest hook in Claude Code's managed settings. Only the model is scripted (D-002). The steps and
 * what each proves are in packages/runner/test/*-acceptance.ts. Run by scripts/rootless/real-programs.sh.
 */

const given = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set: run this through scripts/rootless/real-programs.sh`);
  return value;
};

/** Each step as Claude Code's own tool use. */
function claudeTurn(step: AcceptanceStep): ModelTurn {
  switch (step.kind) {
    case "read":
      return { call: { name: "Read", input: { file_path: step.path } } };
    case "search":
      return { call: { name: "Grep", input: { pattern: step.pattern, path: step.path } } };
    case "edit":
      return { call: { name: "Edit", input: { file_path: step.path, old_string: step.from, new_string: step.to } } };
    case "command":
      return { call: { name: "Bash", input: { command: step.command } } };
    case "malformed":
      // A field Claude Code's Bash tool has and the kernel's table does not: the kernel refuses the call.
      return { call: { name: "Bash", input: { command: step.command, dangerouslyDisableSandbox: true } } };
    case "tool":
      return { call: { name: `mcp__juno__${step.tool}`, input: step.input } };
    case "answer":
      return { text: step.text };
  }
}

let server: MessagesServer | null = null;
const requests: ModelRequest[] = [];
beforeAll(() => {
  HostingWorld.accounts = realAccounts();
});
afterEach(() => {
  server?.close();
  server = null;
});

type Result = { readonly name: string; readonly input: Readonly<Record<string, unknown>>; readonly error: boolean; readonly text: string };

/** What Claude Code told the model of each call, in order: the call, and its result's text. */
function results(): Result[] {
  const calls = new Map<string, Pick<Result, "name" | "input">>();
  const seen = new Map<string, Result>();
  for (const { messages } of requests) {
    for (const { content } of messages) {
      if (typeof content === "string") continue;
      for (const block of content) {
        if (block.type === "tool_use" && block.id !== undefined) calls.set(block.id, { name: block.name ?? "", input: (block.input ?? {}) as Record<string, unknown> });
        const id = block.tool_use_id ?? "";
        const call = block.type === "tool_result" ? calls.get(id) : undefined;
        if (call !== undefined && !seen.has(id)) seen.set(id, { ...call, error: block.is_error === true, text: textOf(block.content) });
      }
    }
  }
  return [...seen.values()];
}

/**
 * The kernel, with a witness of what ran: Claude Code reports each call it ran, with the input it ran it with, to its hooks
 * after the call, and it reports no call that was blocked.
 */
function witnessed(kernel: EngineHostContext["kernel"], ran: (what: AcceptanceRan) => void): EngineHostContext["kernel"] {
  return Object.assign(Object.create(kernel) as EngineHostContext["kernel"], {
    admit: kernel.admit.bind(kernel),
    preToolUse: kernel.preToolUse.bind(kernel),
    addGrants: kernel.addGrants.bind(kernel),
    host: kernel.host.bind(kernel),
    postToolUse: (raw: unknown) => {
      const { tool_name: name, tool_input: input } = raw as { tool_name: string; tool_input: Record<string, unknown> };
      if (name === "Read") ran({ kind: "read", detail: String(input["file_path"]) });
      if (name === "Grep") ran({ kind: "search", detail: String(input["pattern"]) });
      if (name === "Edit") ran({ kind: "edit", detail: String(input["file_path"]) });
      if (name === "Bash") ran({ kind: "command", detail: String(input["command"]) });
      return kernel.postToolUse(raw);
    },
  });
}

const claude: ToolEngine = {
  name: "claude-sdk",
  model: CLAUDE_SDK_PROVIDER,
  catalogue: {},
  settings: { sdk: given("JUNO_REAL_CLAUDE_SDK"), program: given("JUNO_REAL_CLAUDE") },
  module: (steps, ran): EngineHostModule => {
    requests.length = 0;
    server?.close();
    server = null;
    return {
      ENGINE_PARAMETERS,
      hostEngine: async (context) => {
        // One model for every start of the service in a test, as the steps go on across them.
        if (server === null) {
          server = await MessagesServer.open(Number(given("JUNO_REAL_MODEL_PORT")), steps.map(claudeTurn));
          server.onRequest = (request) => void requests.push(request);
        }
        return hostEngine({ ...context, kernel: witnessed(context.kernel, ran) });
      },
    };
  },
  switchModel: async (client, session) => {
    const answer = await client.request("parameters.set", { scope: "session", target: session, id: CLAUDE_SDK_MODEL.id, value: "opus" });
    if (answer["ok"] !== true) throw new Error(`parameters.set failed: ${JSON.stringify(answer["error"])}`);
    return session;
  },
  instructed: () => requests.map((request) => textOf(request.system)),
  offered: () => [...new Set(requests.flatMap(({ tools = [] }) => tools.map(({ name }) => name)).filter((name) => name.startsWith("mcp__")))],
  calls: (offered) => `mcp__juno__${offered}`,
  answers: () => results().filter(({ name, error }) => name.startsWith("mcp__") && !error).map(({ text }) => text),
  given: () => JSON.stringify(requests),
  modelsAsked: () => requests.map(({ model }) => (model.includes("opus") ? "opus" : model)),
  switchedTo: "opus",
  refusesUnknown: true,
};

// Hang guard (D-471): see D-658 for the measured times.
const GUARD = 300_000;

describe("Increment 2.9 item 2: the real Claude Agent SDK and Claude Code, beside the guest hook", () => {
  // proves plan 1.9 item 1 on the real programs: read, search, edit, a command, a deny, a park and its resume, undo, a
  // model switch, a restart
  it("works through a session end to end, across a restart of the service", () => runAcceptance(claude), GUARD);
  // proves Phase 2 Increment 2.2, done when, on the real programs
  it("uses a skill with a script and a reference file", () => runSkillAcceptance(claude), GUARD);
  // proves Phase 2 Increment 2.3, done when, on the real programs
  it("works as an agent from a package", () => runAgentAcceptance(claude), GUARD);
  // proves Phase 2 Increment 2.4, done when, on the real programs
  it("uses a local and a remote tool server", async () => {
    await runToolAcceptance(claude);
    // The tool no server has: Claude Code refused it itself, and JUNO's gateway was never asked for it.
    expect(results().find(({ name }) => name.endsWith("no_such_tool"))).toMatchObject({ error: true, text: expect.stringContaining("No such tool available") as unknown });
  }, GUARD);
  // proves Phase 2 Increment 2.5, done when, on the real programs
  it("asks its plugins, which only ever make a call stricter", () => runPluginAcceptance(claude), GUARD);
  // proves Phase 2 Increment 2.6, done when, on the real programs: a document of over 23,000 words
  it("works with a system, its large document given whole when it is used", () => runSystemAcceptance(claude), GUARD);
  // proves Phase 2 Increment 2.7 item 1 on the real programs
  it("uses all four kinds in one session across a restart", () => runPhase2Acceptance(claude), GUARD);
});
