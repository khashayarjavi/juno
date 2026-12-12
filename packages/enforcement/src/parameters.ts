import { EffectiveParameters, ParameterRegistry, type ParameterStore, defineParameter } from "../../config/src/index.js";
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

/** Every parameter this package declares, for the registry of the service that hosts it. */
export const ENFORCEMENT_PARAMETERS = Object.freeze([INTERRUPTION_BUDGET, DIGEST_MINUTE_OF_DAY, DIGEST_MAX_BATCH, ESCALATION_TTL_SHARE, ESTATE_RECOVERY_FRACTION, SCAN_DEADLINE]);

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
