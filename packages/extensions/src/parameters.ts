import { type EffectiveParameters, defineParameter } from "../../config/src/index.js";

/**
 * The extensions' parameters (layer L5; architecture §5.2; Phase 2 Increment 2.1): the bounds on what a package, and the
 * place it comes from, may hold. The operator's alone: a package never moves its own bounds.
 */

export const EXTENSIONS_MAX_BYTES = defineParameter({
  id: "extensions.max_bytes",
  type: "integer",
  range: { min: 1_024, max: 1_073_741_824 },
  default: 67_108_864,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "The largest package JUNO installs, all its files together.",
});

export const EXTENSIONS_MAX_FILE_BYTES = defineParameter({
  id: "extensions.max_file_bytes",
  type: "integer",
  range: { min: 1_024, max: 268_435_456 },
  default: 5_242_880,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "The largest single file a package may hold; every file is read for a secret before it is installed.",
});

export const EXTENSIONS_MAX_FILES = defineParameter({
  id: "extensions.max_files",
  type: "integer",
  range: { min: 1, max: 100_000 },
  default: 2_000,
  unit: "files",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "The most files a package may hold.",
});

export const EXTENSIONS_MAX_SOURCE_BYTES = defineParameter({
  id: "extensions.max_source_bytes",
  type: "integer",
  range: { min: 1_024, max: 4_294_967_295 },
  default: 268_435_456,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "The largest zip file or git download JUNO opens to look for packages in.",
});

export const EXTENSIONS_MAX_SOURCE_FILES = defineParameter({
  id: "extensions.max_source_files",
  type: "integer",
  range: { min: 1, max: 200_000 },
  default: 20_000,
  unit: "files",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "The most files a zip file or git project may hold when JUNO looks for packages in it.",
});

export const EXTENSIONS_MAX_CHOICES = defineParameter({
  id: "extensions.max_choices",
  type: "integer",
  range: { min: 1, max: 2_000 },
  default: 200,
  unit: "packages",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "The most packages JUNO offers a choice between when one place holds several.",
});

export const EXTENSIONS_FETCH_SECONDS = defineParameter({
  id: "extensions.fetch_seconds",
  type: "integer",
  range: { min: 5, max: 3_600 },
  default: 300,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "How long fetching a package from a git address may take before it is stopped; reading the files of it that are wanted has as long once more.",
});

/** An agent's prompt is with the model on every turn, so it has a bound of its own (Phase 2 Increment 2.3). */
export const EXTENSIONS_MAX_AGENT_PROMPT_BYTES = defineParameter({
  id: "extensions.max_agent_prompt_bytes",
  type: "integer",
  range: { min: 256, max: 262_144 },
  default: 32_768,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "The longest instructions an agent's package may give its model. A longer one is not installed; nothing is cut off.",
});

/** Where a project's own skills are looked for (Phase 2 Increment 2.2 item 5), relative to its folder. */
export const EXTENSIONS_PROJECT_SKILLS = defineParameter({
  id: "extensions.project_skills",
  type: "string",
  pattern: "^([A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*( [A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*)*)?$",
  max_length: 4_096,
  default: ".claude/skills .agents/skills",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "The folders inside a project where JUNO looks for the project's own skills, separated by spaces. It offers what it finds and loads none until you turn it on; empty looks nowhere.",
});

/** The bounds of a tool server (Phase 2 Increment 2.4). */
export const EXTENSIONS_SERVER_START_SECONDS = defineParameter({
  id: "extensions.server_start_seconds",
  type: "integer",
  range: { min: 1, max: 600 },
  default: 30,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "How long a tool server may take to start, or to say which tools it has the first time.",
});

export const EXTENSIONS_SERVER_CALL_SECONDS = defineParameter({
  id: "extensions.server_call_seconds",
  type: "integer",
  range: { min: 1, max: 3_600 },
  default: 120,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "How long a tool server may take to answer one call.",
});

export const EXTENSIONS_SERVER_MAX_TOOLS = defineParameter({
  id: "extensions.server_max_tools",
  type: "integer",
  range: { min: 1, max: 1_000 },
  default: 100,
  unit: "tools",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "The most tools one tool server may have. JUNO uses none of a server that lists more.",
});

export const EXTENSIONS_SERVER_MAX_ANSWER_BYTES = defineParameter({
  id: "extensions.server_max_answer_bytes",
  type: "integer",
  range: { min: 1_024, max: 16_777_216 },
  default: 4_194_304,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "The longest answer JUNO takes from a tool server. It stops a server that sends a longer one.",
});

