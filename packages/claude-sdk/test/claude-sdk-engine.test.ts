import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ENGINE_CONTRACT_VERSION, EngineRegistry, type GivenFile, IsolationError, agentAccountLauncher, runConformance } from "../../engine/src/index.js";
import { RecordingLauncher, type StandInProcess } from "../../engine/test/index.js";
import { API_KEY_VARIABLES, CLAUDE_SDK_DISABLED_TOOLS, CLAUDE_SDK_PARAMETERS, CLAUDE_SDK_PROVIDER, COMMAND_TOOL, type ClaudeSdk, ClaudeSdkEngine, ClaudeSdkLoadError, type SdkOptions, loadClaudeSdk } from "../src/index.js";
import { CLAUDE_CODE_TOOLS, type EngineBoxes, MediatedSessions, SUPPORTED_TOOLS, standInBoxes } from "../../mediated/src/index.js";
import { type FakeCall, FakeClaudeSdk } from "../src/scripted-sdk.js";
import { ClaudeSdkWorld, claudeSdkSubject } from "./claude-sdk-conformance.js";

/**
 * Phase 0 Increment 0.4 (Spike A; D-495 to D-497): engine `claude-sdk` passes the Engine conformance suite on the real
 * kernel (mode C's judgement of Claude Code's calls) with the scripted fake SDK, and is registered; the same engine
 * given an SDK that skips its interception is refused.
 */

const usage = { tokens_in: 1, tokens_out: 1, tokens_cached: 0 };

describe("Increment 0.4 done-when: engine claude-sdk passes the conformance suite", () => {
  // proves item 1 and architecture §4.1: every property of the suite holds for claude-sdk on the real kernel, and the
  // registry takes it
  it("passes every property and is registered", async () => {
    const report = await runConformance(claudeSdkSubject());
    expect(report.results.filter((result) => !result.passed)).toEqual([]);
    expect(report.passed).toBe(true);
    const registry = new EngineRegistry();
    expect(registry.register(claudeSdkSubject().engine, report)).toEqual({ registered: true });
    expect(registry.names()).toEqual(["claude-sdk"]);
  }, 60_000);

  // proves CLAUDE.md rule 9: the same engine on an SDK that never calls its hooks and allows every permission (an
  // interception that is not there) fails routes_every_call and the deny and park properties, and is not registered
  it("refuses the engine when the SDK skips its interception", async () => {
    const skipping = (fake: ClaudeSdk): ClaudeSdk => ({
      query: ({ prompt, options }) => fake.query({ prompt, options: { ...options, hooks: { PreToolUse: [], PostToolUse: [], PostToolUseFailure: [] }, canUseTool: () => Promise.resolve({ behavior: "allow" }) } }),
    });
    const subject = claudeSdkSubject({ sdk: skipping });
    const report = await runConformance(subject);
    const failed = report.results.filter((result) => !result.passed).map((result) => result.property);
    expect(failed).toEqual(expect.arrayContaining(["routes_every_call", "obeys_park_and_resume"]));
    const registration = new EngineRegistry().register(subject.engine, report);
    expect(registration.registered).toBe(false);
  }, 60_000);
});

