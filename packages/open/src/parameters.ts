import { defineParameter } from "../../config/src/index.js";

/**
 * Engine `open`'s parameters (spec/architecture.md §5.2; Phase 0 Increment 0.5; D-500), declared once and read only
 * through the effective parameters of the service that hosts the engine. Each is proven applied by the conformance
 * suite. The model is not a parameter: a session names it (`provider/model`, from the operator's provider configuration).
 */

/** The most model turns one input may take; the last one is asked without tools. */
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
  doc: "The most model turns the open engine takes for one input before the model must answer without tools.",
});

/** The model's sampling temperature (Phase 1 Increment 1.6 item 4; D-543), sent to the provider in each request. −1 sends none: the provider's own. */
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

/** The most tokens one model answer may have (D-543), sent in each request. 0 leaves the provider's own limit. */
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
  doc: "The most tokens one answer of the model may have in the open engine; 0 leaves the provider's own limit.",
});

/** How much the model reasons before it answers (D-543), sent as `reasoning_effort`. `provider` sends none. */
export const OPEN_REASONING_EFFORT = defineParameter({
  id: "engine.open.reasoning_effort",
  type: "enum",
  values: ["provider", "none", "minimal", "low", "medium", "high", "xhigh", "max"],
  default: "provider",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "free",
  hot: false,
  owner: "open",
  doc: "How much reasoning effort the open engine asks a reasoning model for; provider leaves it to the provider.",
});

