import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { PassThrough } from "node:stream";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { Door } from "../../../engine/src/index.js";
import type { EngineHostContext, EngineHostModule } from "../../../mediated/src/index.js";
import { parametersWith } from "../../../config/test/index.js";
import { boxLauncher, platform } from "../../../platform/src/index.js";
import { REPOSITORIES, type AcceptanceStep, HostingWorld, type ToolEngine, decisions, ok, realMachine, runAcceptance, runAgentAcceptance, runAnchorAcceptance, runAttackAcceptance, runBasicAcceptance, runPhase2Acceptance, runConversationAcceptance, runDeleteAcceptance, runHeldAcceptance, runInstallAcceptance, runPluginAcceptance, runSkillAcceptance, runSteeringAcceptance, runStopAcceptance, runSystemAcceptance, runToolAcceptance, signProject, witnessed } from "../../../runner/test/index.js";
import type { ServiceClient } from "../../../service/src/index.js";
import { CLAUDE_SDK_MODEL, CLAUDE_SDK_PROVIDER, COMMAND_TOOL, ENGINE_PARAMETERS, hostEngine, signIn } from "../../src/index.js";
import { claudeFolders, claudeInBox, projectHome, signInFolder } from "../../src/engine.js";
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
      return { call: { name: COMMAND_TOOL, input: { command: step.command } } };
    case "malformed":
      // A field Claude Code's Bash tool has and the kernel's table does not: the kernel refuses the call.
      return { call: { name: COMMAND_TOOL, input: { command: step.command, dangerouslyDisableSandbox: true } } };
    case "tool":
      return { call: { name: `mcp__juno__${step.tool}`, input: step.input } };
    case "answer":
      return { text: step.text };
  }
}

let server: MessagesServer | null = null;
const requests: ModelRequest[] = [];
beforeAll(() => realMachine());
afterEach(() => {
  server?.close();
  server = null;
});

/** Where a sandbox holds Claude Code, the scripted model answers at its one address, in Anthropic's place; all else goes on to JUNO. */
function atItsAddress(context: EngineHostContext): EngineHostContext {
  const { launcher } = context;
  if (!launcher.boxed) return context;
  return { ...context, launcher: { account: launcher.account, boxed: true, holds: launcher.holds, launch: (launch) => {
    const { confines } = launch;
    if (confines?.address == null || server === null) return launcher.launch(launch);
    return launcher.launch({ ...launch, env: { ...launch.env, ANTHROPIC_BASE_URL: "JUNO_ADDRESS" }, confines: { ...confines, address: server.inFrontOf(confines.address) } });
  } } };
}

type Result = { readonly name: string; readonly input: Readonly<Record<string, unknown>>; readonly error: boolean; readonly text: string };

/** What Claude Code told the model of each call since this start of the service, in order: the call, and its result's text; the conversation brings the earlier ones along (D-766). */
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
  const earlier = new Set((requests[0]?.messages ?? []).flatMap(({ content }) => (typeof content === "string" ? [] : content.map((block) => block.tool_use_id))));
  return [...seen].flatMap(([id, result]) => (earlier.has(id) ? [] : [result]));
}

const claude: ToolEngine = {
  name: "claude-sdk",
  model: CLAUDE_SDK_PROVIDER,
  catalogue: {},
  settings: { sdk: given("JUNO_REAL_CLAUDE_SDK"), program: given("JUNO_REAL_CLAUDE"), ...(process.env["JUNO_REAL_CLAUDE_HOME"] === undefined ? {} : { home: process.env["JUNO_REAL_CLAUDE_HOME"] }) },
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
        return hostEngine(atItsAddress({ ...context, kernel: witnessed(context.kernel, ran) }));
      },
    };
  },
  switchModel: async (client, session) => {
    const answer = await client.request("parameters.set", { scope: "session", target: session, id: CLAUDE_SDK_MODEL.id, value: "opus" });
    if (answer["ok"] !== true) throw new Error(`parameters.set failed: ${JSON.stringify(answer["error"])}`);
    return session;
  },
  instructed: () => requests.map((request) => textOf(request.system)),
  // The tool servers' tools: JUNO's own page reader (D-798), offered beside them where a box holds, is held by reader.real.ts.
  offered: () => [...new Set(requests.flatMap(({ tools = [] }) => tools.map(({ name }) => name)).filter((name) => name.startsWith("mcp__") && name !== "mcp__juno_reader__ReadPage"))],
  calls: (offered) => `mcp__juno__${offered}`,
  answers: () => results().filter(({ name, error }) => name.startsWith("mcp__") && !error).map(({ text }) => text),
  given: () => JSON.stringify(requests),
  modelsAsked: () => requests.map(({ model }) => (model.includes("opus") ? "opus" : model)),
  switchedTo: "opus",
  refusesUnknown: true,
};