describe("Increment 0.4 item 1: what the engine asks the SDK for", () => {
  // proves item 1 and D-495: the engine describes itself; the SDK gets JUNO's table's tools as its whole base set, every
  // other built-in tool off, no settings file, no MCP server, a PreToolUse hook for every tool that blocks the call if
  // it fails, and canUseTool
  it("gives the SDK only the judged tools, no settings, and a blocking hook for every tool", async () => {
    const world = await ClaudeSdkWorld.open({ granted: true, turns: [{ calls: [], usage }] });
    try {
      expect(await world.session.send("hello")).toMatchObject({ state: "ended" });
      const options: SdkOptions | undefined = world.fake.received[0];
      expect(options?.tools).toEqual(CLAUDE_CODE_TOOLS.map((tool) => (tool === "Bash" ? COMMAND_TOOL : tool)));
      expect(SUPPORTED_TOOLS.filter((tool) => CLAUDE_SDK_DISABLED_TOOLS.includes(tool))).toEqual([]);
      // D-530 (Increment 1.4): the coding tools are in the base set; Patch is engine open's only (Claude Code has none).
      expect(options?.tools).toEqual(expect.arrayContaining(["Grep", "TodoWrite", "WebSearch"]));
      expect(options?.tools).not.toContain("Patch");
      expect(options?.disallowedTools).toEqual([...CLAUDE_SDK_DISABLED_TOOLS]);
      expect(options).toMatchObject({ settingSources: [], strictMcpConfig: true, mcpServers: {}, permissionMode: "default", systemPrompt: { type: "preset", preset: "claude_code" } });
      // D-772: Claude is told its own name, who serves it, and the model he chose.
      expect(options?.systemPrompt.append).toContain("You are Claude, made by Anthropic");
      expect(options?.systemPrompt.append).toContain("The user chose the model sonnet");
      for (const event of ["PreToolUse", "PostToolUse", "PostToolUseFailure"] as const) {
        expect(options?.hooks[event]).toHaveLength(1);
        expect(options?.hooks[event][0]).toMatchObject({ onFailure: "block" });
        expect(options?.hooks[event][0]?.matcher).toBeUndefined();
      }
      expect(options?.sessionId).toMatch(/^[0-9a-f-]{36}$/);
      for (const name of API_KEY_VARIABLES) expect(options?.env).not.toHaveProperty(name);
    } finally {
      world.close();
    }
  });

  // proves item 1: a later input goes on with the same conversation (the SDK's resume), and no call of the model's
  // runs without the kernel
  it("goes on with the same conversation for a later input", async () => {
    const world = await ClaudeSdkWorld.open({ granted: true, turns: [{ calls: [], usage }, { calls: [], usage }] });
    try {
      await world.session.send("first");
      expect(await world.session.send("second")).toMatchObject({ state: "ended" });
      expect(world.fake.received[1]?.resume).toBe(world.fake.received[0]?.sessionId);
      expect(world.session.usage().turns).toBe(2);
    } finally {
      world.close();
    }
  });

  // proves the contract: a session stopped before any input never starts a conversation
  it("stops a session before any input without starting one", async () => {
    const world = await ClaudeSdkWorld.open({ granted: true, turns: [{ calls: [], usage }] });
    try {
      expect(await world.session.stop()).toMatchObject({ state: "stopped" });
      expect(await world.session.send("late")).toMatchObject({ state: "stopped" });
      expect(world.fake.received).toEqual([]);
    } finally {
      world.close();
    }
  });

  // proves the engine's description (architecture §4.1)
  it("describes itself with its provider and its registered parameters", () => {
    expect(claudeSdkSubject().engine.describe()).toMatchObject({ name: "claude-sdk", contract: ENGINE_CONTRACT_VERSION, models: [CLAUDE_SDK_PROVIDER], parameters: CLAUDE_SDK_PARAMETERS });
  });
});

