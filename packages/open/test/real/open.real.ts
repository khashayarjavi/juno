import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { EngineHostModule } from "../../../mediated/src/index.js";
import { REPOSITORIES, type AcceptanceStep, HostingWorld, type ToolEngine, ok, realMachine, runAcceptance, runAgentAcceptance, runAnchorAcceptance, runAttackAcceptance, runBasicAcceptance, runPhase2Acceptance, runConversationAcceptance, runHeldAcceptance, runInstallAcceptance, runPluginAcceptance, runSkillAcceptance, runSteeringAcceptance, runStopAcceptance, runSystemAcceptance, runToolAcceptance, signProject, witnessed } from "../../../runner/test/index.js";
import { ENGINE_PARAMETERS, SCRIPTED_MODEL, hostEngine } from "../../src/index.js";
import { ChatServer, type ChatTurn, chatText } from "./chat-server.js";

/**
 * Phase 2 Increment 2.9 item 2 and Phase 3A Increment 3A.9 (D-757): the phases' acceptance on JUNO's own engine, hosted
 * as on the operator's PC (`hostEngine`), its commands started by the machine's real launcher in the machine's real box,
 * and its provider asked over the machine's own network. Only the model is scripted (D-002). The steps and what each
 * proves are in packages/runner/test/*-acceptance.ts. Run by scripts/rootless/real-programs.sh.
 */

