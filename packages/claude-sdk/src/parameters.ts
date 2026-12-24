import { defineParameter } from "../../config/src/index.js";

/**
 * Engine `claude-sdk`'s parameters (spec/architecture.md §5.2; Phase 0 Increment 0.4 item 4; D-496), declared once and
 * read only through a session's effective parameters. Each is proven applied by the conformance suite.
 */

/** The Claude model a session runs on, by the alias Claude Code accepts (SDK `Options.model`). */
export const CLAUDE_SDK_MODEL = defineParameter({
  id: "engine.claude_sdk.model",
  type: "enum",
  values: ["sonnet", "opus", "haiku"],
  default: "sonnet",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "free",
  hot: false,
  owner: "claude-sdk",
  doc: "Which Claude model the claude-sdk engine asks for (it draws on the operator's plan's limits).",
});

/** How much effort Claude puts into each answer (SDK `Options.effort`). */
export const CLAUDE_SDK_EFFORT = defineParameter({
  id: "engine.claude_sdk.effort",
  type: "enum",
  values: ["low", "medium", "high", "xhigh", "max"],
  default: "high",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "free",
  hot: false,
  owner: "claude-sdk",
  doc: "How much reasoning effort Claude spends on each turn in the claude-sdk engine.",
});

/** The most model turns one input may take before the session ends (SDK `Options.maxTurns`). */
export const CLAUDE_SDK_MAX_TURNS = defineParameter({
  id: "engine.claude_sdk.max_turns",
  type: "integer",
  range: { min: 1, max: 1000 },
  default: 50,
  unit: "turns",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "claude-sdk",
  doc: "The most model turns the claude-sdk engine takes for one input before it stops.",
});

/**
 * Whether Claude Code may use an Anthropic API key from the agent account's own environment (North Star P6: the plan's
 * own login is the default; a paid key is the operator's choice, never a silent one). Off: the key variables are
 * removed. The service never passes a key of its own (R2, D-511).
 */
export const CLAUDE_SDK_API_KEY_ALLOWED = defineParameter({
  id: "engine.claude_sdk.api_key_allowed",
  type: "boolean",
  default: false,
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "claude-sdk",
  doc: "Whether the claude-sdk engine may use a paid Anthropic API key from the agent account's environment instead of the operator's plan login.",
});

/**
 * Whether Claude thinks before it answers (Phase 1 Increment 1.6 item 4; D-543): the SDK's `Options.thinking`
 * (`{ type: "adaptive" }` or `{ type: "disabled" }`, per `sdk.d.ts` of the SDK 0.3.346, read 2026-12-17). `default` sets
 * nothing: the SDK's own (adaptive where the model supports it).
 */
export const CLAUDE_SDK_THINKING = defineParameter({
  id: "engine.claude_sdk.thinking",
  type: "enum",
  values: ["default", "adaptive", "disabled"],
  default: "default",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "free",
  hot: false,
  owner: "claude-sdk",
  doc: "Whether Claude thinks before it answers in the claude-sdk engine: adaptive, disabled, or default to leave it to the SDK.",
});

/**
 * The hosts Claude Code reaches from a box, over TLS alone (Phase 3A Increment 3A.5): Anthropic's, for the model, the
 * plan's sign-in and its renewal (https://code.claude.com/docs/en/network-config, read 2026-12-23).
 */
export const CLAUDE_SDK_HOSTS = defineParameter({
  id: "engine.claude_sdk.hosts",
  type: "string",
  pattern: "^(\\*\\.)?[a-z0-9.-]+( (\\*\\.)?[a-z0-9.-]+)*$",
  max_length: 2048,
  default: "api.anthropic.com platform.claude.com claude.ai",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "claude-sdk",
  doc: "Which addresses Claude Code may reach from the system's sandbox: a name, or *. and a name for all below it. A space between two. Everything else is closed to it.",
});

/** Every parameter this package declares, for the registry of the service that hosts it. */
export const CLAUDE_SDK_PARAMETERS = Object.freeze([CLAUDE_SDK_MODEL, CLAUDE_SDK_EFFORT, CLAUDE_SDK_MAX_TURNS, CLAUDE_SDK_API_KEY_ALLOWED, CLAUDE_SDK_THINKING, CLAUDE_SDK_HOSTS]);
