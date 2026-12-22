import { defineParameter } from "../../config/src/index.js";
import { SENSITIVITY_LEVELS } from "../../contracts/src/index.js";

/**
 * The router's parameters (layer L3; spec/architecture.md §5.2, §6; Phase 1 Increment 1.6; D-539 to D-541), declared once
 * and read only through the effective parameters of the service that routes.
 */

/** An engine's name, or empty for none. */
const ENGINE_NAME = "^(|[a-z][a-z0-9-]{0,31})$";
/** A model's id as its engine names it (`claude`, `groq/llama-3.3-70b-versatile`, `ollama/qwen2.5:7b`), or empty. */
const MODEL_NAME = "^(|[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199})$";
/** A profile's name (`packages/config`'s profiles), or empty for none. */
const PROFILE_NAME = "^(|[a-z][a-z0-9_-]*)$";

/** Plan item 1: the engine a project's new session runs on when the operator names none. */
export const ROUTER_DEFAULT_ENGINE = defineParameter({
  id: "router.default.engine",
  type: "string",
  pattern: ENGINE_NAME,
  max_length: 32,
  default: "claude-sdk",
  scope: ["operator", "project"],
  governance: "free",
  hot: false,
  owner: "router",
  doc: "The engine a new session runs on when the operator names none; set it per project to give the project its own default.",
});

/** Plan item 1: the model a project's new session runs on when the operator names none. */
export const ROUTER_DEFAULT_MODEL = defineParameter({
  id: "router.default.model",
  type: "string",
  pattern: MODEL_NAME,
  max_length: 200,
  default: "claude",
  scope: ["operator", "project"],
  governance: "free",
  hot: false,
  owner: "router",
  doc: "The model a new session runs on when the operator names none, as its engine names it; set it per project to give the project its own default.",
});

/** Plan item 1: the profile a project's new session takes when the operator names none (empty: none). */
export const ROUTER_DEFAULT_PROFILE = defineParameter({
  id: "router.default.profile",
  type: "string",
  pattern: PROFILE_NAME,
  max_length: 64,
  default: "",
  scope: ["operator", "project"],
  governance: "free",
  hot: false,
  owner: "router",
  doc: "The profile a new session takes when the operator names none (empty for none); set it per project to give the project its own default.",
});

/**
 * Plan item 3 (architecture §4.2, §6: "fallback is a governed policy event, never silent"): `never` refuses a model the
 * router cannot take; `listed` tries, in order, the fallbacks the model catalogue lists for the asked model, each routed
 * by the same rules, and journals that it fell back.
 */
export const ROUTER_FALLBACK_POLICY = defineParameter({
  id: "router.fallback.policy",
  type: "enum",
  values: ["never", "listed"],
  default: "never",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "router",
  doc: "Whether the router may fall back to another model when the one asked for cannot be used: never, or only to the fallbacks the model catalogue lists for it.",
});

/**
 * Plan item 3 (spec §10): the data-class ceiling of a model the catalogue does not list. Fail closed (P7): `public`, so
 * a model the operator has not judged sees nothing more sensitive until he lists it with its ceiling.
 */
export const ROUTER_UNLISTED_CEILING = defineParameter({
  id: "router.model.unlisted_ceiling",
  type: "enum",
  values: [...SENSITIVITY_LEVELS],
  default: "public",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "router",
  doc: "The most sensitive data a model the model catalogue does not list may receive.",
});

/** The context size of a model the catalogue gives none for (Phase 2 Increment 2.6 item 2): small, so JUNO never promises room that may not be there. */
export const ROUTER_UNLISTED_CONTEXT = defineParameter({
  id: "router.model.unlisted_context",
  type: "integer",
  range: { min: 1_024, max: 100_000_000 },
  default: 32_768,
  unit: "tokens",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "router",
  doc: "How many tokens JUNO takes a model to have room for when the model catalogue does not say. A large document is given only to a model with room for all of it.",
});

/**
 * Director ruling R3 (D-508): engine `claude-sdk` is for sessions the operator is attending. Declared by the router,
 * which enforces it, so it holds with the engine's package removed (R1).
 */
export const CLAUDE_SDK_UNATTENDED_ALLOWED = defineParameter({
  id: "engine.claude_sdk.unattended_allowed",
  type: "boolean",
  default: false,
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "router",
  doc: "Whether a session the operator is not attending (later, a Bot) may run on the claude-sdk engine, which draws on the operator's plan.",
});

/** Every parameter the router package declares (D-485). */
export const ROUTER_PARAMETERS = Object.freeze([ROUTER_DEFAULT_ENGINE, ROUTER_DEFAULT_MODEL, ROUTER_DEFAULT_PROFILE, ROUTER_FALLBACK_POLICY, ROUTER_UNLISTED_CEILING, ROUTER_UNLISTED_CONTEXT, CLAUDE_SDK_UNATTENDED_ALLOWED]);
