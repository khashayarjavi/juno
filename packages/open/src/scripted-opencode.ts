import { platform } from "../../platform/src/index.js";
import { type AddressInfo, createServer } from "node:net";
import { dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import { pathToFileURL } from "node:url";
import { type AgentLauncher, ScriptedToolClient } from "../../engine/src/index.js";
import { type OpenCodeHost, type OpenCodeLaunch, type OpenCodeServer, type OpenMessage, GOVERNOR_PLUGIN, openCodeAgentLaunch } from "./opencode.js";

/**
 * The scripted OpenCode (D-002; Phase 0 Increment 0.5; D-502; in the package's own code since Phase 1 Increment 1.8,
 * D-549, for the conformance suite the service runs when it registers the engine): it plays OpenCode's server and the model, so CI
 * needs no program, no provider and no key. It loads JUNO's real governor plugin, from the folder the engine's
 * configuration names, with the options it gives, exactly as OpenCode 2.5.1 does (`setup(context)`, then
 * `context.tool.hook`), and keeps to what OpenCode was observed to do where that decides whether a tool runs
 * (docs/evidence/phase-0-open.md, the run of 2026-12-13):
 *   - a turn's calls run side by side: each passes every `execute.before` hook first, the calls' hooks starting in the
 *     turn's order and none waiting for another call; a hook that throws blocks the call (its result is the error) and
 *     the session goes on; a hook may replace the input, and the call runs with it;
 *   - after a call ran, every `execute.after` hook gets its result;
 *   - `agents.build.steps` is the most model turns of one input, the last of them asked without tools: from turn
 *     `steps` on, a turn's calls are dropped (at 1, the only turn has no tools);
 *   - an interrupt ends the agent at the next turn;
 *   - a shell command starts with the server's own environment, which every `shell` `create.before` hook may change;
 *   - a shell command moved to the background has a result at once (`shellID`, `exitCode: null`) and runs on until it
 *     is stopped (`DELETE /api/shell/:id`); a plugin whose `setup` throws is not loaded.
 *   - an MCP server of the configuration is started as named, and each tool it lists is the model's `<server>_<tool>`
 *     (observed 2026-12-22); a call goes to that server once the hooks let it, with the input they left;
 *   - the server's process is started as the real host starts it (`openCodeAgentLaunch`, D-511): through the agent
 *     account's launcher when the test gives one (`launcher`; the rootless jobs give the real one), and a shell command
 *     starts with that request's environment, the agent account's own beneath it;
 * Where OpenCode's behaviour was not observed it takes the reading less forgiving to the engine: a held turn is answered
 * once the world releases it and its calls are played out even after an interrupt (as a late answer would be), and a
 * server whose plugin never reports ready still serves.
 */

/**
 * `backgrounds`: a shell call OpenCode moves to the background (its timeout ran out, or it asked to): its result arrives
 * while it still runs, saying so (`true`), or, the reading less forgiving to the engine, in words the engine does not
 * recognise (`"unreported"`).
 */
export type FakeCall = { readonly id: string; readonly tool: string; readonly input: Readonly<Record<string, unknown>>; readonly backgrounds?: boolean | "unreported"; /** OpenCode refuses it before any plugin is asked, with these words. */ readonly refused?: string };
/** What a call ran with: for a shell command, the environment it started with, after every `create.before` hook. */
export type FakeRunContext = { readonly env?: Readonly<Record<string, string | undefined>> };
export type FakeRun = (call: FakeCall, input: Readonly<Record<string, unknown>>, context: FakeRunContext) => void;
export type FakeTurn = { readonly calls: readonly FakeCall[]; readonly tokens: { readonly input: number; readonly output: number; readonly cache: { readonly read: number; readonly write: number } }; readonly text?: string; /** The provider answered with this error instead. */ readonly error?: { readonly type: string; readonly message: string; readonly status?: number }; readonly held?: () => Promise<void> };

export type FakeFlaw = "none" | "skips_hooks" | "no_plugin" | "no_shell_hook";

type Hook = (event: Record<string, unknown>) => Promise<void> | void;

export class FakeOpenCode implements OpenCodeHost {
  /** Whether it plays an OpenCode in a box of the system's own: as every engine of JUNO's runs where JUNO has no account of its own. */
  boxed = !platform().accounts.separate;
  /** What the engine launched each server with: its configuration, environment and folders. */
  readonly launched: OpenCodeLaunch[] = [];
  readonly #turns: FakeTurn[];
  readonly #run: FakeRun;
  readonly #flaw: FakeFlaw;
  /** The shell commands still running in the background, and the ones the engine stopped, in order. */
  readonly running = new Set<string>();
  readonly stopped: string[] = [];
  /** What happened, in order: `stopped:<shell>` when a command was stopped, `result:<call>` once a call's `execute.after` hooks returned. */
  readonly order: string[] = [];
  /** JUNO's standing instructions as each prompt found them, in order (Phase 2 Increment 2.2). */
  readonly instructed: string[] = [];
  /** The tools the configured MCP servers listed, as the model calls them, and every answer one gave to a call. */
  readonly offered: string[] = [];
  readonly served: Readonly<Record<string, unknown>>[] = [];
  /** The session of each prompt, in order. */
  readonly asked: string[] = [];
  /** The model each prompt ran on, in order, as `<provider>/<model>` (D-542: a switch in place takes the next prompt). */
  readonly prompted: string[] = [];
  /** A test's OpenCode that cannot stop a shell command (`DELETE /api/shell/:id` fails). */
  stopFails = false;
  /** The agent account's launcher each server's process is started through (D-511); none: no process is started. */
  launcher: AgentLauncher | null = null;

  /**
   * `turns`: the model's answers, across inputs (a resume goes on with the next); `run`: the tool's own effect; `flaw`: a
   * test's broken OpenCode, which loads the plugin but never calls its hooks (`skips_hooks`), or never loads it (`no_plugin`).
   */
  constructor(turns: readonly FakeTurn[], run: FakeRun, flaw: FakeFlaw = "none") {
    this.#turns = [...turns];
    this.#run = run;
    this.#flaw = flaw;
  }

  readonly #conversations = new Map<string, OpenMessage[]>();
  #conversationOf(home: string | undefined): OpenMessage[] {
    const messages = (home === undefined ? undefined : this.#conversations.get(home)) ?? [];
    if (home !== undefined) this.#conversations.set(home, messages);
    return messages;
  }

  async launch(options: OpenCodeLaunch): Promise<OpenCodeServer> {
    this.launched.push(options);
    const request = openCodeAgentLaunch(options);
    const started = this.launcher?.launch(request) ?? null;
    if (started !== null) await started.started;
    const hooks: Hooks = { before: [], after: [], commands: [] };
    const juno = options.box === undefined ? null : await junoAddress(options.box.address);
    const placed = (text: string): string => (juno === null ? text : text.replaceAll("JUNO_ADDRESS", juno.address));
    // In a box OpenCode finds the plugin by itself, and the plugin finds its options.
    const plugins = options.box !== undefined ? [{ package: dirname(GOVERNOR_PLUGIN), options: JSON.parse(placed(JSON.stringify(options.box.governor))) as unknown }] : Array.isArray(options.config["plugins"]) ? (options.config["plugins"] as { package: string; options: unknown }[]) : [];
    if (this.#flaw !== "no_plugin") {
      for (const entry of plugins) {
        const loaded = (await import(pathToFileURL(join(entry.package, "index.js")).href)) as { default: { setup: (context: unknown) => Promise<void> } };
        const registered: Hooks = { before: [], after: [], commands: [] };
        const register = (list: Hook[], callback: Hook): Promise<{ dispose: () => Promise<void> }> => {
          list.push(callback);
          return Promise.resolve({ dispose: () => Promise.resolve() });
        };
        try {
          await loaded.default.setup({
            options: entry.options,
            tool: { hook: (name: string, callback: Hook) => register(name === "execute.before" ? registered.before : registered.after, callback) },
            // OpenCode's shell domain (`context.shell`), named as OpenCode names it.
            ...(this.#flaw === "no_shell_hook" ? {} : Object.fromEntries([["shell", { hook: (name: string, callback: Hook) => register(name === "create.before" ? registered.commands : [], callback) }]])),
          });
        } catch {
          continue;
        }
        hooks.before.push(...registered.before);
        hooks.after.push(...registered.after);
        hooks.commands.push(...registered.commands);
      }
    }
    const clients = new Map<string, ScriptedToolClient>();
    const servers = (options.config["mcp"] as { servers: Record<string, { command: string[] }> } | undefined)?.servers ?? {};
    for (const [name, { command }] of Object.entries(servers)) {
      const client = await ScriptedToolClient.open({ command: placed(String(command[0])), args: command.slice(1).map(placed) });
      clients.set(name, client);
      this.offered.push(...(await client.tools()).map((tool) => `${name}_${tool.name}`));
    }
    const agents = options.config["agents"] as { build?: { steps?: number } } | undefined;
    // The environment the real host starts OpenCode with (opencode.ts), which its shell commands inherit; the agent
    // account's own lies beneath it (its home, its PATH).
    const env = { PATH: platform().programs.searchPath, HOME: platform().places.agentHome, ...request.env };
    return new FakeServer(this, this.#turns, this.#run, this.#flaw === "skips_hooks" ? { before: [], after: [], commands: hooks.commands } : hooks, agents?.build?.steps ?? Number.MAX_SAFE_INTEGER, env, clients, () => {
      for (const client of clients.values()) client.close();
      juno?.close();
      started?.kill("SIGTERM");
    }, started?.gone ?? null, this.#conversationOf(options.box?.made.home));
  }
}

/** JUNO's one address, as a box gives it: a port of this machine whose every connection `open` carries to JUNO. */
async function junoAddress(open: () => Duplex): Promise<{ readonly address: string; readonly close: () => void }> {
  const server = createServer((socket) => {
    const juno = open();
    for (const [one, other] of [[socket, juno], [juno, socket]] as const) {
      one.on("error", () => other.destroy());
      one.on("close", () => other.destroy());
    }
    socket.pipe(juno).pipe(socket);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return { address: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, close: () => void server.close() };
}

/** `commands`: the shell domain's `create.before` hooks. */
type Hooks = { readonly before: Hook[]; readonly after: Hook[]; readonly commands: Hook[] };

class FakeServer implements OpenCodeServer {
  readonly untouched = (): boolean => true;
  readonly #host: FakeOpenCode;
  readonly #turns: FakeTurn[];
  readonly #run: FakeRun;
  readonly #hooks: Hooks;
  readonly #steps: number;
  readonly #env: Readonly<Record<string, string>>;
  /** Its conversation, which lies in the box's own folder: OpenCode started anew there goes on with it. */
  readonly #messages: OpenMessage[];
  #sessions = 0;
  #model = "";
  #instructions = "";
  #running: Promise<void> = Promise.resolve();
  #interrupted = false;
  #ids = 0;

  readonly #stop: () => void;
  readonly gone: Promise<void>;
  readonly #clients: ReadonlyMap<string, ScriptedToolClient>;

  constructor(host: FakeOpenCode, turns: FakeTurn[], run: FakeRun, hooks: Hooks, steps: number, env: Readonly<Record<string, string>>, clients: ReadonlyMap<string, ScriptedToolClient>, stop: () => void, gone: Promise<void> | null, messages: OpenMessage[]) {
    this.#messages = messages;
    this.#ids = messages.length;
    this.#clients = clients;
    this.#host = host;
    // Started through the launcher: its word for it. Else nothing is alive once the server is closed.
    let closed: () => void = () => undefined;
    this.gone = gone ?? new Promise((resolve) => (closed = resolve));
    this.#stop = () => {
      stop();
      closed();
    };
    this.#env = env;
    this.#turns = turns;
    this.#run = run;
    this.#hooks = hooks;
    this.#steps = steps;
  }

  createSession(_directory: string, model: { readonly providerID: string; readonly id: string }): Promise<string> {
    this.#sessions += 1;
    this.#model = `${model.providerID}/${model.id}`;
    return Promise.resolve(`ses_fake_${String(this.#sessions)}`);
  }

  /** As OpenCode 2.5.1's `POST /api/session/:id/model`: the next model call uses it. */
  setModel(_session: string, model: { readonly providerID: string; readonly id: string }): Promise<void> {
    this.#model = `${model.providerID}/${model.id}`;
    return Promise.resolve();
  }

  setInstructions(_session: string, text: string): Promise<void> {
    this.#instructions = text;
    return Promise.resolve();
  }

  prompt(session: string): Promise<void> {
    this.#host.asked.push(session);
    this.#host.prompted.push(this.#model);
    this.#host.instructed.push(this.#instructions);
    this.#interrupted = false;
    this.#running = this.#agent(session);
    return Promise.resolve();
  }

  wait(): Promise<void> {
    return this.#running;
  }

  messages(): Promise<readonly OpenMessage[]> {
    // Newest first, as OpenCode's server answers.
    return Promise.resolve([...this.#messages].reverse());
  }

  interrupt(): Promise<void> {
    this.#interrupted = true;
    return Promise.resolve();
  }

  runningShells(): Promise<readonly string[]> {
    return Promise.resolve([...this.#host.running]);
  }

  stopShell(_directory: string, id: string): Promise<void> {
    if (this.#host.stopFails) return Promise.reject(new Error("OpenCode answered 500 to DELETE /api/shell"));
    if (this.#host.running.delete(id)) {
      this.#host.stopped.push(id);
      this.#host.order.push(`stopped:${id}`);
    }
    return Promise.resolve();
  }

  close(): Promise<void> {
    // Stopping the server stops every command it started (observed on OpenCode 2.5.1).
    for (const id of this.#host.running) this.#host.stopped.push(id);
    this.#host.running.clear();
    this.#stop();
    return Promise.resolve();
  }

  async #agent(session: string): Promise<void> {
    for (let taken = 0; ; taken += 1) {
      if (this.#interrupted) return this.#idle("interrupted");
      const turn = this.#turns.shift();
      if (turn === undefined) return this.#idle("succeeded");
      if (turn.held !== undefined) await turn.held();
      if (turn.error !== undefined) {
        // As the real one (2.5.1, observed 2026-12-23): a turn with no content and no counts, and both messages say why.
        this.#ids += 1;
        this.#messages.push({ id: `msg_fake_${String(this.#ids)}`, type: "assistant", content: [], error: turn.error });
        return this.#idle("failed", turn.error);
      }
      const calls = taken + 1 >= this.#steps ? [] : turn.calls;
      this.#ids += 1;
      const content = [...(turn.text === undefined && calls.length > 0 ? [] : [{ type: "text" as const, text: turn.text ?? "done" }]), ...calls.map((call) => ({ type: "tool" as const, id: call.id, name: call.tool, ...(call.refused === undefined ? {} : { state: { status: "error", input: call.input, error: { message: call.refused } } }) }))];
      this.#messages.push({ id: `msg_fake_${String(this.#ids)}`, type: "assistant", content, tokens: { input: turn.tokens.input, output: turn.tokens.output, reasoning: 0, cache: turn.tokens.cache }, cost: 0 });
      if (calls.length === 0) return this.#idle("succeeded");
      // OpenCode runs a turn's calls side by side: each call's hooks start in order, and none waits for another.
      await Promise.all(calls.map((call) => (call.refused === undefined ? this.#call(session, call) : undefined)));
    }
  }

  async #call(session: string, call: FakeCall): Promise<void> {
    const event: Record<string, unknown> = { tool: call.tool, codemode: false, sessionID: session, agent: "build", messageID: `msg_fake_${String(this.#ids)}`, id: call.id, input: call.input };
    for (const hook of this.#hooks.before) {
      try {
        await hook(event);
      } catch {
        return;
      }
    }
    const input = event["input"] as Readonly<Record<string, unknown>>;
    let result: Record<string, unknown> = { content: [{ type: "text", text: "ran" }] };
    let failed = false;
    const server = [...this.#clients].find(([name]) => call.tool.startsWith(`${name}_`));
    if (server !== undefined) {
      const answer = await server[1].call(call.tool.slice(server[0].length + 1), input);
      this.#host.served.push(answer);
      failed = answer["isError"] === true;
      result = { content: answer["content"] };
    } else if (call.tool === "shell") {
      const created = { command: input["command"], cwd: "", timeout: 0, env: { ...this.#env, OPENCODE_SESSION_ID: session, OPENCODE_TERMINAL: "1" } as Record<string, string | undefined> };
      for (const hook of this.#hooks.commands) await hook(created);
      this.#run(call, input, { env: created.env });
      if (call.backgrounds !== undefined) {
        const shellID = `sh_fake_${call.id}`;
        this.#host.running.add(shellID);
        const text = `Command moved to the background (shell ID: ${shellID}).`;
        if (call.backgrounds === true) result = { output: { shellID, exitCode: null, output: text }, content: [{ type: "text", text }] };
      }
    } else this.#run(call, input, {});
    for (const hook of this.#hooks.after) await hook({ tool: call.tool, codemode: false, sessionID: session, agent: "build", messageID: event["messageID"], id: call.id, input, ...(failed ? { status: "error", error: result } : { status: "completed", result }) });
    this.#host.order.push(`result:${call.id}`);
  }

  #idle(outcome: string, error?: FakeTurn["error"]): void {
    this.#ids += 1;
    this.#messages.push({ id: `msg_fake_${String(this.#ids)}`, type: "idle", outcome, ...(error === undefined ? {} : { error }) });
  }
}
