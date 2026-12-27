import { isHostPath } from "../../contracts/src/index.js";
import { pathToFileURL } from "node:url";
import type { AgentProcess } from "../../engine/src/index.js";

/**
 * The Claude Agent SDK, as engine `claude-sdk` uses it (Phase 0 Increment 0.4; D-495): only the part of its TypeScript
 * surface the engine touches, written from the package's own type declarations (`sdk.d.ts` of
 * `@anthropic-ai/claude-agent-sdk` 0.3.346, read 2026-12-13), never from memory. The SDK is not a dependency of JUNO
 * (its licence is Anthropic's own terms, not one CLAUDE.md rule 13 allows without the director's ruling): the operator
 * installs it on his machine, and `loadClaudeSdk` imports it from the file he names. CI drives the engine with the
 * scripted fake transport (D-002), which implements this same port.
 */

/** `HookPermissionDecision`: the engine answers only `allow` (with the input JUNO judged) or `deny`. */
export type PreToolUseOutput = {
  readonly hookSpecificOutput?: {
    readonly hookEventName: "PreToolUse";
    readonly permissionDecision: "allow" | "deny";
    readonly permissionDecisionReason?: string;
    readonly updatedInput?: Readonly<Record<string, unknown>>;
  };
};

/** `HookCallback`: the SDK calls it with the hook input, the tool use's id and an abort signal. */
export type SdkHookCallback = (input: Readonly<Record<string, unknown>>, toolUseId: string | undefined, options: { readonly signal: AbortSignal }) => Promise<PreToolUseOutput | Record<string, never>>;

/** `HookCallbackMatcher`. `onFailure: "block"`: a hook that throws, or answers what the SDK cannot read, blocks the call. */
export type SdkHookMatcher = { readonly matcher?: string; readonly hooks: readonly SdkHookCallback[]; readonly onFailure?: "continue" | "block" };

/** `PermissionResult`. */
export type SdkPermission = { readonly behavior: "allow"; readonly updatedInput?: Readonly<Record<string, unknown>> } | { readonly behavior: "deny"; readonly message: string; readonly interrupt?: boolean };

/** `CanUseTool`: asked before a call that needs permission; `toolUseID` names the call. */
export type SdkCanUseTool = (toolName: string, input: Readonly<Record<string, unknown>>, options: { readonly signal: AbortSignal; readonly toolUseID: string }) => Promise<SdkPermission>;

export type SdkEffort = "low" | "medium" | "high" | "xhigh" | "max";

/** `Options`: the fields the engine sets. */
export type SdkOptions = {
  readonly abortController: AbortController;
  readonly cwd: string;
  readonly model: string;
  readonly effort: SdkEffort;
  readonly maxTurns: number;
  /** `thinking` (`ThinkingConfig`): adaptive or disabled; absent, the SDK's own (D-543). */
  readonly thinking?: { readonly type: "adaptive" } | { readonly type: "disabled" };
  /** A new conversation's id (a UUID); or `resume`, an earlier one's. */
  readonly sessionId?: string;
  readonly resume?: string;
  /** The base set of built-in tools: exactly the ones JUNO's kernel judges. */
  readonly tools: readonly string[];
  readonly disallowedTools: readonly string[];
  /** `[]`: no settings file is read, so no hook, permission or MCP server of the user's or the project's applies. */
  readonly settingSources: readonly [];
  readonly strictMcpConfig: true;
  /** `McpStdioServerConfig` (0.3.346): JUNO's own tool server, when the session has one; never another. */
  readonly mcpServers: Readonly<Record<string, { readonly type: "stdio"; readonly alwaysLoad: true; readonly command: string; readonly args: string[] }>>;
  /** The stream's own events too: the only place a turn's final token count is (D-662). */
  readonly includePartialMessages: true;
  readonly permissionMode: "default";
  readonly canUseTool: SdkCanUseTool;
  readonly hooks: { readonly PreToolUse: readonly SdkHookMatcher[]; readonly PostToolUse: readonly SdkHookMatcher[]; readonly PostToolUseFailure: readonly SdkHookMatcher[] };
  readonly systemPrompt: { readonly type: "preset"; readonly preset: "claude_code"; readonly append?: string; readonly snapshot: false };
  /** Settings above every file but the managed one: Claude Code's own memory is off (D-661). */
  readonly settings: { readonly autoMemoryEnabled: false };
  /** Replaces the Claude Code process's environment entirely. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The Claude Code executable the SDK starts (`pathToClaudeCodeExecutable`). */
  readonly pathToClaudeCodeExecutable: string;
  /** Starts the Claude Code process instead of the SDK's own local spawn (`spawnClaudeCodeProcess`, D-511). */
  readonly spawnClaudeCodeProcess: (options: SdkSpawnOptions) => SdkSpawnedProcess;
};