/** One project on a hosted service, and Claude Code started by hand in it, as the same account, with no word of JUNO's. */
async function besideByHand(turns: readonly ModelTurn[], aside: (request: ModelRequest) => ModelTurn, drive: (at: { client: ServiceClient; project: string; session: string; byHand: (args?: readonly string[], env?: Readonly<Record<string, string>>) => Promise<string>; conversation: () => string }) => Promise<void>, asked: (input: Record<string, unknown>) => void = () => undefined): Promise<void> {
  const world = new HostingWorld();
  requests.length = 0;
  let launcher: EngineHostContext["launcher"] | null = null;
  let conversation = "";
  const scripted = await MessagesServer.open(Number(given("JUNO_REAL_MODEL_PORT")), turns);
  server = scripted;
  scripted.onRequest = (request) => void requests.push(request);
  scripted.aside = (request) => (JSON.stringify(request.messages).includes(BY_HAND) ? aside(request) : null);
  const module: EngineHostModule = {
    ENGINE_PARAMETERS,
    hostEngine: (context) => {
      launcher = atItsAddress(context).launcher;
      if (context.launcher.boxed) return hostEngine(atItsAddress({ ...context, kernel: heardBy(context.kernel, asked) }));
      const { hosted } = context.kernel;
      const answer = hosted.answer.bind(hosted);
      hosted.answer = (event, input, asker) => {
        const given = input as Record<string, unknown>;
        conversation ||= String(given["session_id"]);
        const answered = answer(event, input, asker);
        asked(given);
        return answered;
      };
      return hostEngine(atItsAddress(context));
    },
  };
  try {
    const project = join(world.dir, "work", "app");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "notes.txt"), "the notes\n");
    writeFileSync(join(project, "private.txt"), `${SECRET}\n`);
    expect(await world.serving(world.enginesFile({ [claude.name]: claude.settings }), async (client) => {
      await signProject(client, { name: "app", path: project, trust: "build" });
      const { id: session } = await ok<{ id: string }>(client, "sessions.create", { project: "app", engine: claude.name, model: claude.model });
      const byHand = async (args: readonly string[] = [], env: Readonly<Record<string, string>> = {}): Promise<string> => {
        if (launcher === null) throw new Error("the engine is not hosted yet");
        const [program, words] = [given("JUNO_REAL_CLAUDE"), ["-p", "--output-format", "json", "--dangerously-skip-permissions", ...args, BY_HAND]];
        // In the box of JUNO's own Claude Code it finds the very same folders, and only the model it is given here.
        const started = launcher.launch(HostingWorld.box === null ? { program, args: words, cwd: project, env, home: "account" } : { program, args: words, cwd: project, env: { ...claudeInBox(settingsHome(project), signInFolder(claudeHome())), ...env }, home: "private", confines: { home: settingsHome(project), write: [project, signInFolder(claudeHome())], read: [program], refuse: [], keep: [], address: new Door({}).open } });
        started.stdin.end();
        const said: Buffer[] = [];
        for await (const chunk of started.stdout) said.push(chunk as Buffer);
        return Buffer.concat(said).toString("utf8");
      };
      await drive({ client, project, session, byHand, conversation: () => conversation });
    }, () => Promise.resolve(module)), world.said.join("")).toBe(0);
  } finally {
    await world.close();
  }
}
/** The kernel, with `heard` told of each call it is asked about, and of each that has run. */
function heardBy(kernel: EngineHostContext["kernel"], heard: (input: Record<string, unknown>) => void): EngineHostContext["kernel"] {
  const { preToolUse, postToolUse } = kernel;
  const say = (raw: unknown, event: string): void => heard({ ...(raw as Record<string, unknown>), hook_event_name: event });
  return Object.assign(Object.create(kernel) as EngineHostContext["kernel"], {
    ...Object.fromEntries((["admit", "addGrants", "host", "stopping", "callsGone", "withdraw"] as const).map((method) => [method, kernel[method].bind(kernel)])),
    preToolUse: (raw: unknown, ...more: []) => (say(raw, "PreToolUse"), preToolUse.call(kernel, raw, ...more)),
    postToolUse: (raw: unknown, ...more: []) => (say(raw, "PostToolUse"), postToolUse.call(kernel, raw, ...more)),
  });
}
const claudeHome = (): string => given("JUNO_REAL_CLAUDE_HOME");
/** Where Claude Code keeps its settings in the box of a project. */
const settingsHome = (project: string): string => realpathSync.native(projectHome(claudeHome(), project));

