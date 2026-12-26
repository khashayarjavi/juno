import { HostAddress } from "../../contracts/src/index.js";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { parseJsonc } from "../../config/src/index.js";

/**
 * The terminal app's configuration (Phase 1 Increment 1.5 item 4; D-536): the shipped file `prompts/tui.jsonc`, with the
 * operator's own file over it. Its theme, keys, commands and words are data (North Star §4 rules 2 and 6). A file that
 * does not read, or names a key the app does not have, is refused with its source and field (fail closed): the app does
 * not start on a configuration it refuses.
 */

export const SHIPPED_TUI_CONFIG = new URL("../prompts/tui.jsonc", import.meta.url);

/**
 * The app's actions, each a command may name. `add`, `sendback`, `renew` and `trust` (Increment 1.12 items 3 and 4;
 * D-576) are the desk's, which asks in this window (D-732); so is where the package of `install` lies.
 */
export const TUI_ACTIONS = ["help", "model", "profile", "params", "sessions", "resume", "undo", "changes", "grant", "new", "quit", "add", "sendback", "renew", "trust", "projects", "keys", "install", "extensions", "skill", "agent", "approve", "server", "address"] as const;
export type TuiAction = (typeof TUI_ACTIONS)[number];

const ROLES = ["text", "operator", "dim", "tool", "allow", "deny", "park", "diff_add", "diff_remove", "diff_head", "error", "heading"] as const;
export type Role = (typeof ROLES)[number];

