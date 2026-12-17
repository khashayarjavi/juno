import { defineParameter } from "../../config/src/index.js";

/**
 * The Service API's parameters (spec/architecture.md §5.2; Phase 1 Increment 1.2; D-515), declared once and read only
 * through the service's effective parameters.
 */

/** The longest request line a client may send; a longer one ends its connection (a bound on the service's memory). */
export const SERVICE_API_MAX_REQUEST_BYTES = defineParameter({
  id: "service.api.max_request_bytes",
  type: "integer",
  range: { min: 4_096, max: 16_777_216 },
  default: 1_048_576,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "The longest single request a Service API client may send before the service ends its connection.",
});

/** The most entries one history read answers; a client asks for the next page from where the last one ended. */
export const SERVICE_HISTORY_PAGE = defineParameter({
  id: "service.api.history_page",
  type: "integer",
  range: { min: 1, max: 10_000 },
  default: 500,
  unit: "entries",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "The most entries of a session's history the Service API answers in one read.",
});

/** How long a project's grant lasts when the operator signs it (Phase 1 Increment 1.3 item 3; D-523). */
export const PROJECT_GRANT_DAYS = defineParameter({
  id: "project.grant.days",
  type: "integer",
  range: { min: 1, max: 365 },
  default: 30,
  unit: "days",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "How many days a project's grant lasts from the moment the operator signs it.",
});

/** How many days before a project's grant expires JUNO starts warning and offering the renewal (item 3; D-523). */
export const PROJECT_GRANT_WARN_DAYS = defineParameter({
  id: "project.grant.warn_days",
  type: "integer",
  range: { min: 0, max: 60 },
  default: 3,
  unit: "days",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "How many days before a project's grant expires JUNO warns the operator and offers the one-step renewal.",
});

/**
 * The most bytes of a tool call's proposed input the service journals with its event (Phase 1 Increment 1.5; D-534): a
 * larger input is journalled without its fields, marked so, and shown without its diff.
 */
export const SERVICE_EVENT_INPUT_BYTES = defineParameter({
  id: "service.event.input_bytes",
  type: "integer",
  range: { min: 0, max: 4_194_304 },
  default: 262_144,
  unit: "bytes",
  scope: ["operator"],
  governance: "operator",
  hot: true,
  owner: "service",
  doc: "The most bytes of a tool call's proposed input the service keeps in the journal so that surfaces can show its diff.",
});

/** The most lines of a file's diff the service puts in one tool call's view (Phase 1 Increment 1.5; D-534). */
export const SERVICE_VIEW_DIFF_LINES = defineParameter({
  id: "service.view.diff_lines",
  type: "integer",
  range: { min: 0, max: 100_000 },
  default: 60,
  unit: "lines",
  scope: ["operator", "project", "session"],
  governance: "free",
  hot: true,
  owner: "service",
  doc: "The most lines of a file change's diff shown with one tool call; the rest is counted, not shown.",
});

/**
 * The most bytes of a session's transcript summary handed to the session that continues it on another engine (Phase 1
 * Increment 1.6 item 2; D-544): the newest lines are kept, the oldest left out first.
 */
export const SERVICE_HANDOFF_SUMMARY_BYTES = defineParameter({
  id: "service.handoff.summary_bytes",
  type: "integer",
  range: { min: 0, max: 1_048_576 },
  default: 16_384,
  unit: "bytes",
  scope: ["operator", "project", "session"],
  governance: "free",
  hot: true,
  owner: "service",
  doc: "The most bytes of an earlier session's transcript summary that a session switched to another engine starts with.",
});

/** Every parameter the service package declares (D-485). */
export const SERVICE_PARAMETERS = Object.freeze([SERVICE_API_MAX_REQUEST_BYTES, SERVICE_HISTORY_PAGE, PROJECT_GRANT_DAYS, PROJECT_GRANT_WARN_DAYS, SERVICE_EVENT_INPUT_BYTES, SERVICE_VIEW_DIFF_LINES, SERVICE_HANDOFF_SUMMARY_BYTES]);
