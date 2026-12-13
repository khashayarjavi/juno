import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { OpenCodeHost, OpenCodeLaunch, OpenCodeServer, OpenMessage } from "../src/index.js";

/**
 * The scripted fake OpenCode (D-002; Phase 0 Increment 0.5; D-502): it plays OpenCode's server and the model, so CI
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
 *   - an interrupt ends the agent at the next turn.
 * Where OpenCode's behaviour was not observed it takes the reading less forgiving to the engine: a held turn is answered
 * once the world releases it and its calls are played out even after an interrupt (as a late answer would be), and a
 * server whose plugin never reports ready still serves.
 */

export type FakeCall = { readonly id: string; readonly tool: string; readonly input: Readonly<Record<string, unknown>> };
export type FakeTurn = { readonly calls: readonly FakeCall[]; readonly tokens: { readonly input: number; readonly output: number; readonly cache: { readonly read: number; readonly write: number } }; readonly text?: string; readonly held?: () => Promise<void> };

export type FakeFlaw = "none" | "skips_hooks" | "no_plugin";

type Hook = (event: Record<string, unknown>) => Promise<void> | void;

export class FakeOpenCode implements OpenCodeHost {
  /** What the engine launched each server with: its configuration, environment and folders. */
  readonly launched: OpenCodeLaunch[] = [];
  readonly #turns: FakeTurn[];
  readonly #run: (call: FakeCall, input: Readonly<Record<string, unknown>>) => void;
  readonly #flaw: FakeFlaw;

  /**
   * `turns`: the model's answers, across inputs (a resume goes on with the next); `run`: the tool's own effect; `flaw`: a
   * test's broken OpenCode, which loads the plugin but never calls its hooks (`skips_hooks`), or never loads it (`no_plugin`).
   */
  constructor(turns: readonly FakeTurn[], run: (call: FakeCall, input: Readonly<Record<string, unknown>>) => void, flaw: FakeFlaw = "none") {
    this.#turns = [...turns];
    this.#run = run;
    this.#flaw = flaw;
  }

  async launch(options: OpenCodeLaunch): Promise<OpenCodeServer> {
    this.launched.push(options);
    const hooks: { before: Hook[]; after: Hook[] } = { before: [], after: [] };
    const plugins = Array.isArray(options.config["plugins"]) ? (options.config["plugins"] as { package: string; options: unknown }[]) : [];
    if (this.#flaw !== "no_plugin") {
      for (const entry of plugins) {
        const loaded = (await import(pathToFileURL(join(entry.package, "index.js")).href)) as { default: { setup: (context: unknown) => Promise<void> } };
        await loaded.default.setup({
          options: entry.options,
          tool: { hook: (name: string, callback: Hook) => { (name === "execute.before" ? hooks.before : hooks.after).push(callback); return Promise.resolve({ dispose: () => Promise.resolve() }); } },
        });
      }
    }
    const agents = options.config["agents"] as { build?: { steps?: number } } | undefined;
    return new FakeServer(this.#turns, this.#run, this.#flaw === "skips_hooks" ? { before: [], after: [] } : hooks, agents?.build?.steps ?? Number.MAX_SAFE_INTEGER);
  }
}

class FakeServer implements OpenCodeServer {
  readonly #turns: FakeTurn[];
  readonly #run: (call: FakeCall, input: Readonly<Record<string, unknown>>) => void;
  readonly #hooks: { readonly before: Hook[]; readonly after: Hook[] };
  readonly #steps: number;
  readonly #messages: OpenMessage[] = [];
  #sessions = 0;
  #running: Promise<void> = Promise.resolve();
  #interrupted = false;
  #ids = 0;

  constructor(turns: FakeTurn[], run: (call: FakeCall, input: Readonly<Record<string, unknown>>) => void, hooks: { before: Hook[]; after: Hook[] }, steps: number) {
    this.#turns = turns;
    this.#run = run;
    this.#hooks = hooks;
    this.#steps = steps;
  }

  createSession(): Promise<string> {
    this.#sessions += 1;
    return Promise.resolve(`ses_fake_${String(this.#sessions)}`);
  }

  prompt(session: string): Promise<void> {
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

  close(): Promise<void> {
    return Promise.resolve();
  }

  async #agent(session: string): Promise<void> {
    for (let taken = 0; ; taken += 1) {
      if (this.#interrupted) return this.#idle("interrupted");
      const turn = this.#turns.shift();
      if (turn === undefined) return this.#idle("succeeded");
      if (turn.held !== undefined) await turn.held();
      const calls = taken + 1 >= this.#steps ? [] : turn.calls;
      this.#ids += 1;
      const content = [...(turn.text === undefined ? [] : [{ type: "text" as const, text: turn.text }]), ...calls.map((call) => ({ type: "tool" as const, id: call.id, name: call.tool }))];
      this.#messages.push({ id: `msg_fake_${String(this.#ids)}`, type: "assistant", content, tokens: { input: turn.tokens.input, output: turn.tokens.output, reasoning: 0, cache: turn.tokens.cache }, cost: 0 });
      if (calls.length === 0) return this.#idle("succeeded");
      // OpenCode runs a turn's calls side by side: each call's hooks start in order, and none waits for another.
      await Promise.all(calls.map((call) => this.#call(session, call)));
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
    this.#run(call, input);
    for (const hook of this.#hooks.after) await hook({ tool: call.tool, codemode: false, sessionID: session, agent: "build", messageID: event["messageID"], id: call.id, input, status: "completed", result: { content: [{ type: "text", text: "ran" }] } });
  }

  #idle(outcome: string): void {
    this.#ids += 1;
    this.#messages.push({ id: `msg_fake_${String(this.#ids)}`, type: "idle", outcome });
  }
}