const Sgr = z.string().regex(/^[0-9;]{0,32}$/, "an ANSI SGR code: digits and ;");
const Words = z.strictObject({
  prompt: z.string(),
  no_socket: z.string(),
  cannot_connect: z.string(),
  config_refused: z.string(),
  not_a_project: z.string(),
  level: z.string(),
  add_command: z.string(),
  opened: z.string(),
  grant_warning: z.string(),
  model_line: z.string(),
  model_refused: z.string(),
  model_paid: z.string(),
  model_pick: z.string(),
  switched: z.string(),
  handoff_from: z.string(),
  handoff_to: z.string(),
  route_fallback: z.string(),
  route_refused: z.string(),
  current_model: z.string(),
  next_model: z.string(),
  next_model_none: z.string(),
  next_model_refused: z.string(),
  no_profile: z.string(),
  new_session: z.string(),
  created: z.string(),
  created_agent: z.string(),
  run: z.string(),
  run_refused: z.string(),
  tool_call: z.string(),
  tool_call_target: z.string(),
  diff_file: z.string(),
  diff_hidden: z.string(),
  input_omitted: z.string(),
  decision: z.string(),
  decision_reason: z.string(),
  tool_result: z.string(),
  usage: z.string(),
  outcome: z.string(),
  outcome_reason: z.string(),
  operator_decision: z.string(),
  values: z.string(),
  interrupted: z.string(),
  parked: z.string(),
  parked_target: z.string(),
  remedy: z.string(),
  park_once: z.string(),
  park_always: z.string(),
  park_decline: z.string(),
  park_choice: z.string(),
  cannot_send: z.string(),
  no_session: z.string(),
  sessions_none: z.string(),
  session_line: z.string(),
  params_line: z.string(),
  params_set: z.string(),
  profiles_none: z.string(),
  profile_line: z.string(),
  profile_pick: z.string(),
  grant_none: z.string(),
  grant_status: z.string(),
  grant_line: z.string(),
  protection: z.string(),
  protection_refused: z.string(),
  closed_files: z.string(),
  closed_file: z.string(),
  server_starting: z.string(),
  server_running: z.string(),
  server_silent: z.string(),
  server_ended: z.string(),
  server_none: z.string(),
  server_line: z.string(),
  server_files: z.string(),
  grant_approved: z.string(),
  approval_now: z.string(),
  addresses: z.string(),
  addresses_none: z.string(),
  addresses_level: z.string(),
  help_line: z.string(),
  not_offered: z.string(),
  undo_done: z.string(),
  undo_file: z.string(),
  undo_removed: z.string(),
  undo_refused: z.string(),
  undo_failed: z.string(),
  undo_since: z.string(),
  undo_since_gone: z.string(),
  undo_since_unknown: z.string(),
  undo_since_line: z.string(),
  undo_since_none: z.string(),
  undo_since_more: z.string(),
  undo_left: z.string(),
  undo_now: z.string(),
  undo_ask: z.string(),
  changes_none: z.string(),
  change_line: z.string(),
  change_file: z.string(),
  change_undone: z.string(),
  unknown_command: z.string(),
  usage_of: z.string(),
  refused: z.string(),
  bye: z.string(),
  projects_heading: z.string(),
  projects_none: z.string(),
  project_line: z.string(),
  project_pick: z.string(),
  project_unknown: z.string(),
  project_first: z.string(),
  desk_none: z.string(),
  no_model: z.string(),
  keys_heading: z.string(),
  keys_added: z.string(),
  keys_not_added: z.string(),
  keys_held_model: z.string(),
  keys_choose: z.string(),
  keys_number: z.string(),
  keys_provider: z.string(),
  keys_do_models: z.string(),
  keys_do_replace: z.string(),
  keys_do_test: z.string(),
  keys_do_remove: z.string(),
  keys_paste: z.string(),
  keys_account: z.string(),
  keys_checking: z.string(),
  keys_checked: z.string(),
  keys_models: z.string(),
  keys_model: z.string(),
  keys_model_chosen: z.string(),
  keys_model_paid: z.string(),
  keys_more: z.string(),
  keys_pick_models: z.string(),
  keys_nothing_saved: z.string(),
  keys_saved: z.string(),
  keys_tested: z.string(),
  keys_remove_sure: z.string(),
  keys_kept: z.string(),
  keys_removed: z.string(),
  ext_install_usage: z.string(),
  ext_looking: z.string(),
  ext_choose: z.string(),
  ext_choice: z.string(),
  ext_not_choice: z.string(),
  ext_none_installed: z.string(),
  ext_installed: z.string(),
  ext_repaired: z.string(),
  ext_upgraded: z.string(),
  ext_waiting: z.string(),
  ext_change_files: z.string(),
  ext_change_file: z.string(),
  ext_change_moved: z.string(),
  ext_asks_more: z.string(),
  ext_asks_less: z.string(),
  ext_heading: z.string(),
  ext_empty: z.string(),
  ext_line: z.string(),
  ext_line_waiting: z.string(),
  ext_line_damaged: z.string(),
  ext_title: z.string(),
  ext_everywhere: z.string(),
  ext_except: z.string(),
  ext_only: z.string(),
  ext_off: z.string(),
  ext_description: z.string(),
  ext_source: z.string(),
  ext_source_commit: z.string(),
  ext_asks: z.string(),
  ext_asks_left: z.string(),
  ext_do_show: z.string(),
  ext_asks_nothing: z.string(),
  ext_asks_only: z.string(),
  ext_holds: z.string(),
  ext_not_yet: z.string(),
  ext_damaged: z.string(),
  ext_has_waiting: z.string(),
  ext_number: z.string(),
  ext_do_here: z.string(),
  ext_do_all: z.string(),
  ext_do_off_here: z.string(),
  ext_do_off: z.string(),
  ext_do_accept: z.string(),
  ext_do_refuse: z.string(),
  ext_do_back: z.string(),
  ext_do_back_off: z.string(),
  ext_do_back_some: z.string(),
  ext_do_remove: z.string(),
  ext_done_here: z.string(),
  ext_done_all: z.string(),
  ext_done_off_here: z.string(),
  ext_done_off: z.string(),
  ext_done_accept: z.string(),
  ext_done_refuse: z.string(),
  ext_done_back: z.string(),
  ext_done_back_off: z.string(),
  ext_done_back_some: z.string(),
  ext_remove_sure: z.string(),
  ext_kept: z.string(),
  ext_done_remove: z.string(),
  ext_unavailable: z.string(),
  ext_new: z.string(),
  ext_changed: z.string(),
  ext_gone: z.string(),
  ext_waiting_changed: z.string(),
  skill_heading: z.string(),
  skill_line: z.string(),
  skill_not_listed: z.string(),
  skill_found: z.string(),
  skill_found_changed: z.string(),
  skill_refused: z.string(),
  skill_none: z.string(),
  skill_what: z.string(),
  skill_offer: z.string(),
  input_skill: z.string(),
  plugin_failed: z.string(),
  plugin_skipped: z.string(),
  plugin_off: z.string(),
  plugin_withheld: z.string(),
  notice: z.string(),
  step: z.string(),
  step_pending: z.string(),
  step_in_progress: z.string(),
  step_completed: z.string(),
  step_cancelled: z.string(),
  plugin_adds: z.string(),
  plugin_shows: z.string(),
  ext_order: z.string(),
  skills_told: z.string(),
  skills_left: z.string(),
  ext_part: z.string(),
  ext_part_off: z.string(),
  ext_document: z.string(),
  ext_later: z.string(),
  ext_change_part: z.string(),
  ext_change_part_new: z.string(),
  ext_change_part_gone: z.string(),
  ext_do_tools_of: z.string(),
  document_opened: z.string(),
  document_given: z.string(),
  document_no_room: z.string(),
  document_taken_back: z.string(),
  document_fits: z.string(),
  document_fits_none: z.string(),
  document_dropped: z.string(),
  skill_used: z.string(),
  agent_heading: z.string(),
  agent_line: z.string(),
  agent_model: z.string(),
  agent_tools: z.string(),
  agent_no_tools: z.string(),
  agent_refused: z.string(),
  agent_leave: z.string(),
  agent_none: z.string(),
  ext_do_tools: z.string(),
  tools_server: z.string(),
  tools_in_project: z.string(),
  tools_says: z.string(),
  tools_looking: z.string(),
  tools_heading: z.string(),
  tools_none: z.string(),
  tools_line: z.string(),
  tools_state: z.string(),
  tools_state_on: z.string(),
  tools_state_changed: z.string(),
  tools_state_new: z.string(),
  tools_state_off: z.string(),
  tools_refused: z.string(),
  tools_gone: z.string(),
  tools_pick: z.string(),
  tools_do_approve: z.string(),
  tools_do_key: z.string(),
  tools_do_replace: z.string(),
  tools_do_forget: z.string(),
  tools_approved: z.string(),
  tools_key_paste: z.string(),
  tools_key_none: z.string(),
  tools_key_kept: z.string(),
  tools_key_gone: z.string(),
  tools_one: z.string(),
  tools_inputs: z.string(),
  tools_class_off: z.string(),
  tools_class_line: z.string(),
  tools_class_now: z.string(),
  tools_class_pick: z.string(),
  call_approved: z.string(),
  call_always: z.string(),
});
export type Words = z.infer<typeof Words>;