/** The bounds of a plugin, and the order of plugins (Phase 2 Increment 2.5 items 4 and 5). */
export const EXTENSIONS_PLUGIN_START_SECONDS = defineParameter({
  id: "extensions.plugin_start_seconds",
  type: "integer",
  range: { min: 1, max: 600 },
  default: 10,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "How long a plugin may take to start. One that takes longer has failed.",
});

export const EXTENSIONS_PLUGIN_ANSWER_MS = defineParameter({
  id: "extensions.plugin_answer_ms",
  type: "integer",
  range: { min: 10, max: 60_000 },
  default: 2_000,
  unit: "milliseconds",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "How long a plugin may take to answer JUNO. One that takes longer has failed: if it checks calls, the call is denied; otherwise it is skipped.",
});

export const EXTENSIONS_PLUGIN_MAX_ANSWER_BYTES = defineParameter({
  id: "extensions.plugin_max_answer_bytes",
  type: "integer",
  range: { min: 256, max: 1_048_576 },
  default: 16_384,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "The longest message JUNO takes from a plugin. It stops a plugin that sends a longer one.",
});

export const EXTENSIONS_PLUGIN_ORDER = defineParameter({
  id: "extensions.plugin_order",
  type: "string",
  pattern: "^([a-z][a-z0-9-]*( [a-z][a-z0-9-]*)*)?$",
  max_length: 4_096,
  default: "",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "extensions",
  doc: "The order JUNO uses your plugins in: their names, first to last, separated by spaces. Plugins you do not name follow, by name. /extensions shows the order.",
});

export const EXTENSIONS_PARAMETERS = Object.freeze([EXTENSIONS_MAX_BYTES, EXTENSIONS_MAX_FILE_BYTES, EXTENSIONS_MAX_FILES, EXTENSIONS_MAX_SOURCE_BYTES, EXTENSIONS_MAX_SOURCE_FILES, EXTENSIONS_MAX_CHOICES, EXTENSIONS_FETCH_SECONDS, EXTENSIONS_MAX_AGENT_PROMPT_BYTES, EXTENSIONS_PROJECT_SKILLS, EXTENSIONS_SERVER_START_SECONDS, EXTENSIONS_SERVER_CALL_SECONDS, EXTENSIONS_SERVER_MAX_TOOLS, EXTENSIONS_SERVER_MAX_ANSWER_BYTES, EXTENSIONS_PLUGIN_START_SECONDS, EXTENSIONS_PLUGIN_ANSWER_MS, EXTENSIONS_PLUGIN_MAX_ANSWER_BYTES, EXTENSIONS_PLUGIN_ORDER]);

/** The bounds in force now. */
export type PackageLimits = { readonly bytes: number; readonly fileBytes: number; readonly files: number; readonly sourceBytes: number; readonly sourceFiles: number; readonly choices: number; readonly fetchMs: number; readonly promptBytes: number };

export function packageLimits(parameters: EffectiveParameters): PackageLimits {
  return {
    bytes: parameters.read(EXTENSIONS_MAX_BYTES),
    fileBytes: parameters.read(EXTENSIONS_MAX_FILE_BYTES),
    files: parameters.read(EXTENSIONS_MAX_FILES),
    sourceBytes: parameters.read(EXTENSIONS_MAX_SOURCE_BYTES),
    sourceFiles: parameters.read(EXTENSIONS_MAX_SOURCE_FILES),
    choices: parameters.read(EXTENSIONS_MAX_CHOICES),
    fetchMs: parameters.read(EXTENSIONS_FETCH_SECONDS) * 1000,
    promptBytes: parameters.read(EXTENSIONS_MAX_AGENT_PROMPT_BYTES),
  };
}

/** The bounds of a tool server in force now. */
export function serverLimits(parameters: EffectiveParameters): { readonly startMs: number; readonly callMs: number; readonly bytes: number; readonly tools: number } {
  return { startMs: parameters.read(EXTENSIONS_SERVER_START_SECONDS) * 1000, callMs: parameters.read(EXTENSIONS_SERVER_CALL_SECONDS) * 1000, bytes: parameters.read(EXTENSIONS_SERVER_MAX_ANSWER_BYTES), tools: parameters.read(EXTENSIONS_SERVER_MAX_TOOLS) };
}

/** The bounds of a plugin in force now. */
export function pluginBounds(parameters: EffectiveParameters): { readonly startMs: number; readonly answerMs: number; readonly bytes: number } {
  return { startMs: parameters.read(EXTENSIONS_PLUGIN_START_SECONDS) * 1000, answerMs: parameters.read(EXTENSIONS_PLUGIN_ANSWER_MS), bytes: parameters.read(EXTENSIONS_PLUGIN_MAX_ANSWER_BYTES) };
}