/** Models known by their name to see pictures (D-783), where their provider's list does not say. */
export const OPEN_PICTURE_MODELS = defineParameter({
  id: "engine.open.picture_models",
  type: "string",
  pattern: "^[A-Za-z0-9 ._:/@+*-]*$",
  max_length: 2000,
  default: "gpt-4o* gpt-4.1* gpt-5* o3* o4* grok-4* claude* gemini* *vision* *-vl *-vl-* *llava* *pixtral* *llama-4*",
  scope: ["operator", "project"],
  governance: "free",
  hot: false,
  owner: "open",
  doc: "Names of models that see pictures, separated by spaces, * standing for anything; used where a provider's own list does not say.",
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

/** How long the one small question that tries a model may take (D-779): a model on this computer loads before it answers. */
export const OPEN_PROVIDER_TRIAL_SECONDS = defineParameter({
  id: "engine.open.provider_trial_seconds",
  type: "integer",
  range: { min: 5, max: 600 },
  default: 90,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "open",
  doc: "How long JUNO waits for a model to answer the one small question that shows whether it works.",
});

// JUNO's own engine for every model but Claude on his plan (Phase 3A Increment 3A.9; D-757).

export const OPEN_OUTPUT_TOLD_TOKENS = defineParameter({
  id: "engine.open.output_told_tokens",
  type: "integer",
  range: { min: 256, max: 1_000_000 },
  default: 32_000,
  unit: "tokens",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "The most tokens one answer may have where max_output_tokens is 0 and the provider must be told a number (Anthropic's own form).",
});

export const OPEN_RETRIES = defineParameter({
  id: "engine.open.retries",
  type: "integer",
  range: { min: 0, max: 100 },
  default: 5,
  unit: "tries",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How often the open engine asks a provider again that is busy, at its limit or cut off, before the turn fails.",
});

export const OPEN_RETRY_SECONDS = defineParameter({
  id: "engine.open.retry_seconds",
  type: "number",
  range: { min: 0, max: 600 },
  default: 2,
  unit: "seconds",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How long the open engine waits before it asks again where the provider names no time; each further wait is twice as long.",
});

export const OPEN_WAIT_SECONDS = defineParameter({
  id: "engine.open.wait_seconds",
  type: "integer",
  range: { min: 0, max: 86_400 },
  default: 180,
  unit: "seconds",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "The longest wait a provider may ask for before the open engine ends the turn and says so instead.",
});

export const OPEN_CONNECT_SECONDS = defineParameter({
  id: "engine.open.connect_seconds",
  type: "integer",
  range: { min: 1, max: 600 },
  default: 15,
  unit: "seconds",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How long the open engine tries to reach a provider's address before it takes the line for dead and tries again.",
});

export const OPEN_FIRST_SECONDS = defineParameter({
  id: "engine.open.first_seconds",
  type: "integer",
  range: { min: 1, max: 86_400 },
  default: 60,
  unit: "seconds",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How long the open engine waits for the first sign of life of a provider on the internet; each further try waits twice as long, and none longer than engine.open.stall_seconds, which alone counts for a model on your own computer.",
});

export const OPEN_SILENT_RETRIES = defineParameter({
  id: "engine.open.silent_retries",
  type: "integer",
  range: { min: 0, max: 100 },
  default: 2,
  unit: "tries",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How often the open engine asks a provider again that sent nothing at all, before the turn fails.",
});

export const OPEN_SILENCE_TOLD_SECONDS = defineParameter({
  id: "engine.open.silence_told_seconds",
  type: "integer",
  range: { min: 1, max: 86_400 },
  default: 20,
  unit: "seconds",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "After how long without a sign of life you are told how long the open engine has waited; told again each time that wait has doubled.",
});

export const OPEN_LINE_CHECK_SECONDS = defineParameter({
  id: "engine.open.line_check_seconds",
  type: "integer",
  range: { min: 1, max: 7_200 },
  default: 15,
  unit: "seconds",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "After how long without a word the system checks that the line to a provider still stands, which also keeps a VPN from forgetting it.",
});

export const OPEN_STALL_SECONDS = defineParameter({
  id: "engine.open.stall_seconds",
  type: "integer",
  range: { min: 1, max: 86_400 },
  default: 600,
  unit: "seconds",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How long the open engine waits for a provider that sends nothing at all before it takes the answer for lost. A model on a slow computer needs minutes.",
});

export const OPEN_CONTEXT_TOKENS = defineParameter({
  id: "engine.open.context_tokens",
  type: "integer",
  range: { min: 1_000, max: 100_000_000 },
  default: 128_000,
  unit: "tokens",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How many tokens the open engine takes a model for whose provider does not say how many it takes.",
});

export const OPEN_CLEAR_PERCENT = defineParameter({
  id: "engine.open.clear_percent",
  type: "integer",
  range: { min: 1, max: 100 },
  default: 60,
  unit: "percent",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How full a model's context may be before the open engine takes older tool results out of what the model is sent.",
});

export const OPEN_SHORTEN_PERCENT = defineParameter({
  id: "engine.open.shorten_percent",
  type: "integer",
  range: { min: 1, max: 100 },
  default: 80,
  unit: "percent",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How full a model's context may be before the open engine has the start of the conversation summarised.",
});

export const OPEN_KEEP_PERCENT = defineParameter({
  id: "engine.open.keep_percent",
  type: "integer",
  range: { min: 5, max: 90 },
  default: 25,
  unit: "percent",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How much of a model's context the newest messages may take that stay as they are when a conversation is shortened.",
});

export const OPEN_RESULT_CHARS = defineParameter({
  id: "engine.open.result_chars",
  type: "integer",
  range: { min: 200, max: 10_000_000 },
  default: 40_000,
  unit: "characters",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "The most characters of one tool result the open engine sends a model; the middle or the rest is left out, and it is told.",
});

export const OPEN_READ_LINES = defineParameter({
  id: "engine.open.read_lines",
  type: "integer",
  range: { min: 1, max: 1_000_000 },
  default: 2_000,
  unit: "lines",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How many lines of a file the open engine shows a model that names no number.",
});

export const OPEN_LINE_CHARS = defineParameter({
  id: "engine.open.line_chars",
  type: "integer",
  range: { min: 80, max: 1_000_000 },
  default: 2_000,
  unit: "characters",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "The most characters of one line of a file the open engine shows a model.",
});

export const OPEN_FILE_BYTES = defineParameter({
  id: "engine.open.file_bytes",
  type: "integer",
  range: { min: 1_024, max: 268_435_456 },
  default: 10_485_760,
  unit: "bytes",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "The largest file the open engine reads, changes or searches in.",
});

export const OPEN_FOUND = defineParameter({
  id: "engine.open.found",
  type: "integer",
  range: { min: 1, max: 100_000 },
  default: 200,
  unit: "results",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How many files or lines a search of the open engine shows a model that names no number.",
});

export const OPEN_SEARCH_SECONDS = defineParameter({
  id: "engine.open.search_seconds",
  type: "integer",
  range: { min: 1, max: 3_600 },
  default: 20,
  unit: "seconds",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How long one search of the open engine may take.",
});

export const OPEN_COMMAND_SECONDS = defineParameter({
  id: "engine.open.command_seconds",
  type: "integer",
  range: { min: 1, max: 86_400 },
  default: 120,
  unit: "seconds",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How long a command may run in the open engine when the model names no time.",
});

export const OPEN_COMMAND_MOST_SECONDS = defineParameter({
  id: "engine.open.command_most_seconds",
  type: "integer",
  range: { min: 1, max: 86_400 },
  default: 600,
  unit: "seconds",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "The longest time a model may name for one command in the open engine.",
});

export const OPEN_COMMAND_LOOK_SECONDS = defineParameter({
  id: "engine.open.command_look_seconds",
  type: "integer",
  range: { min: 0, max: 600 },
  default: 10,
  unit: "seconds",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How long a look at a command that runs on waits for something new, so a model does not ask again and again.",
});

export const OPEN_PAGE_SECONDS = defineParameter({
  id: "engine.open.page_seconds",
  type: "integer",
  range: { min: 1, max: 600 },
  default: 30,
  unit: "seconds",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How long the open engine waits for a page of the internet.",
});

export const OPEN_PAGE_BYTES = defineParameter({
  id: "engine.open.page_bytes",
  type: "integer",
  range: { min: 1_024, max: 268_435_456 },
  default: 5_242_880,
  unit: "bytes",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How much of a page of the internet the open engine reads.",
});

export const OPEN_REPAIRS = defineParameter({
  id: "engine.open.repairs",
  type: "integer",
  range: { min: 0, max: 100 },
  default: 4,
  unit: "answers",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "bounded",
  hot: false,
  owner: "open",
  doc: "How many answers in a row whose tool calls cannot run the open engine sends back before the turn fails.",
});

/** Folders a search passes over, unless it starts in one: other people's packages, and what programs make. */
export const OPEN_SEARCH_SKIPS = defineParameter({
  id: "engine.open.search_skips",
  type: "string",
  pattern: "^[^\\s]+( [^\\s]+)*$",
  max_length: 4096,
  default: "node_modules .git .venv venv .next .turbo __pycache__",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "free",
  hot: false,
  owner: "open",
  doc: "Folders a search of the open engine passes over unless it starts in one, separated by spaces; * matches any characters.",
});

/** Which search service gets a web search's words first (D-771). */
export const OPEN_SEARCH_SERVICES = defineParameter({
  id: "engine.open.search_services",
  type: "string",
  pattern: "^[a-z][a-z0-9-]*( [a-z][a-z0-9-]*)*$",
  max_length: 256,
  default: "parallel exa",
  scope: ["operator", "project", "agent", "session", "request"],
  governance: "free",
  hot: false,
  owner: "open",
  doc: "The search services a web search of the open engine asks, in this order, separated by spaces: the next one only where the one before gave no answer, and each only where the project's approval names it.",
});

/** What a session on JUNO's own engine runs with: its conformance suite proves that each applies. */
export const LOOP_PARAMETERS = Object.freeze([OPEN_MAX_TURNS, OPEN_TEMPERATURE, OPEN_TOP_P, OPEN_MAX_OUTPUT_TOKENS, OPEN_REASONING_EFFORT, OPEN_OUTPUT_TOLD_TOKENS, OPEN_RETRIES, OPEN_RETRY_SECONDS, OPEN_WAIT_SECONDS, OPEN_CONNECT_SECONDS, OPEN_FIRST_SECONDS, OPEN_SILENT_RETRIES, OPEN_SILENCE_TOLD_SECONDS, OPEN_LINE_CHECK_SECONDS, OPEN_STALL_SECONDS, OPEN_CONTEXT_TOKENS, OPEN_CLEAR_PERCENT, OPEN_SHORTEN_PERCENT, OPEN_KEEP_PERCENT, OPEN_RESULT_CHARS, OPEN_READ_LINES, OPEN_LINE_CHARS, OPEN_FILE_BYTES, OPEN_FOUND, OPEN_SEARCH_SECONDS, OPEN_COMMAND_SECONDS, OPEN_COMMAND_MOST_SECONDS, OPEN_COMMAND_LOOK_SECONDS, OPEN_PAGE_SECONDS, OPEN_PAGE_BYTES, OPEN_REPAIRS, OPEN_SEARCH_SKIPS, OPEN_SEARCH_SERVICES]);

/** The parameters of /keys (D-594), which concern the operator's providers, not a session. */
export const OPEN_PROVIDER_PARAMETERS = Object.freeze([OPEN_PROVIDER_CEILING, OPEN_PROVIDER_CHECK_SECONDS, OPEN_PROVIDER_OFFER_MINUTES, OPEN_PROVIDER_TRIAL_SECONDS, OPEN_PICTURE_MODELS]);
