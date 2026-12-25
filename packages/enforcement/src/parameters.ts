import { z } from "zod";
import { EffectiveParameters, ParameterRegistry, type ParameterStore, defineParameter } from "../../config/src/index.js";
import { KEPT_PATHS } from "./kept-paths.js";
import { SECRET_FILE_PARAMETERS } from "./secret-files.js";
import type { SessionLayer } from "./session-layer.js";

/**
 * The kernel's and the decision queue's parameters (spec/architecture.md §5.2; Phase 0 Increment 0.2 item 4; D-485).
 * Each is declared here once, with the value it had as a constant before (unchanged), and read only through the
 * effective parameters. The kernel's safety limits are `governance: kernel`: no configuration layer can change them.
 */

/** §12: at most this many messages reach the operator in any rolling 24 hours (was `QUEUE_DEFAULTS.budget`, D-317). */
export const INTERRUPTION_BUDGET = defineParameter({
  id: "supervision.interruption_budget",
  type: "integer",
  range: { min: 1, max: 99 },
  default: 5,
  unit: "messages in any rolling 24 hours",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "enforcement",
  doc: "The most messages JUNO may send the operator in any rolling 24 hours; everything else waits for the daily digest.",
});

/** §12, D-302: the local time of the day's digest, in minutes after midnight (was `QUEUE_DEFAULTS.digestMinuteOfDay`). */
export const DIGEST_MINUTE_OF_DAY = defineParameter({
  id: "supervision.digest.minute_of_day",
  type: "integer",
  range: { min: 0, max: 1439 },
  default: 18 * 60,
  unit: "minutes after local midnight",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "enforcement",
  doc: "When the daily digest is sent, as minutes after local midnight (1080 is 18:00).",
});

/** §12: the most items one digest message holds (was `QUEUE_DEFAULTS.maxBatch`). */
export const DIGEST_MAX_BATCH = defineParameter({
  id: "supervision.digest.max_batch",
  type: "integer",
  range: { min: 1, max: 100 },
  default: 10,
  unit: "items per message",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "enforcement",
  doc: "The most waiting items one digest message lists.",
});

/** D-306, D-309: an item escalates in the last share of its task's time to live (was `QUEUE_DEFAULTS.escalateShare`). */
export const ESCALATION_TTL_SHARE = defineParameter({
  id: "supervision.escalation.ttl_share",
  type: "number",
  range: { min: 0, max: 1, minExclusive: true },
  default: 0.1,
  unit: "share of the task's time to live",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "enforcement",
  doc: "A waiting decision is sent to the operator on its own once only this share of its task's time to live is left.",
});

/** §9.1 step 3: estate recovery halts once this share of the daily budget is committed (was `recoveryFraction ?? 0.5`). */
export const ESTATE_RECOVERY_FRACTION = defineParameter({
  id: "kernel.estate.recovery_fraction",
  type: "number",
  range: { min: 0, max: 1, minExclusive: true },
  default: 0.5,
  unit: "share of the daily estate budget",
  scope: ["kernel"],
  governance: "kernel",
  hot: false,
  owner: "enforcement",
  doc: "After a budget pause, tasks resume each day only until this share of the day's estate budget is committed.",
});

/** D-456, D-460: the hard deadline of one content scan, and of one scan worker's start (was `SCAN_DEADLINE_MS`). */
export const SCAN_DEADLINE = defineParameter({
  id: "kernel.content_scan.deadline_ms",
  type: "integer",
  range: { min: 1, max: 600_000 },
  default: 5_000,
  unit: "milliseconds",
  scope: ["kernel"],
  governance: "kernel",
  hot: false,
  owner: "enforcement",
  doc: "How long one secret scan may run before its content is treated as secret.",
});

/**
 * Increment 1.10 (D-559): the most files and folders one checkpoint, or one capture of a project's files, lists; and the
 * read view's bound for a folder it classifies (was `MAX_CHECKPOINT_ENTRIES`, 2,000). Ignored paths are never counted
 * (D-558). The default is sized from the real-repository fixture's measurement (D-559).
 */
export const CHECKPOINT_MAX_ENTRIES = defineParameter({
  id: "checkpoint.max_entries",
  type: "integer",
  range: { min: 100, max: 1_000_000 },
  default: 20_000,
  unit: "files and folders",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "enforcement",
  doc: "The most files and folders, outside the ignored ones, that JUNO lists to keep a project's changes undoable; a larger project is refused in edit and build sessions.",
});

/**
 * Increment 1.10 (D-559): the most file bytes one checkpoint, one change, or one capture keeps, and the most one file may
 * hold to be kept (was `MAX_CHECKPOINT_BYTES`, 8 MiB). Its maximum is what the sealed context's answer can carry:
 * 32 MiB of bytes is about 43 MiB as base64, under that answer's 64 MiB bound (D-228).
 */
export const CHECKPOINT_MAX_BYTES = defineParameter({
  id: "checkpoint.max_bytes",
  type: "integer",
  range: { min: 1_048_576, max: 33_554_432 },
  default: 33_554_432,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "enforcement",
  doc: "The most file bytes JUNO keeps at once to make changes undoable; a file larger than this is never kept, so a change to it cannot be undone.",
});

/**
 * Increment 1.10 (D-558): the paths a project's checkpoint leaves out, as .gitignore lines separated by spaces: never
 * kept and never undone. The defaults: git's internals, installed packages, and common build and cache folders.
 */
