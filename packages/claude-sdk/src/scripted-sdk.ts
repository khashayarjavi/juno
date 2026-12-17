import type { ClaudeSdk, SdkHookMatcher, SdkMessage, SdkOptions, SdkQuery, SdkSpawnedProcess, SdkUsage } from "./sdk.js";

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
 *   - a tool outside `tools`, or in `disallowedTools`, never runs;
 *   - `maxTurns` ends the conversation with `error_max_turns`; an abort ends it by throwing, at the next turn.
 *   - Claude Code is started through `spawnClaudeCodeProcess`, with `pathToClaudeCodeExecutable` and the `env` the
 *     engine gave plus the SDK's own variables, before anything else; a process that is refused or exits before it
 *     started ends the conversation by throwing; standard input is closed when the conversation ends (D-511).
 * A held turn is answered only once the world releases it, and is played out whatever happened meanwhile, as a model's
 * late answer would be: the engine, not the fake, must refuse its calls.
 */

export type FakeCall = { readonly id: string; readonly name: string; readonly input: Readonly<Record<string, unknown>> };
export type FakeTurn = { readonly calls: readonly FakeCall[]; readonly usage: SdkUsage; readonly text?: string; readonly held?: () => Promise<void> };

export class FakeClaudeSdk implements ClaudeSdk {
  /** The options of every conversation the engine started, in order: what the engine asked the SDK for. */
  readonly received: SdkOptions[] = [];
  /** The Claude Code process of each conversation, as the engine's spawner answered it. */
  readonly spawned: SdkSpawnedProcess[] = [];
  readonly #turns: FakeTurn[];
  readonly #run: (call: FakeCall, input: Readonly<Record<string, unknown>>) => void;
  #messages = 0;

  /** `turns`: the model's answers, across conversations (a resume goes on with the next); `run`: the tool's own effect. */
  constructor(turns: readonly FakeTurn[], run: (call: FakeCall, input: Readonly<Record<string, unknown>>) => void) {
    this.#turns = [...turns];
    this.#run = run;
  }

  readonly query = ({ options }: { readonly prompt: string; readonly options: SdkOptions }): SdkQuery => {
    this.received.push(options);
    const conversation = this.#conversation(options);
    return Object.assign(conversation, { interrupt: () => Promise.resolve(options.abortController.abort()) });
  };

  async *#conversation(options: SdkOptions): AsyncGenerator<SdkMessage, void> {
    const sessionId = options.sessionId ?? options.resume ?? "";
    const signal = options.abortController.signal;
    const claudeCode = options.spawnClaudeCodeProcess({ command: options.pathToClaudeCodeExecutable, args: ["--output-format", "stream-json"], cwd: options.cwd, env: { ...options.env, CLAUDE_CODE_ENTRYPOINT: "sdk-ts" }, signal });
    this.spawned.push(claudeCode);
    try {
      await claudeCode.started;
    } catch (error: unknown) {
      throw new Error(`Claude Code process failed to start: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    try {
      yield* this.#turnsOf(options, sessionId, signal);
    } finally {
      claudeCode.stdin.end();
    }
  }

  async *#turnsOf(options: SdkOptions, sessionId: string, signal: AbortSignal): AsyncGenerator<SdkMessage, void> {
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
      const content = [...(turn.text === undefined ? [] : [{ type: "text", text: turn.text }]), ...turn.calls.map((call) => ({ type: "tool_use", id: call.id, name: call.name, input: call.input }))];
      yield { type: "assistant", session_id: sessionId, parent_tool_use_id: null, message: { id: `msg_${String(this.#messages)}`, content, usage: turn.usage } };
      if (turn.calls.length === 0) {
        yield { type: "result", subtype: "success", session_id: sessionId, is_error: false, total_cost_usd: 0 };
        return;
      }
      for (const call of turn.calls) await this.#call(options, sessionId, call);
    }
  }

  async #call(options: SdkOptions, sessionId: string, call: FakeCall): Promise<void> {
    const signal = options.abortController.signal;
    const base = { session_id: sessionId, transcript_path: "/dev/null", cwd: options.cwd, tool_name: call.name, tool_input: call.input, tool_use_id: call.id };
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
    if (!options.tools.includes(call.name) || options.disallowedTools.includes(call.name)) return;
    if (decision === null) {
      const permission = await options.canUseTool(call.name, input, { signal, toolUseID: call.id });
      if (permission.behavior === "deny") return;
    }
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
