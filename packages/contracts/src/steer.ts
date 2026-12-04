import { z } from "zod";
import { Ref, Timestamp } from "./common.js";
import { type Integrity, Integrity as IntegritySchema, Sensitivity, compareIntegrity } from "./lattice.js";
import { SurfaceId } from "./surface.js";

/**
 * Steer (spec §7; Slice 2 Increment 4): an instruction crossing into an already-running, already-authorized task. Never
 * text appended to a transcript: a structured object, authorized separately from the target's grants, that may narrow
 * the task's authority and never widen it (§7.4), with the integrity and sensitivity of the surface it was composed on
 * (§7.5, §7.7).
 */

export const STEER_INTENTS = ["amend_objective", "add_constraint", "narrow_authority", "redirect", "abort"] as const;
export const SteerIntent = z.enum(STEER_INTENTS);
export type SteerIntent = z.infer<typeof SteerIntent>;

export const STEER_TIMINGS = ["checkpoint", "next_turn"] as const;
export const SteerTiming = z.enum(STEER_TIMINGS);
export type SteerTiming = z.infer<typeof SteerTiming>;

/** §7.3: the timing each intent takes unless the steer names another. */
export const STEER_TIMING_DEFAULTS: Readonly<Record<SteerIntent, SteerTiming>> = {
  amend_objective: "checkpoint",
  redirect: "checkpoint",
  add_constraint: "next_turn",
  narrow_authority: "next_turn",
  abort: "next_turn",
};

/** §7.4 rule 3: the lowest integrity a steer of each intent may carry. */
export const STEER_MIN_INTEGRITY: Readonly<Record<SteerIntent, Integrity>> = {
  amend_objective: "operator",
  redirect: "operator",
  abort: "operator",
  add_constraint: "untrusted",
  narrow_authority: "untrusted",
};

/** Whether a steer of `intent` may carry `integrity` (§7.4 rule 3). */
export function steerIntegrityAllows(intent: SteerIntent, integrity: Integrity): boolean {
  return compareIntegrity(integrity, STEER_MIN_INTEGRITY[intent]) >= 0;
}

const Text = z.string().min(1).max(4000);

/**
 * Each intent's payload (§7.1 "structured"). Narrowing names only what the task holds to remove (D-357): a steer can
 * never add a grant, a capability or a path (§7.4 rule 2).
 */
export const SteerPayload = z.discriminatedUnion("intent", [
  z.strictObject({ intent: z.literal("amend_objective"), objective: Text }),
  z.strictObject({ intent: z.literal("redirect"), objective: Text }),
  z.strictObject({ intent: z.literal("add_constraint"), constraint: Text }),
  z.strictObject({ intent: z.literal("narrow_authority"), remove_grants: z.array(Ref).min(1).max(64) }),
  z.strictObject({ intent: z.literal("abort"), reason: Text }),
]);
export type SteerPayload = z.infer<typeof SteerPayload>;

/** What a surface sends: the target, the payload, and optionally a timing and the payload's own sensitivity. */
export const SteerRequest = z.strictObject({
  target_task: Ref,
  payload: SteerPayload,
  timing: SteerTiming.optional(),
  /** The sensitivity of what the payload says, if more than `public`; joined with the surface's (§7.1). */
  payload_sensitivity: Sensitivity.optional(),
});
export type SteerRequest = z.infer<typeof SteerRequest>;

/** §7.1: the steer as it enters the target's trajectory. */
export const Steer = z.strictObject({
  id: Ref,
  target_task: Ref,
  principal: Ref,
  intent: SteerIntent,
  payload: SteerPayload,
  /** Inherited from the composing surface's floor (§7.5). */
  integrity: IntegritySchema,
  /** The composing surface's `sensitivity_max` joined with the payload's (§7.1, §7.7). */
  sensitivity: Sensitivity,
  timing: SteerTiming,
  issued_at: Timestamp,
  /** The surface it was composed on (§7.5, D-277). */
  surface: SurfaceId,
});
export type Steer = z.infer<typeof Steer>;