/** `SpawnOptions`: what the SDK asks to start. */
export type SdkSpawnOptions = { readonly command: string; readonly args: string[]; readonly cwd?: string; readonly env: Readonly<Record<string, string | undefined>>; readonly signal: AbortSignal };

/** `SpawnedProcess`: the process the SDK talks to over its standard input and output. */
export type SdkSpawnedProcess = AgentProcess;

/** The messages the engine reads (`SDKMessage`); every other kind is ignored. */
export type SdkContentBlock = { readonly type: "text"; readonly text: string } | { readonly type: "tool_use"; readonly id: string; readonly name: string; readonly input: unknown } | { readonly type: string };
export type SdkUsage = { readonly input_tokens: number; readonly output_tokens: number; readonly cache_read_input_tokens?: number | null; readonly cache_creation_input_tokens?: number | null };
export type SdkMessage =
  | { readonly type: "assistant"; readonly session_id: string; readonly parent_tool_use_id: string | null; /** `SDKAssistantMessageError`: the message is not the model's, but says why its turn failed. */ readonly error?: string; readonly message: { readonly id: string; readonly content: readonly SdkContentBlock[]; readonly usage: SdkUsage } }
  /** `SDKPartialAssistantMessage`: one event of the model's stream; `message_delta` holds the turn's final counts. */
  | { readonly type: "stream_event"; readonly session_id: string; readonly parent_tool_use_id: string | null; readonly event: { readonly type: string; readonly usage?: { readonly [field in keyof SdkUsage]?: number | null } } }
  /** `SDKUserMessage`: the results of the model's calls, as the model gets them. */
  | { readonly type: "user"; readonly session_id: string; readonly parent_tool_use_id: string | null; readonly message: { readonly content: string | readonly { readonly type: string; readonly tool_use_id?: string; readonly is_error?: boolean; readonly content?: unknown }[] } }
  | { readonly type: "result"; readonly subtype: string; readonly session_id: string; readonly is_error: boolean; readonly total_cost_usd?: number; readonly result?: string; readonly api_error_status?: number | null; readonly errors?: readonly string[] }
  | { readonly type: string };

/** `Query`: the conversation's messages, and its `interrupt()`. */
export type SdkQuery = AsyncIterable<SdkMessage> & { interrupt(): Promise<unknown> };

/** A block of what is sent to the model: words, a picture, or a PDF (the Messages API's own blocks, which `SDKUserMessage` carries). */
export type SdkInputBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly source: { readonly type: "base64"; readonly media_type: string; readonly data: string } }
  | { readonly type: "document"; readonly title: string; readonly source: { readonly type: "base64"; readonly media_type: string; readonly data: string } };

/** `SDKUserMessage`, as it is sent in. */
export type SdkUserMessage = { readonly type: "user"; readonly parent_tool_use_id: null; readonly message: { readonly role: "user"; readonly content: readonly SdkInputBlock[] } };

/** `query()`: the prompt is words, or a stream of messages where more than words is sent. */
export type ClaudeSdk = { readonly query: (params: { readonly prompt: string | AsyncIterable<SdkUserMessage>; readonly options: SdkOptions }) => SdkQuery };

export class ClaudeSdkLoadError extends Error {
  override readonly name = "ClaudeSdkLoadError";
}

/**
 * Imports the Claude Agent SDK from the file the operator installed it at (its `sdk.mjs`), and checks it exports
 * `query`. The operator's own act, on his own machine (docs/evidence/phase-0-claude-sdk.md); JUNO ships no copy.
 */
export async function loadClaudeSdk(moduleFile: string): Promise<ClaudeSdk> {
  if (!isHostPath(moduleFile)) throw new ClaudeSdkLoadError(`the Claude Agent SDK must be named by an absolute path, not ${JSON.stringify(moduleFile)}`);
  let loaded: unknown;
  try {
    loaded = await import(pathToFileURL(moduleFile).href);
  } catch (error: unknown) {
    throw new ClaudeSdkLoadError(`the Claude Agent SDK could not be loaded from ${moduleFile}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const query = typeof loaded === "object" && loaded !== null && "query" in loaded ? loaded.query : undefined;
  if (typeof query !== "function") throw new ClaudeSdkLoadError(`${moduleFile} does not export the SDK's query()`);
  return { query: query as ClaudeSdk["query"] };
}
