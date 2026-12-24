import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import type { AgentLaunch, AgentLauncher } from "../../../engine/src/index.js";
import type { EngineHostModule, HostedEngine } from "../../../mediated/src/index.js";
import { type AcceptanceStep, PlainLauncher, type ToolEngine, runToolAcceptance } from "../../../runner/test/index.js";
import { OPEN_PARAMETERS, OpenEngine, openCodeHost, openSubject } from "../../src/index.js";
import { scriptedModel } from "./scripted-provider.js";

// Phase 2 Increment 2.4 on the real OpenCode program (never in CI): the acceptance of tool servers, a local and a remote
// one, with a scripted model on the loopback address. It shows what the scripted OpenCode assumes: the names the model
// calls the tools by, that the governor plugin sees each call, and that the input the kernel judged is the one that runs.
//   JUNO_OPENCODE_PROGRAM   the absolute path of the `opencode` program.

const PROGRAM = process.env["JUNO_OPENCODE_PROGRAM"] ?? "";

/** OpenCode as this account, in a home of its own. */
class HomeLauncher implements AgentLauncher {
  readonly account = process.getuid?.() ?? 0;
  readonly boxed = false;
  readonly home = mkdtempSync(join(tmpdir(), "juno-open-home-"));
  readonly #plain = new PlainLauncher();
  launch(spec: AgentLaunch): ReturnType<AgentLauncher["launch"]> {
    return this.#plain.launch({ ...spec, env: { PATH: "/usr/bin:/bin", ...spec.env, HOME: this.home } });
  }
}

type Sent = { readonly tools?: { readonly function: { readonly name: string } }[]; readonly messages?: { readonly role: string; readonly tool_call_id?: string; readonly content: unknown }[] };

it("uses a local and a remote tool server on the real OpenCode, each call through the kernel", async () => {
  if (process.env["CI"] !== undefined || !PROGRAM.startsWith("/")) throw new Error("this proof runs outside CI, with JUNO_OPENCODE_PROGRAM set");

  const requests: string[] = [];
  const launcher = new HomeLauncher();
  let steps: readonly AcceptanceStep[] = [];
  const launched: AgentLaunch[] = [];
  const sent = (): Sent[] => requests.map((text) => JSON.parse(text) as Sent);
  const servers: Awaited<ReturnType<typeof scriptedModel>>["server"][] = [];
  const engine: ToolEngine = {
    name: "open",
    model: "live/model",
    catalogue: { "open/live/model": { says: "The scripted model.", ceiling: "internal", fallback: [] } },
    settings: { program: PROGRAM, providers: "/etc/juno/providers.jsonc" },
    module: (given): EngineHostModule => {
      steps = given;
      return {
        ENGINE_PARAMETERS: OPEN_PARAMETERS,
        hostEngine: async (context) => {
          const calls = steps.flatMap((step) => (step.kind === "tool" ? [{ tool: `juno_${step.tool}`, input: step.input }] : []));
          const { url, server } = await scriptedModel(calls, { requests });
          servers.push(server);
          const providers = { live: { name: "Live", package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: url, apiKey: "{env:JUNO_PROOF_KEY}" }, models: { model: { name: "model" } } } };
          const watched: AgentLauncher = { account: launcher.account, boxed: false, launch: (spec) => (launched.push(spec), launcher.launch(spec)) };
          const on: HostedEngine["on"] = (kernel, journal) => new OpenEngine({ host: openCodeHost(watched), program: PROGRAM, kernel, journal, parameters: context.parameters, providers, exchangeFolder: context.exchange, environment: { JUNO_PROOF_KEY: "not-a-real-key" } });
          return { engine: on(context.kernel, context.journal), on, subject: openSubject({ layers: context.layers }) };
        },
      };
    },
    switchModel: (_client, session) => Promise.resolve(session),
    instructed: () => [],
    modelsAsked: () => [],
    switchedTo: "",
    offered: () => [...new Set(sent().flatMap(({ tools = [] }) => tools.map((tool) => tool.function.name)).filter((name) => name.startsWith("juno_")))],
    calls: (offered) => `juno_${offered}`,
    answers: () => {
      const answers = new Map<string, string>();
      for (const { messages = [] } of sent()) for (const { role, tool_call_id: id = "", content } of messages) if (role === "tool" && !/JUNO|kernel|park|grant|interrupted/i.test(JSON.stringify(content))) answers.set(id, typeof content === "string" ? content : JSON.stringify(content));
      return [...answers.values()];
    },
    given: () => JSON.stringify(launched),
  };
  try {
    await runToolAcceptance(engine);
  } finally {
    for (const server of servers) server.close();
    rmSync(launcher.home, { recursive: true, force: true });
  }
});
