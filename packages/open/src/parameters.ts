import { defineParameter } from "../../config/src/index.js";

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

/** Every parameter this package declares, for the registry of the service that hosts it. */
export const OPEN_PARAMETERS = Object.freeze([OPEN_MAX_TURNS, OPEN_START_DEADLINE]);