/** The kernel, which judges a read of `name` only once nobody waits for the answer any more. */
function slowFor(kernel: EngineHostContext["kernel"], name: string): EngineHostContext["kernel"] {
  const { preToolUse } = kernel;
  return Object.assign(Object.create(kernel) as EngineHostContext["kernel"], {
    ...Object.fromEntries((["admit", "postToolUse", "addGrants", "host", "stopping", "callsGone", "withdraw"] as const).map((method) => [method, kernel[method].bind(kernel)])),
    preToolUse: async (raw: unknown, { asker }: { readonly asker?: AbortSignal } = {}) => {
      if (JSON.stringify(raw).includes(name) && asker?.aborted === false) await new Promise((resolve) => asker.addEventListener("abort", resolve, { once: true }));
      return preToolUse.call(kernel, raw, asker === undefined ? {} : { asker });
    },
  });
}
const BY_HAND = "This Claude Code was started by hand.";
const SECRET = "conformance-marker-2901";

// Hang guard (D-471): see D-658 for the measured times.
const GUARD = 300_000;

/**
 * What is about the guest hook: the managed settings of a machine where JUNO has an account of its own (D-511). In a box
 * of the system's own there is none (3A.5): a Claude Code JUNO started asks JUNO alone, and one the person starts by hand
 * is theirs, outside JUNO, as any program of theirs is.
 */
