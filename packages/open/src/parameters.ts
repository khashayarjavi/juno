import { type EffectiveParameters, defineParameter } from "../../config/src/index.js";

/**
 * Engine `open`'s parameters (spec/architecture.md §5.2; Phase 0 Increment 0.5; D-500), declared once and read only
 * through the effective parameters of the service that hosts the engine. Each is proven applied by the conformance
 * suite. The model is not a parameter: a session names it (`provider/model`, from the operator's provider configuration).
 */

/**
 * The most model turns one input may take: OpenCode's agent `steps`, whose last turn is asked without tools (observed
 * on OpenCode 2.5.1: at 1, the only turn has no tools).
 */
export const OPEN_MAX_TURNS = defineParameter({
  id: "engine.open.max_turns",
  type: "integer",
  range: { min: 1, max: 1000 },
  default: 50,
  unit: "turns",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "The most model turns the open engine takes for one input before OpenCode must answer without tools.",
});

/** How long the engine waits for OpenCode's server to start and JUNO's governor plugin in it to report ready. */
export const OPEN_START_DEADLINE = defineParameter({
  id: "engine.open.start_deadline",
  type: "integer",
  range: { min: 1_000, max: 600_000 },
  default: 60_000,
  unit: "milliseconds",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "open",
  doc: "How long the open engine waits for OpenCode's server and JUNO's governor plugin inside it to be ready.",
});

/**
 * The model's sampling temperature (Phase 1 Increment 1.6 item 4; D-543), sent to the provider in each request's body
 * (OpenCode 2.5.1's provider `body`, observed reaching the provider unchanged). −1 sends none: the provider's own.
 */
export const OPEN_TEMPERATURE = defineParameter({
  id: "engine.open.temperature",
  type: "number",
  range: { min: -1, max: 2 },
  default: -1,
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "free",
  hot: false,
  owner: "open",
  doc: "The sampling temperature the open engine asks the model for, from 0 to 2; -1 leaves it to the provider.",
});

/** Nucleus sampling (D-543), sent as `top_p`. −1 sends none. */
export const OPEN_TOP_P = defineParameter({
  id: "engine.open.top_p",
  type: "number",
  range: { min: -1, max: 1 },
  default: -1,
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "free",
  hot: false,
  owner: "open",
  doc: "The nucleus sampling share (top_p) the open engine asks the model for, from 0 to 1; -1 leaves it to the provider.",
});

/**
 * The most tokens one model answer may have (D-543): each model's `limit.output` in OpenCode's configuration, which
 * OpenCode sends as `max_completion_tokens` (observed on 2.5.1). 0 leaves OpenCode's own limit.
 */
export const OPEN_MAX_OUTPUT_TOKENS = defineParameter({
  id: "engine.open.max_output_tokens",
  type: "integer",
  range: { min: 0, max: 1_000_000 },
  default: 0,
  unit: "tokens",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "The most tokens one answer of the model may have in the open engine; 0 leaves OpenCode's own limit.",
});

/** How much the model reasons before it answers (D-543), sent as `reasoning_effort`. `provider` sends none. */
export const OPEN_REASONING_EFFORT = defineParameter({
  id: "engine.open.reasoning_effort",
  type: "enum",
  values: ["provider", "none", "minimal", "low", "medium", "high"],
  default: "provider",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "free",
  hot: false,
  owner: "open",
  doc: "How much reasoning effort the open engine asks a reasoning model for; provider leaves it to the provider.",
});

/**
 * The ceiling JUNO gives a model picked in `/keys` (the director's ruling of 2026-12-22; D-551, D-594). A free tier may
 * keep or learn from what it is sent, so it is never above `internal`.
 */
export const OPEN_PROVIDER_CEILING = defineParameter({
  id: "engine.open.provider_ceiling",
  type: "enum",
  values: ["public", "internal"],
  default: "internal",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "open",
  doc: "The most sensitive data a model you pick in /keys may be sent: public or internal. A free provider may keep what it is sent, so JUNO goes no higher.",
});

/** How long the check of a provider's key waits for the provider (D-594). */
export const OPEN_PROVIDER_CHECK_SECONDS = defineParameter({
  id: "engine.open.provider_check_seconds",
  type: "integer",
  range: { min: 1, max: 300 },
  default: 20,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "open",
  doc: "How long JUNO waits for a provider to answer when it checks a key or reads the provider's models.",
});

/** How long a checked key is held in memory while the operator picks its models (D-594). */
export const OPEN_PROVIDER_OFFER_MINUTES = defineParameter({
  id: "engine.open.provider_offer_minutes",
  type: "integer",
  range: { min: 1, max: 1_440 },
  default: 30,
  unit: "minutes",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "open",
  doc: "How long JUNO holds a key it has checked, in memory only, while you pick the provider's models.",
});

/** The engine's own parameters: what a session on it runs with (its conformance suite proves that each applies). */
export const OPEN_PARAMETERS = Object.freeze([OPEN_MAX_TURNS, OPEN_START_DEADLINE, OPEN_TEMPERATURE, OPEN_TOP_P, OPEN_MAX_OUTPUT_TOKENS, OPEN_REASONING_EFFORT]);

/** The parameters of /keys (D-594), which concern the operator's providers, not a session. */
export const OPEN_PROVIDER_PARAMETERS = Object.freeze([OPEN_PROVIDER_CEILING, OPEN_PROVIDER_CHECK_SECONDS, OPEN_PROVIDER_OFFER_MINUTES]);

/**
 * THE application of the sampling parameters to OpenCode's provider configuration (D-413; D-543): each provider's
 * `body` takes the set request fields (over the operator's own fields of the same name), and each of its models'
 * `limit.output` the most output tokens (over the operator's). Unset parameters change nothing.
 */
export function withSampling<P extends { readonly models: Readonly<Record<string, unknown>> }>(providers: Readonly<Record<string, P>>, parameters: EffectiveParameters): Record<string, P> {
  const temperature = parameters.read(OPEN_TEMPERATURE);
  const topP = parameters.read(OPEN_TOP_P);
  const effort = parameters.read(OPEN_REASONING_EFFORT);
  const output = parameters.read(OPEN_MAX_OUTPUT_TOKENS);
  const fields = { ...(temperature >= 0 ? { temperature } : {}), ...(topP >= 0 ? { top_p: topP } : {}), ...(effort === "provider" ? {} : { reasoning_effort: effort }) };
  const table = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
  const out: Record<string, P> = {};
  for (const [id, provider] of Object.entries(providers)) {
    const own = provider as P & { readonly body?: unknown };
    const models = output === 0 ? provider.models : Object.fromEntries(Object.entries(provider.models).map(([model, entry]) => [model, { ...table(entry), limit: { ...table(table(entry)["limit"]), output } }]));
    out[id] = { ...provider, models, ...(Object.keys(fields).length === 0 ? {} : { body: { ...table(own.body), ...fields } }) };
  }
  return out;
}