const given = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set: run this through scripts/rootless/real-programs.sh`);
  return value;
};
const PORT = Number(given("JUNO_REAL_MODEL_PORT"));
const folder = mkdtempSync(join(tmpdir(), "juno-real-providers-"));
const providers = join(folder, "providers.jsonc");

/** Each step as this engine's model calls it. */
function openTurn(step: AcceptanceStep): ChatTurn {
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
      // A field the kernel's table does not have: the kernel refuses the call.
      return { call: { name: "Bash", input: { command: step.command, workdir: "/" } } };
    case "tool":
      return { call: { name: `mcp__juno__${step.tool}`, input: step.input } };
    case "answer":
      return { text: step.text };
  }
}

let server: ChatServer | null = null;
const requests = (): ChatServer["requests"] => server?.requests ?? [];
beforeAll(async () => {
  await realMachine();
  writeFileSync(join(folder, "scripted.key"), "scripted-stand-in\n", { mode: 0o600 });
  const models = { model: { name: "Scripted model" }, other: { name: "Another scripted model" } };
  writeFileSync(providers, JSON.stringify({ schema: 1, providers: { scripted: { name: "Scripted", form: "openai", settings: { baseURL: `http://127.0.0.1:${String(PORT)}/v1`, apiKey: "{env:SCRIPTED_KEY}" }, models } }, keys: { SCRIPTED_KEY: join(folder, "scripted.key") } }), { mode: 0o600 });
});
afterEach(() => {
  server?.close();
  server = null;
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

type Result = { readonly name: string; readonly text: string };

/** What the model was told of each call since this start of the service, in order; the conversation brings the earlier ones along. */
function results(): Result[] {
  const names = new Map<string, string>();
  const seen = new Map<string, Result>();
  for (const { messages } of requests()) {
    for (const message of messages) {
      for (const call of message.tool_calls ?? []) names.set(call.id, call.function.name);
      const id = message.role === "tool" ? (message.tool_call_id ?? "") : "";
      if (id !== "" && !seen.has(id)) seen.set(id, { name: names.get(id) ?? "", text: chatText(message.content) });
    }
  }
  const earlier = new Set((requests()[0]?.messages ?? []).map(({ tool_call_id: id }) => id));
  return [...seen].flatMap(([id, result]) => (earlier.has(id) ? [] : [result]));
}

/** The instructions in force in one request. */
const inForce = ({ messages }: ChatServer["requests"][number]): string => messages.filter(({ role }) => role === "system").map(({ content }) => chatText(content)).join("\n");

const open: ToolEngine = {
  name: "open",
  model: SCRIPTED_MODEL,
  catalogue: { [`open/${SCRIPTED_MODEL}`]: { says: "The scripted model.", ceiling: "internal", fallback: [] }, "open/scripted/other": { says: "Another scripted model.", ceiling: "internal", fallback: [] } },
  settings: { providers },
  module: (steps, ran): EngineHostModule => {
    server?.close();
    server = null;
    return {
      ENGINE_PARAMETERS,
      hostEngine: async (context) => {
        // One model for every start of the service in a test, as the steps go on across them.
        server ??= await ChatServer.open(PORT, steps.map(openTurn));
        return hostEngine({ ...context, kernel: witnessed(context.kernel, ran) });
      },
    };
  },
  switchModel: async (client, session) => {
    const answer = await client.request("sessions.switch", { session, model: "scripted/other" });
    if (answer["ok"] !== true) throw new Error(`sessions.switch failed: ${JSON.stringify(answer["error"])}`);
    return session;
  },
  instructed: () => requests().map(inForce),
  offered: () => [...new Set(requests().flatMap(({ tools = [] }) => tools.map((tool) => tool.function.name)).filter((name) => name.startsWith("mcp__juno__")))],
  calls: (offered) => `mcp__juno__${offered}`,
  answers: () => results().filter(({ name, text }) => name.startsWith("mcp__juno__") && !/^JUNO (denied|parked) this call/.test(text)).map(({ text }) => text),
  given: () => JSON.stringify(requests()),
  modelsAsked: () => requests().map(({ model }) => `scripted/${model}`),
  switchedTo: "scripted/other",
};

// Hang guard (D-471): see D-658 for the measured times.
const GUARD = 300_000;

describe("Increment 3A.9: JUNO's own engine on the real machine", () => {
  // proves plan 1.9 item 1: read, search, edit, a command, a deny, a park and its resume, undo, a model
  // switch, a restart
  it("works through a session end to end, across a restart of the service", () => runAcceptance(open), GUARD);
  // proves Phase 2 Increment 2.2, done when,
  it("uses a skill with a script and a reference file", () => runSkillAcceptance(open), GUARD);
  // proves Phase 2 Increment 2.3, done when,
  it("works as an agent from a package", () => runAgentAcceptance(open), GUARD);
  // proves Phase 2 Increment 2.4, done when,
  it("uses a local and a remote tool server", () => runToolAcceptance(open), GUARD);
  // proves Phase 2 Increment 2.5, done when,
  it("asks its plugins, which only ever make a call stricter", () => runPluginAcceptance(open), GUARD);
  // proves Phase 2 Increment 2.6, done when,: a document of over 23,000 words
  it("works with a system, its large document given whole when it is used", () => runSystemAcceptance(open), GUARD);
  // proves Phase 2 Increment 2.7 item 1
  it("uses all four kinds in one session across a restart", () => runPhase2Acceptance(open), GUARD);

  // proves P3A-R7 (D-699) and D-700, with a public anchor repository that never answers and with one
  // that cannot be reached: no call is blocked, refused or misreported, and the model is told of a park as a park
  it.each(REPOSITORIES)("works while the public anchor repository %s", (repository) => runAnchorAcceptance(open, repository, () => results().map(({ text }) => text)), GUARD);

  // proves architecture §5.6 (3A.5), where the system holds it: a program its allowed command starts
  // gets at nothing outside the project, at no secret file, at git's settings, at no other program, port or host
  it.runIf(process.env["JUNO_TEST_LEVEL"] === "strong")("holds what an allowed command starts", () => runAttackAcceptance(open), GUARD);
  // proves B-691: what one project's allowed command leaves is nowhere in another project's box
  it.runIf(process.env["JUNO_TEST_LEVEL"] === "strong")("lets nothing one project writes reach another", () => runSteeringAcceptance(open), GUARD);

  // proves D-749 item B4 and architecture §5.6, on a machine whose system holds nothing
  it.runIf(process.env["JUNO_TEST_LEVEL"] === "basic")("works where nothing holds a program, and asks for each command, word for word", () => runBasicAcceptance(open), GUARD);

  // proves D-766 on the real program's own record of a conversation
  it("goes on with the conversation after a stop, a held call and a restart, and says so when its record is gone", () => runConversationAcceptance(open), GUARD);

  // proves D-769: npm itself brings packages from its real registry, and nothing else of the internet is open to a command
  it.runIf(process.env["JUNO_TEST_LEVEL"] === "strong")("lets an allowed install reach the package registry, and nothing else", () => runInstallAcceptance(open), GUARD);

  // proves D-764: a command no trust level lists runs once he allows it, by its own name
  it("lets him allow a held command once or always, or go on without it", () => runHeldAcceptance(open), GUARD);

  // proves D-669: a stopped session lets go of the project once nothing of its call is alive, never before
  it("lets another AI edit once a stopped session's call is gone, and never before", () => runStopAcceptance(open), GUARD);

  // proves item 3 (D-667): the one real task JUNO Setup and `juno doctor` ask for passes, and a model
  // that only answers, or needs payment, does not pass it
  it("does the real task JUNO Setup ends with", async () => {
    const world = new HostingWorld();
    server = await ChatServer.open(PORT, [
      { call: { name: "Read", input: { file_path: "notes.txt" } } },
      { call: { name: "Edit", input: { file_path: "notes.txt", old_string: "red", new_string: "blue" } } },
      { text: "done" },
      { text: "Done, I read and edited it." },
      { error: { status: 402, body: { error: { message: "Insufficient credits.", code: 402 } } } },
    ]);
    try {
      const models = join(world.dir, "etc", "models.jsonc");
      writeFileSync(models, JSON.stringify({ schema: 1, models: open.catalogue }));
      expect(await world.serving(world.enginesFile({ open: open.settings }), async (client) => {
        const task = { engine: "open", seconds: 120 };
        expect(await ok(client, "engines.check", task)).toEqual({ set_up: true, ok: true, model: SCRIPTED_MODEL, steps: { read: true, edit: true, undo: true }, says: `${SCRIPTED_MODEL} did a real task: it read a file, edited it and undid the edit` });
        expect(await ok(client, "engines.check", task)).toMatchObject({ set_up: true, ok: false, says: expect.stringContaining("did not read the file") as unknown });
        expect(await ok(client, "engines.check", task)).toMatchObject({ set_up: true, ok: false, says: expect.stringMatching(/needs payment.*Insufficient credits/) as unknown });
      }, () => Promise.resolve({ ENGINE_PARAMETERS, hostEngine }), ["--models", models]), world.said.join("")).toBe(0);
    } finally {
      await world.close();
    }
  }, GUARD);

  // proves what review round 2 of PR #135 found amiss with Claude Code: an edit that finds nothing to
  // change is over for JUNO, so the next one does not wait for it
  it("goes on after an edit that failed", async () => {
    const world = new HostingWorld();
    const edit = (from: string, to: string): ChatTurn => ({ call: { name: "Edit", input: { file_path: "notes.txt", old_string: from, new_string: to } } });
    server = await ChatServer.open(PORT, [{ call: { name: "Read", input: { file_path: "notes.txt" } } }, edit("not in the file", "x"), edit("the notes", "my notes"), { text: "Done." }]);
    try {
      const project = join(world.dir, "work", "app");
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, "notes.txt"), "the notes\n");
      const models = join(world.dir, "etc", "models.jsonc");
      writeFileSync(models, JSON.stringify({ schema: 1, models: open.catalogue }));
      expect(await world.serving(world.enginesFile({ open: open.settings }), async (client) => {
        await signProject(client, { name: "app", path: project, trust: "build" });
        const { id: session } = await ok<{ id: string }>(client, "sessions.create", { project: "app", engine: "open", model: SCRIPTED_MODEL });
        expect(await ok(client, "sessions.send", { session, text: "Edit my notes." })).toMatchObject({ state: "ended" });
        expect(readFileSync(join(project, "notes.txt"), "utf8"), JSON.stringify(results())).toBe("my notes\n");
      }, () => Promise.resolve({ ENGINE_PARAMETERS, hostEngine }), ["--models", models]), world.said.join("")).toBe(0);
    } finally {
      await world.close();
    }
  }, GUARD);

  // proves item 5: each way a turn failed (the providers' own answers, as they word them) says why in
  // plain words and what to do, and the same conversation takes the next message
  it("says why a turn failed, and goes on after it", async () => {
    const world = new HostingWorld();
    server = await ChatServer.open(PORT, [
      { error: { status: 429, body: [{ error: { code: 429, message: "You exceeded your current quota, please check your plan and billing details. * Quota exceeded for metric: generate_content_free_tier_requests, limit: 0, model: gemini-4-carbon", status: "RESOURCE_EXHAUSTED" } }] } },
      { error: { status: 402, body: { error: { message: "Insufficient credits. Add more using https://openrouter.ai/settings/credits", code: 402 } } } },
      { error: { status: 401, body: { error: { message: "Incorrect API key provided: scripted-stand-in" } } } },
      { text: "" },
      { text: "Here again." },
    ]);
    try {
      const project = join(world.dir, "work", "app");
      mkdirSync(project, { recursive: true });
      const models = join(world.dir, "etc", "models.jsonc");
      writeFileSync(models, JSON.stringify({ schema: 1, models: open.catalogue }));
      expect(await world.serving(world.enginesFile({ open: open.settings }), async (client) => {
        await signProject(client, { name: "app", path: project, trust: "build" });
        const { id: session } = await ok<{ id: string }>(client, "sessions.create", { project: "app", engine: "open", model: SCRIPTED_MODEL });
        const reasons: (string | null)[] = [];
        for (const state of ["failed", "failed", "failed", "failed", "ended"]) {
          const sent = await ok<{ state: string; reason: string | null }>(client, "sessions.send", { session, text: "Hello" });
          expect(sent.state, sent.reason ?? "").toBe(state);
          reasons.push(sent.reason);
        }
        expect(reasons).toEqual([/needs payment.*limit: 0/, /needs payment.*Insufficient credits/, /did not accept.*\(the key\)/, /answered with nothing/].map((words) => expect.stringMatching(words) as unknown).concat(null));
        const history = JSON.stringify(await ok(client, "sessions.history", { session }));
        expect(history).not.toContain("scripted-stand-in");
        // The refused turns counted nothing, so no "(0 in, 0 out)" is said of one.
        expect(history).not.toMatch(/"tokens_in":0,"tokens_out":0/);
      }, () => Promise.resolve({ ENGINE_PARAMETERS, hostEngine }), ["--models", models]), world.said.join("")).toBe(0);
    } finally {
      await world.close();
    }
  }, GUARD);
});