const Key = z.string().min(1).max(16).regex(/^[^\s/]+$/, "a key is typed alone: no spaces, no /");

export const TuiConfig = z.strictObject({
  schema: z.literal(1),
  socket: HostAddress.nullable(),
  engine: z.string().min(1).nullable(),
  model: z.string().min(1).nullable(),
  color: z.enum(["auto", "always", "never"]),
  theme: z.strictObject(Object.fromEntries(ROLES.map((role) => [role, Sgr])) as Record<Role, typeof Sgr>),
  keys: z.strictObject({ resume: Key, stop: Key, more: Key, once: Key, always: Key, decline: Key }).refine(({ resume, stop, once, always, decline }) => new Set([resume, stop, once, always, decline]).size === 5, "the keys that answer a held call must all differ"),
  commands: z.record(z.string().regex(/^\/[a-z][a-z0-9-]{0,31}$/, "a command is / and lower-case letters"), z.strictObject({ action: z.enum(TUI_ACTIONS), help: z.string() })),
  /** How many models `/keys` lists at a time. */
  page: z.int().min(5).max(500),
  /** How many characters of a tool's description its list shows; picking the tool shows all of it. */
  tool_description: z.int().min(20).max(2_000),
  /** How many characters of a call's file, command or input are shown beside the tool. */
  tool_target: z.int().min(20).max(10_000),
  /** In how many lines a package's asks are shown; the whole list is shown when he asks for it. */
  asks_lines: z.int().min(2).max(100),
  /** The most lines of each side of a change somebody made after JUNO, before an undo asks (D-685). */
  since_lines: z.int().min(1).max(500),
  words: Words,
  states: z.record(z.string(), z.string()),
  decisions: z.record(z.string(), z.string()),
});
export type TuiConfig = z.infer<typeof TuiConfig>;

export class TuiConfigError extends Error {
  override readonly name = "TuiConfigError";
}

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The operator's file over the shipped one: a table is merged key by key, anything else replaced. */
function over(base: unknown, top: unknown): unknown {
  if (!isTable(base) || !isTable(top)) return top;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(top)) out[key] = Object.hasOwn(base, key) ? over(base[key], value) : value;
  return out;
}

/** THE reading of the app's configuration from its files' texts, lowest first (the shipped file, then the operator's). */
export function readTuiConfig(files: readonly { readonly source: string; readonly text: string }[]): TuiConfig {
  let merged: unknown = {};
  for (const { source, text } of files) {
    const read = parseJsonc(text);
    if (!read.ok) throw new TuiConfigError(`${source}: ${read.reason}`);
    if (!isTable(read.value)) throw new TuiConfigError(`${source}: the file is one JSON object, { ... }`);
    merged = over(merged, read.value);
    const checked = TuiConfig.safeParse(merged);
    if (!checked.success) {
      const issue = checked.error.issues[0];
      throw new TuiConfigError(`${source}: ${issue?.path.join(".") || "(file)"}: ${issue?.message ?? "not valid"}`);
    }
  }
  const config = TuiConfig.safeParse(merged);
  if (!config.success) throw new TuiConfigError(`the configuration is not valid: ${config.error.message}`);
  return config.data;
}

/** The shipped configuration, and the operator's file when there is one. */
export function loadTuiConfig(operatorFile: string | null, read: (path: string | URL) => string | null = readIfThere): TuiConfig {
  const shipped = read(SHIPPED_TUI_CONFIG);
  if (shipped === null) throw new TuiConfigError(`the shipped configuration ${fileURLToPath(SHIPPED_TUI_CONFIG)} is missing`);
  const operator = operatorFile === null ? null : read(operatorFile);
  return readTuiConfig([{ source: fileURLToPath(SHIPPED_TUI_CONFIG), text: shipped }, ...(operator === null || operatorFile === null ? [] : [{ source: operatorFile, text: operator }])]);
}

function readIfThere(path: string | URL): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new TuiConfigError(`${String(path)} could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The command that does `action`, as his configuration names it. */
export function commandFor(config: TuiConfig, action: TuiAction): string {
  return Object.entries(config.commands).find(([, entry]) => entry.action === action)?.[0] ?? "";
}

/** A word with its `{name}` places filled; a place with no value is left as written. */
export function fill(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{([a-z_]+)\}/g, (whole, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : whole));
}