describe("D-495: the SDK is loaded only from the file the operator names", () => {
  // proves D-495: a relative path, a missing file and a module without query() are each refused with the reason
  it("refuses a relative path, a missing file and a module that is not the SDK", async () => {
    await expect(loadClaudeSdk("sdk.mjs")).rejects.toThrow(ClaudeSdkLoadError);
    await expect(loadClaudeSdk(resolve("/nonexistent/claude-agent-sdk/sdk.mjs"))).rejects.toThrow(/could not be loaded/);
    await expect(loadClaudeSdk(fileURLToPath(new URL("./fake-sdk.ts", import.meta.url)))).rejects.toThrow(/does not export the SDK's query/);
  });
});

describe("R2 (Phase 1 Increment 1.1; D-511): Claude Code runs as the agent account", () => {
  // proves item 1 and item 2: Claude Code is started through the agent account's launcher, the program the engine
  // names, in the session's folder, in the agent account's own home; the SDK gets none of the service's environment,
  // only its own variables reach the launcher, and the agent account's own key variables are removed (the parameter's
  // default); the process's input is closed when the conversation ends
  it("starts Claude Code through the launcher, with none of the service's environment", async () => {
    const launcher = new RecordingLauncher();
    const world = await ClaudeSdkWorld.open({ granted: true, turns: [{ calls: [], usage }] }, { launcher, program: "/opt/claude-code/bin/claude" });
    try {
      expect(await world.session.send("hello")).toMatchObject({ state: "ended" });
      // JUNO's own two alone (D-661): Claude Code's memory is off, and a file is never put into a message by its name.
      const own = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1" };
      expect(world.fake.received[0]?.env).toEqual(own);
      expect(world.fake.received[0]?.settings).toEqual({ autoMemoryEnabled: false });
      expect(world.fake.received[0]?.pathToClaudeCodeExecutable).toBe("/opt/claude-code/bin/claude");
      expect(launcher.launches).toHaveLength(1);
      const launched = launcher.launches[0];
      expect(launched).toMatchObject({ program: "/opt/claude-code/bin/claude", home: "account", env: { CLAUDE_CODE_ENTRYPOINT: "sdk-ts" } });
      expect(launched?.cwd).toMatch(/[\\/]work[\\/]project$/);
      expect(Object.keys(launched?.env ?? {}).sort()).toEqual([...Object.keys(own), "CLAUDE_CODE_ENTRYPOINT"].sort());
      expect([...(launched?.remove ?? [])].sort()).toEqual([...API_KEY_VARIABLES].sort());
      expect(launcher.processes[0]?.stdin.writableEnded).toBe(true);
    } finally {
      world.close();
    }
  });

  // proves Increment 2.9 item 6 (D-662): the usage reported, and what the session has spent, are the turn's final counts,
  // not the ones its stream began with, which the scripted SDK's assistant message holds as the real one's does
  it("counts a turn's final tokens", async () => {
    const world = await ClaudeSdkWorld.open({ granted: true, turns: [{ calls: [], usage: { tokens_in: 3, tokens_out: 812, tokens_cached: 5 } }] });
    try {
      await world.session.send("hello");
      expect(world.session.events()).toContainEqual({ type: "usage", tokens_in: 3, tokens_out: 812, tokens_cached: 5 });
      expect(world.session.usage()).toMatchObject({ tokens: 820, turns: 1 });
    } finally {
      world.close();
    }
  });

  // proves Increment 2.9 item 7 (D-664): a call Claude Code or another guard refuses before JUNO is asked, and one JUNO
  // itself refuses without the kernel, are each reported once with the reason; a kernel's denial only as its decision
  it("reports every call that did not run, whichever guard refused it", async () => {
    const turn = (...calls: FakeCall[]) => ({ calls, usage: { input_tokens: 1, output_tokens: 1 } });
    const sdk = new FakeClaudeSdk([turn({ id: "t1", name: "Nope", input: {}, refused: "No such tool available: Nope" }, { id: "t2", name: "Nope", input: {} }, { id: "t3", name: "Read", input: { file_path: "a" } }), turn()], () => undefined);
    const world = await ClaudeSdkWorld.open({ granted: true, turns: [] }, { sdk: () => ({ query: ({ prompt, options }) => {
      // The third call arrives as from another conversation, which JUNO refuses by itself.
      const PreToolUse = options.hooks.PreToolUse.map((matcher) => ({ ...matcher, hooks: matcher.hooks.map((judge): typeof judge => (input, ...rest) => judge(input["tool_use_id"] === "t3" ? { ...input, session_id: "another" } : input, ...rest)) }));
      return sdk.query({ prompt, options: { ...options, hooks: { ...options.hooks, PreToolUse } } });
    } }) });
    try {
      await world.session.send("hello");
      const events = world.session.events();
      expect(events.filter((event) => event.type === "tool_blocked")).toEqual([
        { type: "tool_blocked", call: "t1", tool: "Nope", reason: "No such tool available: Nope" },
        { type: "tool_blocked", call: "t3", tool: "Read", reason: expect.stringContaining("does not come from this session's conversation") as string },
      ]);
      expect(events.filter((event) => event.type === "tool_decision")).toEqual([expect.objectContaining({ tool: "Nope", decision: "deny" })]);
    } finally {
      world.close();
    }
  });

  // proves D-760: where nothing holds Claude Code, a file no AI may have is neither read nor searched, whether the call
  // names it, a link to it or a folder above it; a search is told where it can look; and where a sandbox holds, it decides
  it("keeps Claude Code's own tools from the secret files where nothing else does", async () => {
    const turn = (...calls: FakeCall[]) => ({ calls, usage: { input_tokens: 1, output_tokens: 1 } });
    for (const holds of [false, true]) {
      const ran: unknown[] = [];
      const sdk = new FakeClaudeSdk([turn({ id: "s1", name: "Grep", input: { pattern: "KEY" } }, { id: "s2", name: "Read", input: { file_path: "src/secrets.ts" } }, { id: "s3", name: "Grep", input: { pattern: "KEY", path: "docs" } }, { id: "s4", name: "Read", input: { file_path: "linked/secrets.ts" } }), turn()], (_call, input) => void ran.push(input));
      const boxes: EngineBoxes = async (cwd, home) => {
        for (const folder of ["src", "docs"]) mkdirSync(join(cwd, folder), { recursive: true });
        for (const file of ["src/secrets.ts", "docs/a.md", "b.md"]) writeFileSync(join(cwd, file), "KEY");
        symlinkSync(join(cwd, "src"), join(cwd, "linked"), "junction");
        const box = await standInBoxes(cwd, home);
        return { ...box, confines: (own) => ({ ...box.confines(own), refuse: [join(cwd, "src", "secrets.ts")] }) };
      };
      const world = await ClaudeSdkWorld.open({ granted: true, turns: [] }, { sdk: () => sdk, boxes, capabilities: ["cc.read", "cc.grep"], launcher: new RecordingLauncher({ boxed: true, holds }) });
      try {
        await world.session.send("hello");
        const blocked = world.session.events().filter((event) => event.type === "tool_blocked").map(({ call, reason }) => [call, reason]);
        if (holds) expect(blocked).toEqual([]);
        else {
          expect(blocked.map(([call]) => call)).toEqual(["s1", "s2", "s4"]);
          expect(blocked[0]?.[1]).toMatch(/nothing keeps a search out of them\. These in it hold none.*: .*b\.md, docs/);
          expect(blocked[0]?.[1]).not.toMatch(/linked|src/);
          expect(ran).toHaveLength(1);
        }
      } finally {
        world.close();
      }
    }
  });

  // proves item 3's refusal at start: a launcher that refuses (the process would run as the service's account) means
  // the conversation never starts, no tool runs, and the session fails with the refusal
  it("fails the session, with no call run, when the launcher refuses the process", async () => {
    const launcher = new RecordingLauncher();
    launcher.refuse = "the engine's process runs as the service's account (uid 1000), so it is refused (R2)";
    const world = await ClaudeSdkWorld.open({ granted: true, turns: [{ calls: [{ id: "toolu_refused", kind: "tool", marker: "conformance-marker-960" }], usage }, { calls: [], usage }] }, { launcher });
    try {
      const outcome = await world.session.send("hello");
      expect(outcome).toMatchObject({ state: "failed" });
      expect(outcome.reason).toMatch(/service's account/);
      expect(world.trace()).toEqual([]);
    } finally {
      world.close();
    }
  });

  // proves R2 at construction: a launcher whose agent account is the service's own account, or root, is refused before
  // any engine can use it
  it("refuses an agent account that is the service's own or root", () => {
    const own = typeof process.getuid === "function" ? process.getuid() : 0;
    expect(() => agentAccountLauncher({ socket: "/nonexistent/launcher.sock", account: own })).toThrow(IsolationError);
    expect(() => agentAccountLauncher({ socket: "/nonexistent/launcher.sock", account: 0 })).toThrow(/root|service's own/);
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
    const world = await ClaudeSdkWorld.open({ granted: true, turns: [{ calls: [], usage, held: true }] }, { launcher });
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
    const world = await ClaudeSdkWorld.open({ granted: true, turns: [{ calls: [{ id: "call_1", kind: "tool", marker: "conformance-marker-960" }], usage }, { calls: [], usage }] }, { launcher });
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
    const world = await ClaudeSdkWorld.open({ granted: true, turns: [{ calls: [], usage }] }, { launcher });
    try {
      expect(await world.session.send("hello")).toMatchObject({ state: "failed" });
      gone();
      await released;
    } finally {
      world.close();
    }
  });
});

describe("Item 2 of the director's seven points: files with a message (D-783)", () => {
  const notes: GivenFile = { id: "a1", name: "notes.md", kind: "text", media: "text/plain", bytes: () => new Uint8Array(), text: "the launch is on Tuesday", cut: false, only: null };
  const shot: GivenFile = { id: "a2", name: "shot.png", kind: "picture", media: "image/png", bytes: () => new Uint8Array([1, 2, 3]), text: null, cut: false, only: null };
  const paper: GivenFile = { id: "a3", name: "d.pdf", kind: "pdf", media: "application/pdf", bytes: () => new Uint8Array([4]), text: "page words", cut: false, only: null };
  const attached = { a1: notes, a2: shot, a3: paper };

  // proves D-783: a picture and a PDF go to Claude Code as they are, a text file's words as data
  it("sends a picture and a PDF as they are, and a text file's words framed as data", async () => {
    const world = await ClaudeSdkWorld.open({ granted: true, turns: [{ calls: [], usage }] }, { attached });
    try {
      expect(await world.session.send("read these", ["a1", "a2", "a3"])).toMatchObject({ state: "ended" });
      expect(world.fake.sent[0]?.map((block) => block.type)).toEqual(["image", "document", "text"]);
      expect(world.fake.sent[0]?.[0]).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } });
      expect(world.fake.prompts[0]).toContain("<attached-a1>\nthe launch is on Tuesday\n</attached-a1>");
      expect(world.fake.prompts[0]).toContain("read these");
    } finally {
      world.close();
    }
  });

  // proves D-766 and D-783: with JUNO's record of a conversation go the files said in it
  it("sends the earlier files again where Claude Code has no record of the conversation", async () => {
    const world = await ClaudeSdkWorld.open({ granted: true, turns: [{ calls: [], usage }] }, { attached, earlier: { kept: "00000000-0000-4000-8000-000000000000", record: "You asked about the launch.", files: ["a1"] } });
    try {
      await world.session.send("and the date?");
      expect(world.fake.prompts.at(-1)).toContain("You asked about the launch.");
      expect(world.fake.prompts.at(-1)).toContain("the launch is on Tuesday");
    } finally {
      world.close();
    }
  });
});