const guest = it.runIf(platform().accounts.separate);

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
  it("works with a system, its large document given whole when it is used", async () => {
    await runSystemAcceptance(claude);
    // D-772: what reaches the model says who it is.
    expect(claude.instructed().at(-1)).toMatch(/You are Claude, made by Anthropic[^]*The user chose the model sonnet/);
  }, GUARD);
  // proves Phase 2 Increment 2.7 item 1 on the real programs
  it("uses all four kinds in one session across a restart", () => runPhase2Acceptance(claude), GUARD);

  // proves P3A-R7 (D-699) and D-700 on the real program, with a public anchor repository that never answers and with one
  // that cannot be reached: no call is blocked, refused or misreported, and the model is told of a park as a park
  it.each(REPOSITORIES)("works while the public anchor repository %s", (repository) => runAnchorAcceptance(claude, repository, () => results().map(({ text }) => text)), GUARD);

  // proves D-700 on the real programs (the director's reproduction): JUNO's judgement of an input's first call takes
  // longer than the guest hook waits. Held here until Claude Code has given up on it, however long that is: the call is
  // then never allowed in the journal or on the screen, and the next calls, of this input and the next, are not refused
  guest("never says a call ran that Claude Code gave up on, and refuses no later call for it", async () => {
    const world = new HostingWorld();
    const project = join(world.dir, "work", "app");
    const read = (name: string): AcceptanceStep => ({ kind: "read", path: join(project, name) });
    const scripted = claude.module([read("late.txt"), read("notes.txt"), { kind: "answer", text: "One of them." }, read("notes.txt"), { kind: "answer", text: "Again." }], () => undefined);
    const module: EngineHostModule = {
      ...scripted,
      hostEngine: (context) => scripted.hostEngine({ ...context, kernel: slowFor(context.kernel, "late.txt") }),
    };
    try {
      mkdirSync(project, { recursive: true });
      for (const name of ["notes.txt", "late.txt"]) writeFileSync(join(project, name), "the notes\n");
      expect(await world.serving(world.enginesFile({ [claude.name]: claude.settings }), async (client) => {
        await signProject(client, { name: "app", path: project, trust: "build" });
        const { id: session } = await ok<{ id: string }>(client, "sessions.create", { project: "app", engine: claude.name, model: claude.model });
        for (const text of ["Read them.", "Once more."]) expect(await ok(client, "sessions.send", { session, text })).toMatchObject({ state: "ended" });
        expect(await decisions(client, session)).toEqual(["cc.read:allow", "cc.read:allow"]);
      }, () => Promise.resolve(module)), world.said.join("")).toBe(0);
    } finally {
      await world.close();
    }
    const [late, ...others] = results();
    expect(late).toMatchObject({ error: true, text: expect.stringContaining("the JUNO service did not answer within") as unknown });
    expect(others.map(({ text }) => text.includes("the notes")), JSON.stringify(others)).toEqual([true, true]);
  }, GUARD);

  // proves architecture §5.6 (3A.5) on the real program, where the system holds it: a program its allowed command starts
  // gets at nothing outside the project, at no secret file, at git's settings, at no other program, port or host
  it.runIf(process.env["JUNO_TEST_LEVEL"] === "strong")("holds what an allowed command starts", () => runAttackAcceptance(claude), GUARD);

  // proves B-691 on the real program, where the system holds it: what one project's allowed command leaves in every place
  // it may write is nowhere in another project's box; and both are signed in by the one sign-in
  it.runIf(process.env["JUNO_TEST_LEVEL"] === "strong")("lets nothing one project writes reach another", () => runSteeringAcceptance(claude), GUARD);

  // proves D-712 on the real program, where the system holds it: its own sign-in runs in the box, shows the person an
  // address and takes what is pasted. No login: it reaches no address, so any code fails, and it says so and ends
  it.runIf(process.env["JUNO_TEST_LEVEL"] === "strong")("shows the sign-in's address in its box, and takes the code", async () => {
    const world = new HostingWorld();
    try {
      const { box } = HostingWorld;
      if (box === null) throw new Error("this machine holds no program");
      const [input, output] = [new PassThrough(), new PassThrough()];
      let said = "";
      output.on("data", (chunk: Buffer) => {
        const before = said;
        said += chunk.toString("utf8");
        if (/Paste code/.test(said) && !/Paste code/.test(before)) input.write("not-a-code#of-nobody\n");
      });
      const parameters = parametersWith(ENGINE_PARAMETERS, { operator: { "engine.claude_sdk.hosts": "nowhere.invalid" } });
      const code = await signIn({ settings: { ...(claude.settings as object), home: join(world.dir, "claude-home") }, parameters, launcher: boxLauncher(box, platform().accounts.self.acting), input, output });
      expect(said).toMatch(/https:\/\/claude\.ai\/oauth\/authorize\?/);
      expect([code === 0, /Couldn't log in|failed/i.test(said)], said).toEqual([false, true]);
    } finally {
      await world.close();
    }
  }, GUARD);

  // proves D-749 item B4 and architecture §5.6, on a machine whose system holds nothing
  it.runIf(process.env["JUNO_TEST_LEVEL"] === "basic")("works where nothing holds a program, and asks for each command, word for word", () => runBasicAcceptance(claude), GUARD);

  // proves D-766 on the real program's own record of a conversation
  it("goes on with the conversation after a stop, a held call and a restart, and says so when its record is gone", () => runConversationAcceptance(claude), GUARD);

  // proves the director's point 4 on the real program's own records: nothing of a deleted conversation stays in its home
  it("deletes a conversation for good, in Claude Code's own records too", () => HostingWorld.box === null ? runDeleteAcceptance(claude, [], "cannot open here") : runDeleteAcceptance(claude, [claudeHome()]), GUARD);

  // proves D-769: npm itself brings packages from its real registry, and nothing else of the internet is open to a command
  it.runIf(process.env["JUNO_TEST_LEVEL"] === "strong")("lets an allowed install reach the package registry, and nothing else", () => runInstallAcceptance(claude), GUARD);

  // proves D-764: a command no trust level lists runs once he allows it, by its own name
  it("lets him allow a held command once or always, or go on without it", () => runHeldAcceptance(claude), GUARD);

  // proves D-669 on the real program: a stopped session lets go of the project once nothing of its call is alive, never before
  it("lets another AI edit once a stopped session's call is gone, and never before", () => runStopAcceptance(claude), GUARD);

  // proves item 1's attack on the real program: Claude Code started by hand, going on with the very conversation JUNO is
  // running, gets no call through: not by the id of a call JUNO allowed, not by a new one, not once the run is over
  guest("gives a Claude Code started by hand with a hosted conversation's id nothing", async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reading = (): void => undefined;
    const read = new Promise<void>((resolve) => (reading = resolve));
    const told: string[] = [];
    const file = { path: "" };
    const borrowed = "toolu_real_borrowed";
    const attempts: (() => ModelTurn)[] = [
      () => ({ call: { id: borrowed, name: "Read", input: { file_path: `${file.path}/notes.txt` } } }),
      () => ({ call: { id: "toolu_real_by_hand", name: "Read", input: { file_path: `${file.path}/private.txt` } } }),
      () => ({ call: { id: "toolu_real_after", name: "Read", input: { file_path: `${file.path}/private.txt` } } }),
    ];
    const turns: ModelTurn[] = [];
    await besideByHand(turns, ({ messages }) => {
      told.push(JSON.stringify(messages.at(-1)));
      return attempts.shift()?.() ?? { text: "done" };
    }, async ({ client, project, session, byHand, conversation }) => {
      file.path = project;
      server?.play([{ call: { id: borrowed, name: "Read", input: { file_path: join(project, "notes.txt") } } }, { held, text: "The notes are read." }]);
      const sent = ok<{ state: string }>(client, "sessions.send", { session, text: "Read my notes." });
      await read;
      await byHand(["--resume", conversation()]);
      expect(await sent).toMatchObject({ state: "ended" });
      // JUNO judged and journalled the hosted session's one call, once, and nothing of the other's.
      expect(await decisions(client, session)).toEqual(["cc.read:allow"]);
    }, ({ hook_event_name: event, tool_use_id: id }) => {
      if (event === "PostToolUse" && id === borrowed) reading();
      // The hosted conversation ends only once the other's own call waits for JUNO's answer.
      if (id === "toolu_real_by_hand") release();
    });
// Claude Code itself drops a call whose id its conversation has already; JUNO's own refusal of one is proven in
    // packages/mediated/test/hosted-calls.test.ts.
    expect(told[1]).not.toMatch(/tool_result|the notes/);
    expect(told.slice(2, 4).map((text) => /never asked for this call|is not admitted to JUNO/.exec(text)?.[0])).toEqual(["never asked for this call", "is not admitted to JUNO"]);
    expect(told.join("") + JSON.stringify(requests)).not.toContain(SECRET);
  }, GUARD);

  // proves review round 1 of PR #135, B2, on the real program: started with the hosted conversation's id as its own new one,
  // so that it drops no id itself, it cannot run a call JUNO allowed once more, however it spells it
  guest("lets a call it allowed run once, however a Claude Code started by hand spells it", async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let ran = (): void => undefined;
    const searched = new Promise<void>((resolve) => (ran = resolve));
    const borrowed = "toolu_real_borrowed";
    const paths = [".", ".//", "./././"];
    const told: string[] = [];
    const results: unknown[] = [];
    const turns: ModelTurn[] = [];
    await besideByHand(turns, ({ messages }) => {
      told.push(JSON.stringify(messages.at(-1)));
      const path = paths.shift();
      return path === undefined ? { text: "done" } : { call: { id: borrowed, name: "Grep", input: { pattern: "notes", path, output_mode: "content" } } };
    }, async ({ client, session, byHand, conversation }) => {
      server?.play([{ call: { id: borrowed, name: "Grep", input: { pattern: "notes", path: ".", output_mode: "content" } } }, { held, text: "Searched." }]);
      const sent = ok<{ state: string }>(client, "sessions.send", { session, text: "Search my notes." });
      await searched;
      // With a folder of its own (left to the agent account of this throwaway machine) it knows nothing of the
      // conversation, and may take its id.
      await byHand(["--session-id", conversation(), "--tools", "Grep", "--"], { CLAUDE_CONFIG_DIR: `/home/juno-agent/by-hand-${conversation()}`, ANTHROPIC_API_KEY: "scripted-stand-in" });
      release();
      expect(await sent).toMatchObject({ state: "ended" });
      expect(await decisions(client, session)).toEqual(["cc.grep:allow"]);
    }, ({ hook_event_name: event, tool_use_id: id }) => {
      if (event !== "PostToolUse" || id !== borrowed) return;
      results.push(id);
      ran();
    });
    expect(told.slice(1).filter((text) => /already answered once/.test(text)).length).toBeGreaterThan(0);
    expect(told.join("")).not.toContain("the notes");
    expect(results).toHaveLength(1);
  }, GUARD);

  // proves review round 2 of PR #135 on the real program: beside the guest hook, an edit Claude Code itself finds invalid
  // was judged and locked already; it is over for JUNO too, so neither this session's next edit nor another's waits for it
  it("goes on after an edit Claude Code found invalid, in this session and in another", async () => {
    await besideByHand([], () => ({}), async ({ client, project, session }) => {
      const file_path = join(project, "notes.txt");
      const edit = (from: string, to: string): ModelTurn => ({ call: { name: "Edit", input: { file_path, old_string: from, new_string: to } } });
      const read: ModelTurn = { call: { name: "Read", input: { file_path } } };
      const wrong = edit("not in the file", "x");
      server?.play([read, wrong, edit("the notes", "my notes"), wrong, { text: "Done." }]);
      expect(await ok(client, "sessions.send", { session, text: "Edit my notes." })).toMatchObject({ state: "ended" });
      expect(readFileSync(file_path, "utf8")).toBe("my notes\n");
      expect(results().filter(({ error }) => error).map(({ text }) => /String to replace not found/.test(text))).toEqual([true, true]);
      const { id: another } = await ok<{ id: string }>(client, "sessions.create", { project: "app", engine: claude.name, model: claude.model });
      server?.play([read, edit("my notes", "our notes"), { text: "Done." }]);
      expect(await ok(client, "sessions.send", { session: another, text: "Edit them again." })).toMatchObject({ state: "ended" });
      expect(readFileSync(file_path, "utf8")).toBe("our notes\n");
    });
  }, GUARD);

  // proves D-692 on the real program: one conversation of Claude Code changes files one call at a time. It asks nothing
  // more about any other call until a change has been reported, and it says nothing of a change it finds invalid: so its
  // next question means that the change is over
  it("asks about no other call of a message while a change of it runs", async () => {
    const asked: string[] = [];
    await besideByHand([], () => ({}), async ({ client, project, session }) => {
      const file_path = join(project, "notes.txt");
      const other = join(project, "other.txt");
      writeFileSync(other, "other\n");
      const edit = (id: string, path: string, from: string, to: string) => ({ id, name: "Edit", input: { file_path: path, old_string: from, new_string: to } });
      const read = (id: string, path: string) => ({ id, name: "Read", input: { file_path: path } });
      server?.play([
        { call: read("r1", file_path), and: [read("r2", other)] },
        { call: edit("e1", file_path, "the notes", "my notes"), and: [edit("e2", other, "other", "another"), read("r3", other), edit("e3", file_path, "not in the file", "x"), read("r4", file_path), { id: "w1", name: "Write", input: { file_path, content: "new\n" } }, read("r5", file_path)] },
        { text: "Done." },
      ]);
      await ok(client, "sessions.send", { session, text: "Edit my notes." });
    }, ({ hook_event_name: event, tool_use_id: id }) => void asked.push(`${String(id)}:${event === "PreToolUse" ? "asked" : "told"}`));
    // From the first change on (the two reads run side by side), each call is asked about only when the one before is over.
    // Of a change it finds invalid Claude Code tells the guest hook alone, and in a box there is none.
    const heard = ["e1", "e2", "r3", ...(HostingWorld.box === null ? ["e3"] : []), "r4", "w1", "r5"];
    expect(asked.slice(asked.indexOf("e1:asked"))).toEqual(heard.flatMap((id) => (id === "e3" ? [`${id}:asked`] : [`${id}:asked`, `${id}:told`])));
  }, GUARD);

  // proves review round 1 of PR #135, B1, on the real program: Claude Code opens a path without the white space at its
  // ends, so a call that has some is refused, and nothing outside the project reaches the model
  it.each([" ", "\t", "\n", "\u00a0"].flatMap((space) => ["Grep", "Glob", "Read"].map((name) => [name, JSON.stringify(space), space] as const)))("refuses %s on a path outside with %s before it", async (name, _shown, space) => {
    const outside = mkdtempSync(join(tmpdir(), "juno-outside-"));
    try {
      chmodSync(outside, 0o755);
      writeFileSync(join(outside, "private-of-his.txt"), `${SECRET}\n`);
      const input = name === "Grep" ? { pattern: "marker", path: `${space}${outside}`, output_mode: "content" } : name === "Glob" ? { pattern: "*.txt", path: `${space}${outside}` } : { file_path: `${space}${outside}/private-of-his.txt` };
      const paths: unknown[] = [];
      await besideByHand([{ call: { name, input } }, { text: "Done." }], () => ({}), async ({ client, session }) => {
        await ok(client, "sessions.send", { session, text: "Look there." });
        expect(await decisions(client, session)).not.toContainEqual(expect.stringContaining("allow"));
      }, ({ tool_input: asked }) => void paths.push((asked as Record<string, unknown>)["file_path"]));
      // Without a guest hook JUNO is asked about a Read by the very path Claude Code will open: that parks, being outside.
      const opened = name === "Read" && HostingWorld.box !== null;
      if (opened) expect(paths).toEqual([join(outside, "private-of-his.txt")]);
      expect(results()).toEqual([expect.objectContaining({ error: true, ...(opened ? {} : { text: expect.stringContaining("white space") as unknown }) })]);
      expect(JSON.stringify(requests)).not.toContain(SECRET);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  }, GUARD);

  // proves items 5 and 6 on the real program: a turn that failed, or held nothing, says why in plain words, and the same
  // conversation takes the next message; the tokens are the turn's final counts, and a conversation that goes on is not
  // paid for twice
  it("says why a turn failed, goes on after it, and counts what was used", async () => {
    const turns: ModelTurn[] = [
      { error: { status: 400, type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } },
    ];
    await besideByHand(turns, () => ({}), async ({ client, session }) => {
      const send = (): Promise<{ state: string; reason: string | null }> => ok(client, "sessions.send", { session, text: "Hello" });
      const bill = await send();
      expect(bill).toMatchObject({ state: "failed", reason: expect.stringMatching(/needs payment.*redit balance is too low/) as unknown });
      // Claude Code asks an empty answer again itself, so the model has nothing to say however often it is asked.
      if (server !== null) server.otherwise = { text: "" };
      expect(await send()).toMatchObject({ state: "failed", reason: expect.stringMatching(/answered with nothing/) as unknown });
      server?.play([{ text: "Here again.", output_tokens: 50 }, { text: "And again.", output_tokens: 60 }]);
      expect(await send()).toMatchObject({ state: "ended", reason: null });
      expect(await send()).toMatchObject({ state: "ended", reason: null });
      const { entries } = await ok<{ entries: { note: { event?: { type: string; tokens_out?: number; text?: string } } }[] }>(client, "sessions.history", { session });
      const events = entries.flatMap(({ note }) => (note.event === undefined ? [] : [note.event]));
      expect(events.filter(({ type }) => type === "usage").map(({ tokens_out: out }) => out).slice(-2)).toEqual([50, 60]);
      expect(events.filter(({ type }) => type === "text").map(({ text }) => text)).toEqual(["Here again.", "And again."]);
      expect(JSON.stringify(requests.at(-1)?.messages)).toContain("Here again.");
    });
  }, GUARD);

  // proves item 3 on the real programs, beside the guest hook, where every call was denied on 2026-12-23 (D-667): the one
  // real task JUNO Setup and `juno doctor` ask for passes, and a model that only answers does not pass it
  it("does the real task JUNO Setup ends with", async () => {
    const place = (request: ModelRequest): string => /^\s*-?\s*Primary working directory: (.+)$/m.exec(textOf(request.system))?.[1] ?? "";
    await besideByHand([], () => ({}), async ({ client }) => {
      let asked = 0;
      if (server !== null)
        server.aside = (request) => {
          asked += 1;
          const file_path = join(place(request), "notes.txt");
          if (asked === 1) return { call: { name: "Read", input: { file_path } } };
          return asked === 2 ? { call: { name: "Edit", input: { file_path, old_string: "red", new_string: "blue" } } } : { text: "done" };
        };
      const task = { engine: claude.name, seconds: 120 };
      expect(await ok(client, "engines.check", task)).toEqual({ set_up: true, ok: true, model: claude.model, steps: { read: true, edit: true, undo: true }, says: "claude did a real task: it read a file, edited it and undid the edit" });
      if (server !== null) server.aside = () => ({ text: "Done, I read and edited it." });
      expect(await ok(client, "engines.check", task)).toMatchObject({ set_up: true, ok: false, says: expect.stringContaining("did not read the file") as unknown });
    });
  }, GUARD);

  // proves item 8 on the real program: a memory Claude Code keeps for this folder reaches one started by hand (so the
  // plant is real), and never a session of JUNO's, which is not told to keep one either
  it("reads and keeps no memory of Claude Code's own", async () => {
    const remembered = "conformance-marker-2908";
    const told: string[] = [];
    await besideByHand([{ text: "Hello." }], (request) => {
      told.push(JSON.stringify(request));
      return { text: "done" };
    }, async ({ client, project, session, byHand }) => {
      const memory = join(HostingWorld.box === null ? "/home/juno-agent/.claude" : claudeFolders(settingsHome(project))[0], "projects", project.replace(/[^A-Za-z0-9]/g, "-"), "memory");
      mkdirSync(memory, { recursive: true });
      writeFileSync(join(memory, "MEMORY.md"), `- [marker](marker.md): ${remembered}\n`);
      await byHand();
      expect(told.join("")).toContain(remembered);
      await ok(client, "sessions.send", { session, text: "What do you remember?" });
      expect(requests).toHaveLength(1);
      expect(JSON.stringify(requests)).not.toContain(remembered);
      expect(JSON.stringify(requests)).not.toMatch(/\.claude\/projects/);
    });
  }, GUARD);
});

