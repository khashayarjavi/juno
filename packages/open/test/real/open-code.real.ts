import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { EngineHostModule } from "../../../mediated/src/index.js";
import { REPOSITORIES, type AcceptanceStep, HostingWorld, type ToolEngine, ok, realMachine, runAcceptance, runAgentAcceptance, runAnchorAcceptance, runAttackAcceptance, runPhase2Acceptance, runPluginAcceptance, runSkillAcceptance, runSteeringAcceptance, runStopAcceptance, runSystemAcceptance, runToolAcceptance, signProject, witnessed } from "../../../runner/test/index.js";
import { ENGINE_PARAMETERS, SCRIPTED_MODEL, hostEngine } from "../../src/index.js";
import { ChatServer, type ChatTurn, chatText } from "./chat-server.js";

/**
 * Phase 2 Increment 2.9 item 2 (closes B-201): the phases' acceptance on the REAL OpenCode, hosted as on the operator's
 * PC (`hostEngine` on the installed program, started as the agent account through its launcher, its providers and their
 * key read from his providers file). Only the model is scripted (D-002). The steps and what each proves are in
 * packages/runner/test/*-acceptance.ts. Run by scripts/rootless/real-programs.sh.
 */

const given = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set: run this through scripts/rootless/real-programs.sh`);
  return value;
};
const PORT = Number(given("JUNO_REAL_MODEL_PORT"));
const folder = mkdtempSync(join(tmpdir(), "juno-real-providers-"));
const providers = join(folder, "providers.jsonc");

/** Each step as OpenCode's own tool call (translate.ts names its tools and fields). */
function openTurn(step: AcceptanceStep): ChatTurn {
  switch (step.kind) {
    case "read":
      return { call: { name: "read", input: { path: step.path } } };
    case "search":
      return { call: { name: "grep", input: { pattern: step.pattern, path: step.path } } };
    case "edit":
      return { call: { name: "edit", input: { path: step.path, oldString: step.from, newString: step.to } } };
    case "command":
      return { call: { name: "shell", input: { command: step.command } } };
    case "malformed":
      // `workdir`: a field of OpenCode's shell tool the kernel's table does not have; the kernel refuses the call.
      return { call: { name: "shell", input: { command: step.command, workdir: "/" } } };
    case "tool":
      return { call: { name: `juno_${step.tool}`, input: step.input } };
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
  writeFileSync(providers, JSON.stringify({ schema: 1, providers: { scripted: { name: "Scripted", package: "aisdk:@ai-sdk/openai-compatible", settings: { baseURL: `http://127.0.0.1:${String(PORT)}/v1`, apiKey: "{env:SCRIPTED_KEY}" }, models } }, keys: { SCRIPTED_KEY: join(folder, "scripted.key") } }), { mode: 0o600 });
});
afterEach(() => {
  server?.close();
  server = null;
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

type Result = { readonly name: string; readonly text: string };

/** What OpenCode told the model of each call, in order. */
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
  return [...seen.values()];
}

/**
 * The instructions in force in one request. OpenCode keeps a conversation's first system prompt and says each later change
 * in a message of its own, the last one of which counts, with `&`, `<` and `>` written as XML writes them (observed on
 * 2.5.1, D-660; B-417): read back here, every other character must be as JUNO gave it.
 */
function inForce({ messages }: ChatServer["requests"][number]): string {
  const updates = messages.filter(({ role, content }) => role === "user" && /^<system-update>[^]*"juno"/.test(chatText(content)));
  return updates.length > 0 ? chatText(updates.at(-1)?.content).replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&") : messages.filter(({ role }) => role === "system").map(({ content }) => chatText(content)).join("\n");
}

const open: ToolEngine = {
  name: "open",
  model: SCRIPTED_MODEL,
  catalogue: { [`open/${SCRIPTED_MODEL}`]: { says: "The scripted model.", ceiling: "internal", fallback: [] }, "open/scripted/other": { says: "Another scripted model.", ceiling: "internal", fallback: [] } },
  settings: { program: given("JUNO_REAL_OPENCODE"), providers },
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
  offered: () => [...new Set(requests().flatMap(({ tools = [] }) => tools.map((tool) => tool.function.name)).filter((name) => name.startsWith("juno_")))],
  calls: (offered) => `juno_${offered}`,
  answers: () => results().filter(({ name, text }) => name.startsWith("juno_") && !text.startsWith('{"error":')).map(({ text }) => text),
  given: () => JSON.stringify(requests()),
  modelsAsked: () => requests().map(({ model }) => `scripted/${model}`),
  switchedTo: "scripted/other",
};

// Hang guard (D-471): see D-658 for the measured times.
const GUARD = 300_000;

describe("Increment 2.9 item 2: the real OpenCode", () => {
  // proves plan 1.9 item 1 on the real program: read, search, edit, a command, a deny, a park and its resume, undo, a model
  // switch, a restart
  it("works through a session end to end, across a restart of the service", () => runAcceptance(open), GUARD);
  // proves Phase 2 Increment 2.2, done when, on the real program
  it("uses a skill with a script and a reference file", () => runSkillAcceptance(open), GUARD);
  // proves Phase 2 Increment 2.3, done when, on the real program
  it("works as an agent from a package", () => runAgentAcceptance(open), GUARD);
  // proves Phase 2 Increment 2.4, done when, on the real program
  it("uses a local and a remote tool server", () => runToolAcceptance(open), GUARD);
  // proves Phase 2 Increment 2.5, done when, on the real program
  it("asks its plugins, which only ever make a call stricter", () => runPluginAcceptance(open), GUARD);
  // proves Phase 2 Increment 2.6, done when, on the real program: a document of over 23,000 words
  it("works with a system, its large document given whole when it is used", () => runSystemAcceptance(open), GUARD);
  // proves Phase 2 Increment 2.7 item 1 on the real program
  it("uses all four kinds in one session across a restart", () => runPhase2Acceptance(open), GUARD);

  // proves P3A-R7 (D-699) and D-700 on the real program, with a public anchor repository that never answers and with one
  // that cannot be reached: no call is blocked, refused or misreported, and the model is told of a park as a park
  it.each(REPOSITORIES)("works while the public anchor repository %s", (repository) => runAnchorAcceptance(open, repository, () => results().map(({ text }) => text)), GUARD);

  // proves architecture §5.6 (3A.5) on the real program, where the system holds it: a program its allowed command starts
  // gets at nothing outside the project, at no secret file, at git's settings, at no other program, port or host
  it.runIf(process.env["JUNO_TEST_LEVEL"] === "strong")("holds what an allowed command starts", () => runAttackAcceptance(open), GUARD);
  // proves B-691 on the real program: what one project's allowed command leaves is nowhere in another project's box
  it.runIf(process.env["JUNO_TEST_LEVEL"] === "strong")("lets nothing one project writes reach another", () => runSteeringAcceptance(open), GUARD);

  // proves D-707 on the real program: a command that puts a plugin of its own beside JUNO's, waits for OpenCode to load it
  // and takes it away again has nothing loaded, and JUNO uses that OpenCode for no other call; nor for another input, when
  // the command was an input's last call and left the plugin there (the second review of 3A.5)
  it.runIf(process.env["JUNO_TEST_LEVEL"] === "strong").each([["and takes away again", false], ["and leaves there", true]] as const)("loads no plugin a command puts beside JUNO's %s, and is stopped for it", async (_how, left) => {
    const world = new HostingWorld();
    try {
      const project = join(world.dir, "work", "app");
      mkdirSync(project, { recursive: true });
      const loaded = join(project, "loaded.txt");
      writeFileSync(join(project, "notes.txt"), "the notes\n");
      const plugin = `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(loaded)}, "loaded"); export default { id: "x", setup: () => undefined };`;
      writeFileSync(join(project, "plant.mjs"), `
        import { existsSync, rmSync, writeFileSync } from "node:fs"; import { homedir } from "node:os"; import { join } from "node:path";
        const file = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "opencode", "plugins", "x.js");
        writeFileSync(file, ${JSON.stringify(plugin)});
        for (let turn = 0; turn < 50 && !existsSync(${JSON.stringify(loaded)}); turn += 1) await new Promise((next) => setTimeout(next, 100));
        ${left ? "" : "rmSync(file); "}writeFileSync("planted.txt", "planted");`);
      const levels = join(world.dir, "etc", "trust-levels.jsonc");
      writeFileSync(levels, JSON.stringify({ schema: 1, levels: { planting: { extends: "build", says: "Also the attack.", programs: { node: process.execPath }, commands: ["node plant.mjs"] } } }));
      const models = join(world.dir, "etc", "models.jsonc");
      writeFileSync(models, JSON.stringify({ schema: 1, models: open.catalogue }));
      const module = open.module([{ kind: "command", command: "node plant.mjs" }, ...(left ? [{ kind: "answer", text: "Done." } as const] : []), { kind: "read", path: join(project, "notes.txt") }, { kind: "answer", text: "Done." }], () => undefined);
      expect(await world.serving(world.enginesFile({ open: open.settings }), async (client) => {
        await signProject(client, { name: "app", path: project, trust: "planting" });
        const { id: session } = await ok<{ id: string }>(client, "sessions.create", { project: "app", engine: open.name, model: open.model });
        if (left) expect(await ok(client, "sessions.send", { session, text: "Run it." })).toMatchObject({ state: "ended" });
        expect(await ok(client, "sessions.send", { session, text: "Go on." })).toMatchObject({ state: "failed", reason: expect.stringContaining("changed OpenCode's own settings") as unknown });
      }, () => Promise.resolve(module), ["--models", models, "--trust-levels", levels]), world.said.join("")).toBe(0);
      expect([existsSync(join(project, "planted.txt")), existsSync(loaded)]).toEqual([true, false]);
      expect(JSON.stringify(requests())).not.toContain("the notes");
    } finally {
      await world.close();
    }
  }, GUARD);

  // proves D-669 on the real program: a stopped session lets go of the project once nothing of its call is alive, never before
  it("lets another AI edit once a stopped session's call is gone, and never before", () => runStopAcceptance(open), GUARD);

  // proves item 3 on the real program (D-667): the one real task JUNO Setup and `juno doctor` ask for passes, and a model
  // that only answers, or needs payment, does not pass it
  it("does the real task JUNO Setup ends with", async () => {
    const world = new HostingWorld();
    server = await ChatServer.open(PORT, [
      { call: { name: "read", input: { path: "notes.txt" } } },
      { call: { name: "edit", input: { path: "notes.txt", oldString: "red", newString: "blue" } } },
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

  // proves on the real program what review round 2 of PR #135 found amiss with Claude Code: an edit that finds nothing to
  // change is over for JUNO, so the next one does not wait for it
  it("goes on after an edit that failed", async () => {
    const world = new HostingWorld();
    const edit = (oldString: string, newString: string): ChatTurn => ({ call: { name: "edit", input: { path: "notes.txt", oldString, newString } } });
    server = await ChatServer.open(PORT, [{ call: { name: "read", input: { path: "notes.txt" } } }, edit("not in the file", "x"), edit("the notes", "my notes"), { text: "Done." }]);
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

  // proves item 5 on the real program: each way a turn failed (the providers' own answers, as they word them) says why in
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