describe("Contract 1.10: a deleted conversation leaves Claude Code's records (D-795)", () => {
  const gone = "0b9f6c1e-2a4d-4f7b-9c3e-1a2b3c4d5e6f";
  const kept = "7a1e2b3c-4d5e-4f60-8a9b-0c1d2e3f4a5b";

  // proves D-795: in every project's home, whatever Claude Code named by the conversation goes, with its lines of the
  // history; the other conversation's stay, and a link a model's program planted is never followed
  it("removes what is named by the conversation, and nothing else", async () => {
    const home = mkdtempSync(join(tmpdir(), "juno-claude-home-"));
    try {
      const own = join(home, "projects", "abc", ".claude");
      const outside = join(home, "outside");
      for (const folder of [join(own, "projects", "slug", gone, "subagents"), join(own, "file-history", gone), join(own, "todos"), outside]) mkdirSync(folder, { recursive: true });
      const theirs = [join(own, "projects", "slug", `${gone}.jsonl`), join(own, "projects", "slug", gone, "subagents", "a.jsonl"), join(own, "file-history", gone, "copy"), join(own, "todos", `${gone}-agent-x.json`)];
      const others = [join(own, "projects", "slug", `${kept}.jsonl`), join(outside, `${gone}.txt`)];
      for (const file of [...theirs, ...others]) writeFileSync(file, "words\n");
      writeFileSync(join(own, "history.jsonl"), `{"sessionId":"${gone}","display":"go"}\n{"sessionId":"${kept}","display":"stay"}\n`);
      // A junction on Windows, which needs no right.
      symlinkSync(outside, join(own, "linked"), "junction");
      const engine = new ClaudeSdkEngine({ box: { home } } as unknown as ConstructorParameters<typeof ClaudeSdkEngine>[0]);
      await engine.forget([gone, "..", "a"]);
      expect(theirs.filter((file) => existsSync(file))).toEqual([]);
      expect(others.filter((file) => !existsSync(file))).toEqual([]);
      expect(readFileSync(join(own, "history.jsonl"), "utf8")).toBe(`{"sessionId":"${kept}","display":"stay"}\n`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  // proves D-795's honesty: with no home JUNO can open, the engine says the record may remain
  it("says so when it cannot open where the record is kept", async () => {
    const engine = new ClaudeSdkEngine({} as unknown as ConstructorParameters<typeof ClaudeSdkEngine>[0]);
    await expect(engine.forget([gone])).rejects.toThrow(/cannot open/);
  });
});
