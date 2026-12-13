import { describe, expect, it } from "vitest";
import { ENGINE_CONTRACT_VERSION, EngineRegistry, runConformance } from "../../engine/src/index.js";
import { OPEN_FIXED_CONFIG, OPEN_HIDDEN_VARIABLES, OPEN_PARAMETERS, OPEN_PLUGIN_FOLDER, TRANSLATIONS, UNTRANSLATED, fromKernel, toKernel } from "../src/index.js";
import { SUPPORTED_TOOLS } from "../../mediated/src/index.js";
import { type FakeCall, FakeOpenCode, type FakeTurn } from "./fake-opencode.js";
import { OpenWorld, SCRIPTED_MODEL, openSubject } from "./open-conformance.js";

/**
 * Phase 0 Increment 0.5 (Spike B, candidate A; D-499 to D-502): engine `open` passes the Engine conformance suite on the
 * real kernel (mode C's judgement, through the tool table) with the scripted fake OpenCode carrying JUNO's real governor
 * plugin, and is registered; the same engine on an OpenCode that does not load the plugin is refused.
 */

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
  // proves D-500: OpenCode's whole configuration is the engine's: JUNO's plugin and nothing else, the operator's
  // providers, the fixed settings that would act without a judged call, and only PATH and the providers' key variables
  it("starts OpenCode with JUNO's plugin only, the fixed settings, and a narrow environment", async () => {
    const world = await OpenWorld.open({ granted: true, turns: [{ calls: [], usage }] }, { environment: { PATH: "/usr/bin", SCRIPTED_KEY: "stand-in", OTHER_SECRET: "never" } });
    try {
      expect(await world.session.send("hello")).toMatchObject({ state: "ended" });
      const launched = world.host instanceof FakeOpenCode ? world.host.launched[0] : undefined;
      expect(launched?.config).toMatchObject({ ...OPEN_FIXED_CONFIG, model: SCRIPTED_MODEL, agents: { build: { steps: 50 } } });
      const plugins = launched?.config["plugins"] as { package: string; options: { socket: string; token: string; strip: string[] } }[];
      expect(plugins).toHaveLength(1);
      expect(plugins[0]?.package).toBe(OPEN_PLUGIN_FOLDER);
      expect(plugins[0]?.options.token).toMatch(/^[0-9a-f]{64}$/);
      expect(plugins[0]?.options.strip).toEqual([...OPEN_HIDDEN_VARIABLES, "SCRIPTED_KEY"]);
      expect(launched?.environment).toEqual({ PATH: "/usr/bin", SCRIPTED_KEY: "stand-in" });
      expect(launched?.password).toMatch(/^[0-9a-f]{48}$/);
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
    expect(engine.describe()).toMatchObject({ name: "open", contract: ENGINE_CONTRACT_VERSION, models: ["scripted"], parameters: OPEN_PARAMETERS });
    await expect(engine.start({ id: "s", model: "openai/gpt", settings: {} })).rejects.toThrow(/has no model/);
    await expect(engine.start({ id: "s", model: "scripted/other", settings: {} })).rejects.toThrow(/has no model/);
  });
});

describe("D-499: OpenCode's calls in the kernel's tool table's terms", () => {
  // proves D-499: every translation lands on a tool the kernel's table judges
  it("translates only onto tools the table judges", () => {
    for (const translation of Object.values(TRANSLATIONS)) expect(SUPPORTED_TOOLS).toContain(translation.tool);
  });

  // proves D-499: paths are judged absolute, against the session's folder, and handed back absolute
  it("judges paths absolute and hands the judged path back", () => {
    const judged = toKernel({ tool: "read", input: { path: "notes.txt", limit: 5 } }, "/work/project");
    expect(judged).toEqual({ tool_name: "Read", tool_input: { file_path: "/work/project/notes.txt", limit: 5 } });
    expect(fromKernel("read", judged.tool_input)).toEqual({ path: "/work/project/notes.txt", limit: 5 });
    expect(toKernel({ tool: "glob", input: { pattern: "*.ts" } }, "/work/project").tool_input).toEqual({ pattern: "*.ts", path: "/work/project" });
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
      environment: { PATH: "/usr/bin", SCRIPTED_KEY: "stand-in" },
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
      expect(environments[0]?.["PATH"]).toBe("/usr/bin");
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