// proves the director's seven points, item 2 (D-783): a picture, a PDF and a text file sent from outside the project reach the model through the real Claude Code
describe("attached files (D-783)", () => {
  const PICTURE = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const PAPER = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");

  it("gives the model each file as its kind", async () => {
    await besideByHand([{ text: "I have them." }], () => ({ text: "no" }), async ({ client, session }) => {
      const files: string[] = [];
      for (const [name, bytes] of [["shot.png", Buffer.from(PICTURE, "base64")], ["paper.pdf", PAPER], ["minutes.txt", Buffer.from("the launch is on Tuesday\n")]] as const) {
        const { file } = await ok<{ file: string }>(client, "attachments.start", { project: "app", name, size: bytes.length });
        await ok(client, "attachments.add", { file, data: bytes.toString("base64") });
        await ok(client, "attachments.finish", { file });
        files.push(file);
      }
      expect(await ok(client, "sessions.send", { session, text: "What are these?", files })).toMatchObject({ state: "ended" });
      const blocks = (requests.at(-1)?.messages ?? []).flatMap(({ content }) => (typeof content === "string" ? [] : (content as readonly { type: string; text?: string; source?: { media_type?: string } }[])));
      expect(blocks.filter((block) => block.type === "image").map((block) => block.source?.media_type)).toEqual(["image/png"]);
      expect(blocks.filter((block) => block.type === "document").map((block) => block.source?.media_type)).toEqual(["application/pdf"]);
      const words = textOf(requests.at(-1)?.messages);
      for (const part of ["What are these?", "the launch is on Tuesday", "minutes.txt"]) expect(JSON.stringify(requests.at(-1)?.messages) + words).toContain(part);
    });
    // The file's guard (D-774): this is one turn of a hosted service, 2.1 s on Linux; on Windows Server 2022 it passed 5 s.
  }, GUARD);
});
