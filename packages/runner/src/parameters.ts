import { EffectiveParameters, ParameterRegistry, defineParameter } from "../../config/src/index.js";
import { ENFORCEMENT_PARAMETERS } from "../../enforcement/src/index.js";

/**
 * JUNO's own loop's parameters (spec/architecture.md §5.2; Phase 0 Increment 0.2 item 4; D-485), declared once, with
 * the value each had as a constant before (unchanged), and read only through the effective parameters.
 */

/** D-305: at most this many tasks of JUNO's own loop that have not ended, at once (was `RUNNER_MAX_TASKS`). */
export const OWN_LOOP_MAX_TASKS = defineParameter({
  id: "orchestration.own_loop.max_tasks",
  type: "integer",
  range: { min: 1, max: 256 },
  default: 4,
  unit: "tasks",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "How many tasks JUNO's own loop runs at once; one more waits until one ends.",
});

/** Every parameter this package declares, for the registry of the service that hosts it. */
export const RUNNER_PARAMETERS = Object.freeze([OWN_LOOP_MAX_TASKS]);

/** The runner's parameters and the kernel's it reads, at their declared defaults (its host passed no configuration). */
export function runnerDefaults(): EffectiveParameters {
  return EffectiveParameters.defaults(new ParameterRegistry([...ENFORCEMENT_PARAMETERS, ...RUNNER_PARAMETERS]));
}
