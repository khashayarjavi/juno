import { once } from "node:events";
import { type IncomingMessage, request } from "node:http";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ENGINE_CONTRACT_VERSION, EngineRegistry, type ScriptedTurn, runConformance } from "../../engine/src/index.js";
import { RecordingLauncher, type StandInProcess } from "../../engine/test/index.js";
import { parametersWith } from "../../config/test/index.js";
import { OPEN_FIXED_CONFIG, OPEN_HIDDEN_VARIABLES, OPEN_PARAMETERS, OPEN_PLUGIN_FOLDER, TRANSLATIONS, UNTRANSLATED, fromKernel, openCodeAgentLaunch, openCodeHost, toKernel, withSampling } from "../src/index.js";
import { platform } from "../../platform/src/index.js";
import { type EngineBox, type EngineBoxes, MediatedSessions, SUPPORTED_TOOLS, standInBoxes } from "../../mediated/src/index.js";
import { type FakeCall, FakeOpenCode, type FakeRun, type FakeTurn } from "./fake-opencode.js";
import { OpenWorld, SCRIPTED_MODEL, openSubject } from "./open-conformance.js";

/**
 * Phase 0 Increment 0.5 (Spike B, candidate A; D-499 to D-502): engine `open` passes the Engine conformance suite on the
 * real kernel (mode C's judgement, through the tool table) with the scripted fake OpenCode carrying JUNO's real governor
 * plugin, and is registered; the same engine on an OpenCode that does not load the plugin is refused.
 */

/** A project's folder as this system writes one. */
const PROJECT = resolve("/work/project");
const NOTES = join(PROJECT, "notes.txt");

const ENVIRONMENT = { PATH: "/usr/bin", SCRIPTED_KEY: "stand-in-key", OTHER_SECRET: "never-passed" };
/** OpenCode as an account of its own, and in a box of the system's: each on every system. */
const playing = (boxed: boolean) => (turns: readonly FakeTurn[], run: FakeRun): FakeOpenCode => Object.assign(new FakeOpenCode(turns, run), { boxed });
const [asAccount, inBox] = [playing(false), playing(true)];

const usage = { tokens_in: 1, tokens_out: 1, tokens_cached: 0 };

describe("Increment 0.5 done-when: engine open passes the conformance suite", () => {
  // proves items 1 and 4, and architecture §4.1: every property of the suite holds for open on the real kernel, through
  // the real plugin and channel, and the registry takes it
  it("passes every property and is registered", async () => {
    const report = await runConformance(openSubject());
    expect(report.results.filter((result) => !result.passed)).toEqual([]);
    expect(report.passed).toBe(true);
    const registry = new EngineRegistry();
    expect(registry.register(openSubject().engine, report)).toEqual({ registered: true });
    expect(registry.names()).toEqual(["open"]);
  }, 60_000);

  // proves CLAUDE.md rule 9: the same engine on an OpenCode that loads JUNO's plugin but never calls its hooks (an
  // interception that is not there) fails routes_every_call and the deny and park properties, and is not registered
  it("refuses the engine when OpenCode skips the plugin's hooks", async () => {
    const subject = openSubject({ host: (turns, run) => new FakeOpenCode(turns, run, "skips_hooks") });
    const report = await runConformance(subject);
    const failed = report.results.filter((result) => !result.passed).map((result) => result.property);
    expect(failed).toEqual(expect.arrayContaining(["routes_every_call", "obeys_deny", "obeys_park_and_resume", "denies_absent_tool", "parallel_calls"]));
    expect(new EngineRegistry().register(subject.engine, report).registered).toBe(false);
  }, 60_000);

  // proves D-499: a server whose plugin never reports ready is never used: the session fails at the start deadline (its
  // smallest value, 1 s; the wait has no lower bound to beat, so the test does not depend on machine speed, D-465) and
  // no tool runs
  it("never uses an OpenCode whose governor plugin did not report ready", async () => {
    let runs = 0;
    const world = await OpenWorld.open({ granted: true, turns: [{ calls: [{ id: "call_x", kind: "tool", marker: "conformance-marker-990" }], usage }, { calls: [], usage }] }, { operator: { "engine.open.start_deadline": 1_000 }, host: (turns, run) => new FakeOpenCode(turns, (call, input, context) => { runs += 1; run(call, input, context); }, "no_plugin") });
    try {
      const outcome = await world.session.send("hello");
      expect(outcome).toMatchObject({ state: "failed" });
      expect(outcome.reason).toMatch(/did not report ready/);
      expect(runs).toBe(0);
    } finally {
      world.close();
    }
  });
});

