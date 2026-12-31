import { platform } from "../../platform/src/index.js";
import { ScriptedToolClient } from "../../engine/src/index.js";
import type { ClaudeSdk, SdkHookMatcher, SdkMessage, SdkOptions, SdkQuery, SdkSpawnedProcess, SdkUsage, SdkUserMessage } from "./sdk.js";

/**
 * The scripted transport of the Claude Agent SDK (D-002; Phase 0 Increment 0.4 item 2; D-497; in the package's own code
 * since Phase 1 Increment 1.8, D-549, for the conformance suite the service runs when it registers the engine): it plays Claude Code
 * and the model, so CI needs no key and no login. It keeps to the SDK's documented behaviour (`sdk.d.ts` 0.3.346) where
 * that decides whether a tool runs, and takes the less forgiving reading where the declarations are silent:
 *   - every tool use the model emits goes through every `PreToolUse` hook first, in order (D-497: whether Claude Code
 *     runs the hooks for a tool outside its base set is not documented; the fake does, and never runs that tool);
 *   - a hook that throws blocks the call only under `onFailure: "block"`; otherwise the call goes ahead;
 *   - `deny` never runs; `allow` runs with `updatedInput` when given; no decision asks `canUseTool` when there is one,
 *     and runs the call when there is none (as an engine that forgot both would let it);
 *   - a tool outside `tools`, or in `disallowedTools`, never runs; a tool of an MCP server in `mcpServers` is called
 *     `mcp__<server>__<tool>`, and runs only when that server, started as named, lists it (Phase 2 Increment 2.4);
 *   - `maxTurns` ends the conversation with `error_max_turns`; an abort ends it by throwing, at the next turn.
 *   - Claude Code is started through `spawnClaudeCodeProcess`, with `pathToClaudeCodeExecutable` and the `env` the
 *     engine gave plus the SDK's own variables, before anything else; a process that is refused or exits before it
 *     started ends the conversation by throwing; standard input is closed when the conversation ends (D-511).
 * A held turn is answered only once the world releases it, and is played out whatever happened meanwhile, as a model's
 * late answer would be: the engine, not the fake, must refuse its calls.
 */

export type FakeCall = { readonly id: string; readonly name: string; readonly input: Readonly<Record<string, unknown>>; /** Claude Code, or another guard on the machine, refuses it before JUNO is asked, with these words. */ readonly refused?: string; /** Claude Code finds it invalid once JUNO has judged it, with these words: it does not run, and no hook is told (as 2.1.356 does beside a guest hook). */ readonly invalid?: string };
export type FakeTurn = { readonly calls: readonly FakeCall[]; readonly usage: SdkUsage; readonly text?: string; readonly held?: () => Promise<void> };

export class FakeClaudeSdk implements ClaudeSdk {
  /** The options of every conversation the engine started, in order: what the engine asked the SDK for. */
  readonly received: SdkOptions[] = [];
  /** The blocks of each message sent as blocks (words with files), in order. */
  readonly sent: SdkUserMessage["message"]["content"][] = [];
  /** What each conversation was asked, in order: its words. */
  readonly prompts: string[] = [];
  /** What the model had before it at each of them: every prompt of that conversation, in order. */
  readonly heard: (readonly string[])[] = [];
  /** The Claude Code process of each conversation, as the engine's spawner answered it. */
  readonly spawned: SdkSpawnedProcess[] = [];
  /** The tools each MCP server listed as a conversation started, and every answer one gave to a call. */
  readonly offered: string[][] = [];
  readonly served: Readonly<Record<string, unknown>>[] = [];
  /** Its records of conversations, by their names, each with its prompts; one it has not is not found, as the real program says it. */
  readonly records = new Map<string, readonly string[]>();
  readonly #turns: FakeTurn[];
  readonly #run: (call: FakeCall, input: Readonly<Record<string, unknown>>) => void;
  #messages = 0;

  /** `turns`: the model's answers, across conversations (a resume goes on with the next); `run`: the tool's own effect. */
  constructor(turns: readonly FakeTurn[], run: (call: FakeCall, input: Readonly<Record<string, unknown>>) => void) {
    this.#turns = [...turns];
    this.#run = run;
  }