export const CHECKPOINT_IGNORE = defineParameter({
  id: "checkpoint.ignore",
  type: "string",
  pattern: "^[^\\s]+( [^\\s]+)*$",
  max_length: 4096,
  default: ".git/ node_modules/ .next/ .nuxt/ .svelte-kit/ .turbo/ .vercel/ .cache/ .parcel-cache/ dist/ build/ out/ coverage/ target/ __pycache__/ .venv/ venv/ .pytest_cache/ .mypy_cache/ .gradle/",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "enforcement",
  doc: "Folders and files JUNO never keeps copies of and never undoes, written as .gitignore lines separated by spaces.",
});

/** Increment 1.10 (D-558): whether the project's own .gitignore adds to `checkpoint.ignore`. */
export const CHECKPOINT_GITIGNORE = defineParameter({
  id: "checkpoint.gitignore",
  type: "boolean",
  default: true,
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "enforcement",
  doc: "Whether what a project's own .gitignore lists is also left out of its checkpoint.",
});

/** Phase 3A Increment 3A.3 (D-684): where a project's checkpoints and undos run. */
export const CHECKPOINT_RUNS_IN = defineParameter({
  id: "checkpoint.runs_in",
  type: "enum",
  values: ["auto", "container", "program"],
  default: "auto",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "enforcement",
  doc: "Where JUNO keeps and puts back a project's files: in a container, in a program of its own that can reach only the project, or (auto) in the program when the project's folder belongs to the account JUNO runs as, and in the container otherwise.",
});

/** THE choice of where checkpoints run, from the effective parameters (D-413, D-684); `undoRunsIn` applies it to a project. */
export function checkpointRunsIn(parameters: EffectiveParameters): "auto" | "container" | "program" {
  return z.enum(["auto", "container", "program"]).parse(parameters.read(CHECKPOINT_RUNS_IN));
}

/** The checkpoint's bounds, as the sealed program and the read view judge by them (D-559). */
export type CheckpointLimits = { readonly entries: number; readonly bytes: number };

/** THE bounds of a checkpoint from the effective parameters (D-413, D-559). */
export function checkpointLimits(parameters: EffectiveParameters): CheckpointLimits {
  return { entries: parameters.read(CHECKPOINT_MAX_ENTRIES), bytes: parameters.read(CHECKPOINT_MAX_BYTES) };
}

/** What a files checkpoint leaves out (D-558): the registered ignore list, and whether the project's .gitignore adds to it. */
export type CheckpointIgnore = { readonly patterns: readonly string[]; readonly gitignore: boolean };

/** THE ignore list of a project's checkpoint from the effective parameters (D-413, D-558): its lines, and whether the .gitignore adds to them. */
export function checkpointIgnore(parameters: EffectiveParameters): CheckpointIgnore {
  return { patterns: parameters.read(CHECKPOINT_IGNORE).split(" ").filter((line) => line !== ""), gitignore: parameters.read(CHECKPOINT_GITIGNORE) };
}

/** P3A-R7 (D-699): how often the anchors kept on this machine are copied to the operator's public repository. */
export const ANCHOR_COPY_SECONDS = defineParameter({
  id: "anchors.copy_seconds",
  type: "integer",
  range: { min: 10, max: 86_400 },
  default: 60,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "enforcement",
  doc: "The least time between two copies of JUNO's journal anchors to your public repository, when you have one. JUNO never waits for a copy.",
});

/** P3A-R7 (D-699): the longest wait between two tries while that repository does not answer. */
export const ANCHOR_COPY_RETRY_SECONDS = defineParameter({
  id: "anchors.copy_retry_seconds",
  type: "integer",
  range: { min: 10, max: 86_400 },
  default: 900,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "enforcement",
  doc: "The longest JUNO waits before it tries again to copy its journal anchors to your public repository, while the repository cannot be reached. The first tries come sooner.",
});

/** P3A-R7 (D-699): the longest a stop of the service takes for the last copy. */
export const ANCHOR_COPY_STOP_SECONDS = defineParameter({
  id: "anchors.copy_stop_seconds",
  type: "integer",
  range: { min: 0, max: 60 },
  default: 10,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "enforcement",
  doc: "The longest JUNO's stop may take to copy its last journal anchors to your public repository. While the repository does not answer, a stop does not wait at all.",
});

/** Every parameter this package declares, for the registry of the service that hosts it. */
export const ENFORCEMENT_PARAMETERS = Object.freeze([INTERRUPTION_BUDGET, DIGEST_MINUTE_OF_DAY, DIGEST_MAX_BATCH, ESCALATION_TTL_SHARE, ESTATE_RECOVERY_FRACTION, SCAN_DEADLINE, CHECKPOINT_MAX_ENTRIES, CHECKPOINT_MAX_BYTES, CHECKPOINT_IGNORE, CHECKPOINT_GITIGNORE, CHECKPOINT_RUNS_IN, ANCHOR_COPY_SECONDS, ANCHOR_COPY_RETRY_SECONDS, ANCHOR_COPY_STOP_SECONDS, ...SECRET_FILE_PARAMETERS, KEPT_PATHS]);

/** This package's parameters at their declared defaults: what a module reads when its host passes no configuration. */
export function enforcementDefaults(): EffectiveParameters {
  return EffectiveParameters.defaults(new ParameterRegistry(ENFORCEMENT_PARAMETERS));
}

/**
 * D-486 (architecture §5.2; Phase 0 Increment 0.2 item 5): THE journalling of a service's effective parameters: the
 * whole set when the service starts, and the whole set with the ids that changed at every accepted change. Returns the
 * stop of the change journalling, for the service's close.
 */
export function journalParameters(layer: SessionLayer, store: ParameterStore): () => void {
  layer.noteParameters("service_start", store.current.snapshot(), []);
  return store.onChange((parameters, changed) => {
    layer.noteParameters("changed", parameters.snapshot(), changed);
  });
}