describe("Increment 0.5 item 1: what the engine starts OpenCode with", () => {
  // proves D-500 with D-511: OpenCode's whole configuration is the engine's: JUNO's plugin and nothing else, the
  // operator's providers routed through the engine's gateway (a fresh token in place of each key), the fixed settings
  // that would act without a judged call; and nothing of the service's environment, no provider key, reaches OpenCode
  it("starts OpenCode with JUNO's plugin only, the fixed settings, the gateway's tokens, and none of JUNO's environment", async () => {
    const world = await OpenWorld.open({ granted: true, turns: [{ calls: [], usage }] }, { environment: ENVIRONMENT, host: asAccount });
    try {
      expect(await world.session.send("hello")).toMatchObject({ state: "ended" });
      const launched = world.host instanceof FakeOpenCode ? world.host.launched[0] : undefined;
      if (launched === undefined) throw new Error("no server was launched");
      expect(launched.config).toMatchObject({ ...OPEN_FIXED_CONFIG, model: SCRIPTED_MODEL, agents: { build: { steps: 50 } } });
      const plugins = launched.config["plugins"] as { package: string; options: { socket: string; token: string; strip: string[] } }[];
      expect(plugins).toHaveLength(1);
      expect(plugins[0]?.package).toBe(OPEN_PLUGIN_FOLDER);
      expect(plugins[0]?.options.token).toMatch(/^[0-9a-f]{64}$/);
      expect(plugins[0]?.options.strip).toEqual([...OPEN_HIDDEN_VARIABLES, "SCRIPTED_KEY"]);
      const providers = launched.config["providers"] as Record<string, { settings: { baseURL: string; apiKey: string } }>;
      expect(providers["scripted"]?.settings.baseURL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/scripted$/);
      expect(providers["scripted"]?.settings.apiKey).toMatch(/^juno-gateway-[0-9a-f]{48}$/);
      const request = openCodeAgentLaunch(launched);
      expect(request).toMatchObject({ program: platform().places.exampleOpenCode, args: ["serve", "--hostname", "127.0.0.1", "--port", "0"], home: "private" });
      expect(Object.keys(request.env).sort()).toEqual(["OPENCODE_CONFIG_CONTENT", "OPENCODE_DISABLE_AUTOUPDATE", "OPENCODE_DISABLE_CLAUDE_CODE", "OPENCODE_DISABLE_FILEWATCHER", "OPENCODE_DISABLE_MODELS_FETCH", "OPENCODE_DISABLE_PROJECT_CONFIG", "OPENCODE_SERVER_PASSWORD"]);
      for (const secret of ["stand-in-key", "never-passed"]) expect(JSON.stringify({ launched, request })).not.toContain(secret);
      expect(launched.password).toMatch(/^[0-9a-f]{48}$/);
    } finally {
      world.close();
    }
  });

  // proves §5.6 and D-707 (3A.5): in a box OpenCode is told JUNO's one address and nothing else of this machine; its
  // plugin is a file of its own settings folder that no program of the box may change, and no secret reaches it either
  it("starts OpenCode in a box with JUNO's one address, and its plugin where nothing may change it", async () => {
    const world = await OpenWorld.open({ granted: true, turns: [{ calls: [], usage }] }, { environment: ENVIRONMENT, host: inBox });
    try {
      expect(await world.session.send("hello")).toMatchObject({ state: "ended" });
      const launched = world.host instanceof FakeOpenCode ? world.host.launched[0] : undefined;
      if (launched?.box === undefined) throw new Error("no server was launched in a box");
      const { config, box } = launched;
      expect(config).toMatchObject({ ...OPEN_FIXED_CONFIG, model: SCRIPTED_MODEL });
      expect(config["plugins"]).toBeUndefined();
      const providers = config["providers"] as Record<string, { settings: { baseURL: string; apiKey: string } }>;
      expect(providers["scripted"]?.settings.baseURL).toBe("JUNO_ADDRESS/scripted");
      const { env, confines, home } = openCodeAgentLaunch(launched);
      expect([home, env["HTTPS_PROXY"], env["HTTP_PROXY"]]).toEqual(["private", "JUNO_ADDRESS", "JUNO_ADDRESS"]);
      expect(JSON.parse(env["JUNO_GOVERNOR"] ?? "")).toEqual({ address: "JUNO_ADDRESS", token: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown, strip: [...OPEN_HIDDEN_VARIABLES, "SCRIPTED_KEY"] });
      expect(confines?.keep).toEqual([join(box.made.home, ".config", "opencode", "plugins", "juno.js")]);
      for (const secret of ["stand-in-key", "never-passed"]) expect(JSON.stringify({ config, env })).not.toContain(secret);
    } finally {
      world.close();
    }
  });

  // proves B-426 with one conversation: a package turned on or off between two inputs starts OpenCode anew in the same
  // folder, once nothing of the box before is alive, and it goes on with the same session; nothing else does
  it("goes on in a box made anew when what it may read of the packages changed", async () => {
    let changed = false;
    const removed: string[] = [];
    let gone: () => void = () => undefined;
    const cleaned = new Promise<void>((resolve) => (gone = resolve));
    const boxes: EngineBoxes = async (cwd) => {
      const first = await standInBoxes(cwd);
      const box = (which: string): EngineBox => ({ ...first, renewed: () => Promise.resolve(changed ? box("second") : null), remove: () => { removed.push(which); first.remove(); gone(); } });
      return box("first");
    };
    const world = await OpenWorld.open({ granted: true, turns: [1, 2, 3].map(() => ({ calls: [], usage })) }, { environment: ENVIRONMENT, host: inBox, boxes });
    const host = world.host as FakeOpenCode;
    try {
      for (const [turned, servers] of [[false, 1], [false, 1], [true, 2]] as const) {
        changed = turned;
        expect(await world.session.send("hello")).toMatchObject({ state: "ended", reason: null });
        expect(host.launched).toHaveLength(servers);
      }
      expect(new Set(host.launched.map(({ box }) => box?.made.home)).size).toBe(1);
      expect(host.asked).toEqual(["ses_fake_1", "ses_fake_1", "ses_fake_1"]);
      expect(removed).toEqual([]);
      await world.session.stop();
      await cleaned;
      expect(removed).toEqual(["second"]);
    } finally {
      world.close();
    }
  });

  // proves B-475 closed in a box, as an attack: a program of one conversation's box asks about a call with another
  // conversation's own word, as if it were its OpenCode; the only JUNO it reaches is its own conversation's, which does
  // not know that word, and no call of the other is judged
  it("judges no call for a program of another conversation's box", async () => {
    const worlds: OpenWorld[] = [];
    try {
      while (worlds.length < 2) worlds.push(await OpenWorld.open({ granted: true, turns: [{ calls: [], usage }] }, { environment: ENVIRONMENT, host: inBox }));
      const boxed = [];
      for (const world of worlds) {
        expect(await world.session.send("hello")).toMatchObject({ state: "ended" });
        const { box } = (world.host as FakeOpenCode).launched[0] ?? {};
        if (box === undefined) throw new Error("no server was launched in a box");
        boxed.push(box);
      }
      const [one, other] = boxed;
      const ask = async (word: unknown): Promise<number | undefined> => {
        const asked = request({ createConnection: () => other?.address() as never, path: "/-/judge", method: "POST", headers: { authorization: `Bearer ${String(word)}` } });
        asked.end(JSON.stringify({ id: "call_1", tool: "read", input: { path: NOTES }, codemode: false }));
        const [answer] = (await once(asked, "response")) as [IncomingMessage];
        answer.resume();
        return answer.statusCode;
      };
      expect(one?.governor["token"]).not.toBe(other?.governor["token"]);
      expect([await ask(one?.governor["token"]), await ask(other?.governor["token"])]).toEqual([401, 200]);
      expect(worlds[0]?.trace().filter(({ kind }) => kind === "judged")).toEqual([]);
    } finally {
      for (const world of worlds) world.close();
    }
  });

  // proves item 1 and R2 (D-511): the server is started through the agent account's launcher with the one request
  // `openCodeAgentLaunch` makes; a launcher that refuses (a process that would run as the service's account) means
  // OpenCode is never used and the session fails with the refusal, no tool run
  it("starts OpenCode through the agent account's launcher, and fails the session when the launcher refuses", async () => {
    const launcher = new RecordingLauncher();
    let runs = 0;
    const world = await OpenWorld.open(BACKGROUNDED, { launcher, host: (turns, run) => {
      const fake = new FakeOpenCode(turns, (call, input, context) => { runs += 1; run(call, input, context); });
      fake.launcher = launcher;
      return fake;
    } });
    try {
      expect(await world.session.send("hello")).toMatchObject({ state: "ended" });
      expect(launcher.launches).toHaveLength(1);
      const launched = world.host instanceof FakeOpenCode ? world.host.launched[0] : undefined;
      if (launched === undefined) throw new Error("no server was launched");
      expect(launcher.launches[0]).toEqual(openCodeAgentLaunch(launched));
      expect(runs).toBe(1);
    } finally {
      world.close();
    }
    const refusing = new RecordingLauncher();
    refusing.refuse = "the engine's process runs as the service's account (uid 1000), so it is refused (R2)";
    let refusedRuns = 0;
    const refused = await OpenWorld.open(BACKGROUNDED, { host: (turns, run) => {
      const fake = new FakeOpenCode(turns, (call, input, context) => { refusedRuns += 1; run(call, input, context); });
      fake.launcher = refusing;
      return fake;
    } });
    try {
      const outcome = await refused.session.send("hello");
      expect(outcome).toMatchObject({ state: "failed" });
      expect(outcome.reason).toMatch(/service's account/);
      expect(refusedRuns).toBe(0);
    } finally {
      refused.close();
    }
  });

  // proves R2 (D-511) on the real host: `openCodeHost` uses no process its launcher refused, and stops it
  it("has the real host refuse a server whose process the launcher refused", async () => {
    const launcher = new RecordingLauncher();
    launcher.refuse = "the engine's process runs as the service's account (uid 1000), so it is refused (R2)";
    await expect(openCodeHost(launcher).launch({ program: "/opt/opencode/bin/opencode", cwd: "/work/project", config: {}, password: "p", deadline: 60_000 })).rejects.toThrow(/service's account/);
    expect(launcher.processes[0]?.signals).toEqual(["SIGTERM"]);
  });

  // proves Increment 2.9 item 7 (D-664): a call OpenCode refuses before JUNO is asked is reported, with its reason
  it("reports a call OpenCode refused by itself", async () => {
    const world = await OpenWorld.open({ granted: true, turns: [] }, { host: (_turns, run) => new FakeOpenCode([
      { calls: [{ id: "c1", tool: "nope", input: { file: "a" }, refused: "there is no tool nope" }], tokens: { input: 1, output: 1, cache: { read: 0, write: 0 } } },
      { calls: [], tokens: { input: 1, output: 1, cache: { read: 0, write: 0 } } },
    ], run) });
    try {
      expect(await world.session.send("hello")).toMatchObject({ state: "ended" });
      const events = world.session.events();
      expect(events).toContainEqual(expect.objectContaining({ type: "tool_call", call: "c1", tool: "nope" }));
      expect(events.filter((event) => event.type === "tool_blocked")).toEqual([{ type: "tool_blocked", call: "c1", tool: "nope", reason: "there is no tool nope" }]);
    } finally {
      world.close();
    }
  });

  // proves the contract: a session stopped before any input never starts OpenCode
  it("stops a session before any input without starting OpenCode", async () => {
    const world = await OpenWorld.open({ granted: true, turns: [{ calls: [], usage }] });
    try {
      expect(await world.session.stop()).toMatchObject({ state: "stopped" });
      expect(await world.session.send("late")).toMatchObject({ state: "stopped" });
      expect(world.host instanceof FakeOpenCode ? world.host.launched : null).toEqual([]);
    } finally {
      world.close();
    }
  });

  // proves the engine's description (architecture §4.1), and that a model outside the operator's providers is refused
  it("describes itself with the operator's providers and refuses another model", async () => {
    const engine = openSubject().engine;
    expect(engine.describe()).toMatchObject({ name: "open", contract: ENGINE_CONTRACT_VERSION, models: ["scripted/model", "scripted/other"], parameters: OPEN_PARAMETERS });
    await expect(engine.start({ id: "s", model: "openai/gpt", settings: {} })).rejects.toThrow(/has no model/);
    await expect(engine.start({ id: "s", model: "scripted/none", settings: {} })).rejects.toThrow(/has no model/);
  });
});

describe("Increment 1.6 (D-541 to D-543): models switched in place, and each session's own parameters", () => {
  const done: ScriptedTurn = { calls: [], usage: { tokens_in: 1, tokens_out: 1, tokens_cached: 0 } };

  // proves plan item 2 (D-542): within engine open a switch changes the model in place: the same OpenCode session and
  // server take the next prompt on the new model
  it("switches the model in place, from the next prompt on, in the same OpenCode session", async () => {
    const world = await OpenWorld.open({ granted: true, turns: [done, done] });
    try {
      expect((await world.session.send("first")).state).toBe("ended");
      await world.session.switchModel?.("scripted/other");
      expect((await world.session.send("second")).state).toBe("ended");
      const host = world.host as FakeOpenCode;
      expect(host.prompted).toEqual(["scripted/model", "scripted/other"]);
      expect(host.launched).toHaveLength(1);
    } finally {
      world.close();
    }
  });

  // proves D-542: a model the operator's providers do not have is refused, and the session keeps its model
  it("refuses a switch to a model the providers do not have", async () => {
    const world = await OpenWorld.open({ granted: true, turns: [done] });
    try {
      await expect(world.session.switchModel?.("scripted/none")).rejects.toThrow(/has no model/);
      await world.session.send("first");
      expect((world.host as FakeOpenCode).prompted).toEqual(["scripted/model"]);
    } finally {
      world.close();
    }
  });

  // proves D-543: the sampling fields go over the operator's own of the same name, and keep the rest of his body and limits
  it("puts the sampling parameters over the operator's provider body and model limits, keeping the rest", () => {
    const providers = { p: { body: { seed: 7, temperature: 1 }, models: { m: { name: "M", limit: { context: 1000, output: 5 } }, n: {} } } };
    const set = withSampling(providers, parametersWith(OPEN_PARAMETERS, { operator: { "engine.open.temperature": 0.2, "engine.open.max_output_tokens": 50 } }));
    expect(set["p"]).toEqual({ body: { seed: 7, temperature: 0.2 }, models: { m: { name: "M", limit: { context: 1000, output: 50 } }, n: { limit: { output: 50 } } } });
    expect(withSampling(providers, parametersWith(OPEN_PARAMETERS))).toEqual(providers);
  });

  // proves D-541 (contract 1.2): a session's own effective parameters, when the service gives them, are the ones applied
  it("applies the session's own parameters over the engine's", async () => {
    const world = await OpenWorld.open({ granted: true, turns: [done] }, { operator: { "engine.open.temperature": 0.1 }, session: { "engine.open.temperature": 0.7, "engine.open.max_turns": 9 } });
    try {
      await world.session.send("first");
      const config = (world.host as FakeOpenCode).launched[0]?.config as { providers: Record<string, { body?: { temperature?: number } }>; agents: { build: { steps: number } } };
      expect(config.providers["scripted"]?.body?.temperature).toBe(0.7);
      expect(config.agents.build.steps).toBe(9);
    } finally {
      world.close();
    }
  });
});

describe("D-499: OpenCode's calls in the kernel's tool table's terms", () => {
  // proves D-499: every translation lands on a tool the kernel's table judges
  it("translates only onto tools the table judges", () => {
    for (const translation of Object.values(TRANSLATIONS)) expect(SUPPORTED_TOOLS).toContain(translation.tool);
  });

  // proves D-499: paths are judged absolute, against the session's folder, and handed back absolute
  it("judges paths absolute and hands the judged path back", () => {
    const judged = toKernel({ tool: "read", input: { path: "notes.txt", limit: 5 } }, PROJECT);
    expect(judged).toEqual({ tool_name: "Read", tool_input: { file_path: NOTES, limit: 5 } });
    expect(fromKernel("read", judged.tool_input)).toEqual({ path: NOTES, limit: 5 });
    expect(toKernel({ tool: "glob", input: { pattern: "*.ts" } }, PROJECT).tool_input).toEqual({ pattern: "*.ts", path: PROJECT });
    expect(toKernel({ tool: "edit", input: { path: "/work/a", oldString: "x", newString: "y", replaceAll: true } }, "/w").tool_input).toEqual({ file_path: "/work/a", old_string: "x", new_string: "y", replace_all: true });
  });

  // proves D-499 (fail closed): an unknown tool or field reaches the kernel under a prefix no table entry, field or MCP
  // name can carry, and can never land on a field the table judges
  it("keeps unknown tools and fields where the table refuses them", () => {
    expect(toKernel({ tool: "subagent", input: { prompt: "p" } }, "/w")).toEqual({ tool_name: `${UNTRANSLATED}subagent`, tool_input: { prompt: "p" } });
    expect(toKernel({ tool: "Read", input: { file_path: "/x" } }, "/w").tool_name).toBe(`${UNTRANSLATED}Read`);
    expect(toKernel({ tool: "read", input: { path: "/work/ok", file_path: "/etc/shadow" } }, "/w").tool_input).toEqual({ file_path: "/work/ok", [`${UNTRANSLATED}file_path`]: "/etc/shadow" });
    expect(toKernel({ tool: "shell", input: { command: "ls", workdir: "/etc" } }, "/w").tool_input).toEqual({ command: "ls", [`${UNTRANSLATED}workdir`]: "/etc" });
    expect(toKernel({ tool: "read", input: "not an object" }, "/w")).toEqual({ tool_name: "Read", tool_input: {} });
  });

  // proves D-152 through D-499: a shell command the kernel rebuilt is what OpenCode runs; a judged field with no
  // OpenCode name is refused rather than dropped
  it("hands back the kernel's rebuilt command, and refuses what it cannot hand back", () => {
    expect(fromKernel("shell", { command: "'/usr/bin/cat' 'x'", description: "label", run_in_background: false })).toEqual({ command: "'/usr/bin/cat' 'x'", background: false });
    expect(fromKernel("read", { file_path: "/a", extra: 1 })).toBeNull();
    expect(fromKernel("frobnicate", {})).toBeNull();
  });
});

describe("Increment 1.4 (D-525 to D-530): OpenCode's coding tools in the table's terms", () => {
  // proves item 1 for engine open: grep, patch, todowrite and websearch now land on table entries, with their fields
  it("translates grep, patch, todowrite and websearch onto the table", () => {
    expect(toKernel({ tool: "grep", input: { pattern: "TODO", include: "*.ts", literal: true, caseSensitive: false, limit: 20 } }, PROJECT)).toEqual({
      tool_name: "Grep",
      tool_input: { pattern: "TODO", glob: "*.ts", literal: true, case_sensitive: false, head_limit: 20, path: PROJECT },
    });
    expect(toKernel({ tool: "grep", input: { pattern: "x", path: "src" } }, PROJECT).tool_input).toEqual({ pattern: "x", path: join(PROJECT, "src") });
    expect(toKernel({ tool: "patch", input: { patchText: "*** Begin Patch" } }, "/w")).toEqual({ tool_name: "Patch", tool_input: { patch_text: "*** Begin Patch" } });
    expect(toKernel({ tool: "todowrite", input: { todos: [{ content: "a", status: "pending" }] } }, "/w")).toEqual({ tool_name: "TodoWrite", tool_input: { todos: [{ content: "a", status: "pending" }] } });
    expect(toKernel({ tool: "websearch", input: { query: "vitest" } }, "/w")).toEqual({ tool_name: "WebSearch", tool_input: { query: "vitest" } });
  });

  // proves B-56's fields (D-530): glob's hidden and limit and webfetch's format and timeout are the table's; shell's
  // workdir stays refused (it would move where a command runs)
  it("carries glob and webfetch's own fields, and still refuses shell's workdir", () => {
    expect(toKernel({ tool: "glob", input: { pattern: "*", hidden: true, limit: 5 } }, "/w").tool_input).toEqual({ pattern: "*", hidden: true, limit: 5, path: "/w" });
    expect(toKernel({ tool: "webfetch", input: { url: "https://a.example/", format: "text", timeout: 5 } }, "/w").tool_input).toEqual({ url: "https://a.example/", format: "text", timeout: 5 });
    expect(toKernel({ tool: "shell", input: { command: "ls", workdir: "/w" } }, "/w").tool_input).toHaveProperty(`${UNTRANSLATED}workdir`);
  });

  // proves D-527 through D-499: OpenCode runs the patch the kernel wrote again, never the one the model sent
  it("hands back the kernel's patch", () => {
    expect(fromKernel("patch", { patch_text: "*** Begin Patch\n*** Delete File: /w/a\n*** End Patch" })).toEqual({ patchText: "*** Begin Patch\n*** Delete File: /w/a\n*** End Patch" });
    expect(fromKernel("grep", { pattern: "x", path: "/w", glob: "*.ts", head_limit: 3 })).toEqual({ pattern: "x", path: "/w", include: "*.ts", limit: 3 });
  });

  // proves item 2 (B-55): the tools still outside the table (sub-agents, Code Mode, skills, questions) are still denied
  it("still leaves sub-agents, Code Mode, skills and questions outside the table", () => {
    for (const tool of ["subagent", "execute", "skill", "question"]) expect(toKernel({ tool, input: {} }, "/w").tool_name).toBe(`${UNTRANSLATED}${tool}`);
  });
});

/** Every scripted call of these turns, as OpenCode would run it with `change` applied. */
function withCalls(turns: readonly FakeTurn[], change: (call: FakeCall) => FakeCall): FakeTurn[] {
  return turns.map((turn) => ({ ...turn, calls: turn.calls.map(change) }));
}

const BACKGROUNDED = { granted: true, turns: [{ calls: [{ id: "call_bg", kind: "tool" as const, marker: "conformance-marker-950" }], usage }, { calls: [], usage }] };

describe("D-504: no shell command runs past its result", () => {
  // proves D-504 (review round 1, finding 1): a command OpenCode moves to the background (its timeout ran out) is
  // stopped before its result reaches the kernel and before the judgement queue goes on
  it("stops a command moved to the background before its result is recorded", async () => {
    let fake: FakeOpenCode | null = null;
    const world = await OpenWorld.open(BACKGROUNDED, { host: (turns, run) => (fake = new FakeOpenCode(withCalls(turns, (call) => ({ ...call, backgrounds: true })), run)) });
    try {
      expect(await world.session.send("hello")).toMatchObject({ state: "ended" });
      const host = fake as FakeOpenCode | null;
      expect(host?.order).toEqual(["stopped:sh_fake_call_bg", "result:call_bg"]);
      expect([...(host?.running ?? ["?"])]).toEqual([]);
    } finally {
      world.close();
    }
  });

  // proves D-504: a command still running when the agent stops, whatever its result said, is stopped before the input's
  // outcome is answered
  it("stops every command still running when the agent stops", async () => {
    let fake: FakeOpenCode | null = null;
    const world = await OpenWorld.open(BACKGROUNDED, { host: (turns, run) => (fake = new FakeOpenCode(withCalls(turns, (call) => ({ ...call, backgrounds: "unreported" })), run)) });
    try {
      expect(await world.session.send("hello")).toMatchObject({ state: "ended" });
      const host = fake as FakeOpenCode | null;
      expect(host?.order).toEqual(["result:call_bg", "stopped:sh_fake_call_bg"]);
      expect([...(host?.running ?? ["?"])]).toEqual([]);
    } finally {
      world.close();
    }
  });

  // proves D-504 (fail closed): a command that cannot be stopped stops the whole server, which stops every command it
  // started, and the session fails
  it("stops OpenCode, and fails the session, when a command cannot be stopped", async () => {
    let fake: FakeOpenCode | null = null;
    const world = await OpenWorld.open(BACKGROUNDED, {
      host: (turns, run) => {
        fake = new FakeOpenCode(withCalls(turns, (call) => ({ ...call, backgrounds: true })), run);
        fake.stopFails = true;
        return fake;
      },
    });
    try {
      const outcome = await world.session.send("hello");
      expect(outcome).toMatchObject({ state: "failed" });
      expect(outcome.reason).toMatch(/could not stop a shell command/);
      const host = fake as FakeOpenCode | null;
      expect(host?.stopped).toEqual(["sh_fake_call_bg"]);
      expect([...(host?.running ?? ["?"])]).toEqual([]);
    } finally {
      world.close();
    }
  });
});

describe("D-505: no command sees JUNO's or OpenCode's secrets", () => {
  // proves D-505 (review round 1, finding 2): the server's password, the configuration holding the channel's token, and
  // the provider keys are removed from a shell command's environment before it starts; the rest of it is kept
  it("starts every shell command without the password, the token or the provider keys", async () => {
    const environments: Readonly<Record<string, string | undefined>>[] = [];
    const world = await OpenWorld.open(BACKGROUNDED, {
      environment: { SCRIPTED_KEY: "stand-in" },
      host: (turns, run) => new FakeOpenCode(turns, (call, input, context) => {
        if (context.env !== undefined) environments.push(context.env);
        run(call, input, context);
      }),
    });
    try {
      expect(await world.session.send("hello")).toMatchObject({ state: "ended" });
      expect(environments).toHaveLength(1);
      const names = Object.keys(environments[0] ?? {});
      for (const hidden of [...OPEN_HIDDEN_VARIABLES, "SCRIPTED_KEY"]) expect(names).not.toContain(hidden);
      // The rest is kept: the agent account's own PATH and OpenCode's own settings.
      expect(environments[0]?.["PATH"]).toBeDefined();
      expect(environments[0]?.["OPENCODE_DISABLE_PROJECT_CONFIG"]).toBe("1");
      expect(JSON.stringify(environments[0])).not.toContain("stand-in");
    } finally {
      world.close();
    }
  });

  // proves D-505 (fail closed): an OpenCode whose plugin cannot hide the secrets (no shell hook) is never used: the
  // plugin refuses to load, so it never reports ready, and the session fails at the start deadline with no tool run
  it("never uses an OpenCode that cannot hide the secrets from its commands", async () => {
    let runs = 0;
    const world = await OpenWorld.open(BACKGROUNDED, { operator: { "engine.open.start_deadline": 1_000 }, host: (turns, run) => new FakeOpenCode(turns, (call, input, context) => { runs += 1; run(call, input, context); }, "no_shell_hook") });
    try {
      const outcome = await world.session.send("hello");
      expect(outcome).toMatchObject({ state: "failed" });
      expect(outcome.reason).toMatch(/did not report ready/);
      expect(runs).toBe(0);
    } finally {
      world.close();
    }
  });
});

describe("D-669: a stopped session's calls let go of the project once nothing of them is alive", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A launcher whose processes' ends the test tells, and what the engine tells the kernel, in order. */
  function watched(): { readonly launcher: RecordingLauncher; readonly gone: () => void; readonly order: string[]; readonly released: Promise<void> } {
    const order: string[] = [];
    let gone: () => void = () => undefined;
    const ended = new Promise<void>((resolve) => (gone = resolve));
    const launcher = new RecordingLauncher();
    const start = launcher.launch.bind(launcher);
    vi.spyOn(launcher, "launch").mockImplementation((spec) => Object.assign(start(spec) as StandInProcess, { gone: ended }));
    vi.spyOn(MediatedSessions.prototype, "stopping").mockImplementation(() => void order.push("stopping"));
    const released = new Promise<void>((resolve) => {
      vi.spyOn(MediatedSessions.prototype, "callsGone").mockImplementation(() => {
        order.push("released");
        resolve();
      });
    });
    return { launcher, order, released, gone: () => { order.push("gone"); gone(); } };
  }

  // proves D-669: the session's outcome does not wait for it; the kernel is told only once the launcher says that nothing is alive
  it("tells the kernel after the launcher's word, not at the stop", async () => {
    const { launcher, gone, order, released } = watched();
    const world = await OpenWorld.open({ granted: true, turns: [{ calls: [], usage, held: true }] }, { launcher });
    try {
      const run = world.session.send("hello");
      await world.asked();
      await world.session.stop();
      world.release();
      expect(await run).toMatchObject({ state: "stopped" });
      // Everything already due has run: nothing but the launcher's word is waited for.
      await new Promise((resolve) => setImmediate(resolve));
      expect(order).not.toContain("released");
      gone();
      await released;
      expect(order[0]).toBe("stopping");
      expect(order.slice(-2)).toEqual(["gone", "released"]);
    } finally {
      world.close();
    }
  });

  // proves note 2 of 2.9's round 3 (B-485): a stop while the kernel judges denies the call, and its lock is let go only
  // once that judgement is over, even when nothing is alive before
  it("waits for a call the kernel is judging as the session is stopped", async () => {
    const { launcher, gone, order, released } = watched();
    const world = await OpenWorld.open({ granted: true, turns: [{ calls: [{ id: "call_1", kind: "tool", marker: "conformance-marker-960" }], usage }, { calls: [], usage }] }, { launcher });
    const judge = Object.getOwnPropertyDescriptor(MediatedSessions.prototype, "preToolUse")?.value as MediatedSessions["preToolUse"];
    vi.spyOn(MediatedSessions.prototype, "preToolUse").mockImplementation(async function (this: MediatedSessions, input) {
      await world.session.stop();
      gone();
      const decision = await judge.call(this, input);
      order.push("judged");
      return decision;
    });
    try {
      expect(await world.session.send("hello")).toMatchObject({ state: "stopped" });
      await released;
      expect(order.indexOf("released")).toBeGreaterThan(order.indexOf("judged"));
      expect(world.trace().filter((event) => event.kind === "executed")).toEqual([]);
    } finally {
      world.close();
    }
  });

  // proves D-669 with D-445: a session that fails for good cannot be stopped any more, so it lets go by itself
  it("does the same for a session that failed", async () => {
    const { launcher, gone, released } = watched();
    launcher.refuse = "refused (R2)";
    const world = await OpenWorld.open({ granted: true, turns: [{ calls: [], usage }] }, { launcher });
    try {
      expect(await world.session.send("hello")).toMatchObject({ state: "failed" });
      gone();
      await released;
    } finally {
      world.close();
    }
  });
});