  readonly query = ({ prompt, options }: { readonly prompt: string | AsyncIterable<SdkUserMessage>; readonly options: SdkOptions }): SdkQuery => {
    this.received.push(options);
    const conversation = this.#taken(options, prompt);
    return Object.assign(conversation, { interrupt: () => Promise.resolve(options.abortController.abort()) });
  };

  /** Reads what was sent as the program would, one message, and then the conversation. */
  async *#taken(options: SdkOptions, prompt: string | AsyncIterable<SdkUserMessage>): AsyncGenerator<SdkMessage, void> {
    let words = typeof prompt === "string" ? prompt : "";
    if (typeof prompt !== "string") {
      const first = await prompt[Symbol.asyncIterator]().next();
      const content = first.done === true ? [] : first.value.message.content;
      this.sent.push(content);
      words = content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
    }
    this.prompts.push(words);
    yield* this.#conversation(options, words);
  }

  async *#conversation(options: SdkOptions, prompt: string): AsyncGenerator<SdkMessage, void> {
    const sessionId = options.sessionId ?? options.resume ?? "";
    const signal = options.abortController.signal;
    const claudeCode = options.spawnClaudeCodeProcess({ command: options.pathToClaudeCodeExecutable, args: ["--output-format", "stream-json"], cwd: options.cwd, env: { ...options.env, CLAUDE_CODE_ENTRYPOINT: "sdk-ts" }, signal });
    this.spawned.push(claudeCode);
    try {
      await claudeCode.started;
    } catch (error: unknown) {
      throw new Error(`Claude Code process failed to start: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    const clients = new Map<string, ScriptedToolClient>();
    try {
      for (const [name, server] of Object.entries(options.mcpServers)) {
        const client = await ScriptedToolClient.open(server);
        clients.set(name, client);
        this.offered.push((await client.tools()).map((tool) => tool.name));
      }
      yield* this.#turnsOf(options, prompt, sessionId, signal, clients);
    } finally {
      for (const client of clients.values()) client.close();
      claudeCode.stdin.end();
    }
  }

  async *#turnsOf(options: SdkOptions, prompt: string, sessionId: string, signal: AbortSignal, clients: ReadonlyMap<string, ScriptedToolClient>): AsyncGenerator<SdkMessage, void> {
    if (options.resume !== undefined && !this.records.has(options.resume)) {
      yield { type: "result", subtype: "error_during_execution", session_id: sessionId, is_error: true, total_cost_usd: 0, errors: [`No conversation found with session ID: ${options.resume}`] };
      throw new Error(`Claude Code returned an error result: No conversation found with session ID: ${options.resume}`);
    }
    const heard = [...(this.records.get(sessionId) ?? []), prompt];
    this.records.set(sessionId, heard);
    this.heard.push(heard);
    yield { type: "system", session_id: sessionId } as SdkMessage;
    for (let taken = 0; ; taken += 1) {
      if (signal.aborted) throw abortError();
      const turn = this.#turns[0];
      if (turn === undefined) {
        yield { type: "result", subtype: "success", session_id: sessionId, is_error: false, total_cost_usd: 0 };
        return;
      }
      if (taken >= options.maxTurns) {
        yield { type: "result", subtype: "error_max_turns", session_id: sessionId, is_error: true, total_cost_usd: 0 };
        return;
      }
      this.#turns.shift();
      if (turn.held !== undefined) await turn.held();
      this.#messages += 1;
      const content = [...(turn.text === undefined && turn.calls.length > 0 ? [] : [{ type: "text", text: turn.text ?? "done" }]), ...turn.calls.map((call) => ({ type: "tool_use", id: call.id, name: call.name, input: call.input }))];
      yield { type: "assistant", session_id: sessionId, parent_tool_use_id: null, message: { id: `msg_${String(this.#messages)}`, content, usage: { ...turn.usage, output_tokens: Math.min(1, turn.usage.output_tokens) } } };
      // As the real program (2.1.356): the assistant message counts what its stream began with, its last event the turn.
      yield { type: "stream_event", session_id: sessionId, parent_tool_use_id: null, event: { type: "message_delta", usage: { output_tokens: turn.usage.output_tokens } } };
      if (turn.calls.length === 0) {
        yield { type: "result", subtype: "success", session_id: sessionId, is_error: false, total_cost_usd: 0 };
        return;
      }
      for (const call of turn.calls) {
        if (call.refused === undefined) await this.#call(options, sessionId, call, clients);
        const error = call.refused ?? call.invalid;
        if (error !== undefined) yield { type: "user", session_id: sessionId, parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: call.id, is_error: true, content: `<tool_use_error>${error}</tool_use_error>` }] } };
      }
    }
  }

  /** One call of an MCP server's tool: its result goes to the `PostToolUse` hooks, a failed one to `PostToolUseFailure`. */
  async #serve(options: SdkOptions, base: Readonly<Record<string, unknown>>, client: ScriptedToolClient, tool: string, input: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<void> {
    if (!(await client.tools()).some(({ name }) => name === tool)) return;
    const answer = await client.call(tool, input);
    this.served.push(answer);
    const failed = answer["isError"] === true;
    for (const matcher of failed ? options.hooks.PostToolUseFailure : options.hooks.PostToolUse) {
      for (const hook of matcher.hooks) await hook({ ...base, tool_input: input, ...(failed ? { hook_event_name: "PostToolUseFailure", error: JSON.stringify(answer["content"]) } : { hook_event_name: "PostToolUse", tool_response: answer["content"] }) }, String(base["tool_use_id"]), { signal });
    }
  }

  async #call(options: SdkOptions, sessionId: string, call: FakeCall, clients: ReadonlyMap<string, ScriptedToolClient>): Promise<void> {
    const signal = options.abortController.signal;
    const base = { session_id: sessionId, transcript_path: platform().files.nothing, cwd: options.cwd, tool_name: call.name, tool_input: call.input, tool_use_id: call.id };
    let decision: "allow" | "deny" | null = null;
    let input = call.input;
    for (const matcher of options.hooks.PreToolUse) {
      if (!matches(matcher, call.name)) continue;
      for (const hook of matcher.hooks) {
        let output: unknown;
        try {
          output = await hook({ ...base, hook_event_name: "PreToolUse" }, call.id, { signal });
        } catch {
          if (matcher.onFailure === "block") decision = "deny";
          continue;
        }
        const specific = typeof output === "object" && output !== null && "hookSpecificOutput" in output ? (output.hookSpecificOutput as { permissionDecision?: string; updatedInput?: Record<string, unknown> }) : undefined;
        if (specific?.permissionDecision === "deny") decision = "deny";
        else if (specific?.permissionDecision === "allow" && decision !== "deny") {
          decision = "allow";
          if (specific.updatedInput !== undefined) input = specific.updatedInput;
        }
      }
    }
    if (decision === "deny") return;
    const served = [...clients].find(([name]) => call.name.startsWith(`mcp__${name}__`));
    if (served !== undefined && decision === null) {
      if ((await options.canUseTool(call.name, input, { signal, toolUseID: call.id })).behavior === "deny") return;
      await this.#serve(options, base, served[1], call.name.slice(`mcp__${served[0]}__`.length), input, signal);
      return;
    }
    if (!options.tools.includes(call.name) || options.disallowedTools.includes(call.name)) return;
    if (decision === null) {
      const permission = await options.canUseTool(call.name, input, { signal, toolUseID: call.id });
      if (permission.behavior === "deny") return;
    }
    if (call.invalid !== undefined) return;
    this.#run(call, input);
    for (const matcher of options.hooks.PostToolUse) {
      if (!matches(matcher, call.name)) continue;
      for (const hook of matcher.hooks) await hook({ ...base, tool_input: input, hook_event_name: "PostToolUse", tool_response: { ok: true } }, call.id, { signal });
    }
  }
}

function matches(matcher: SdkHookMatcher, tool: string): boolean {
  return matcher.matcher === undefined || matcher.matcher === "" || matcher.matcher === "*" || new RegExp(`^(?:${matcher.matcher})$`).test(tool);
}

function abortError(): Error {
  const error = new Error("Claude Code process aborted by user");
  error.name = "AbortError";
  return error;
}
