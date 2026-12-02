import { z } from "zod";
import { Ref, Timestamp } from "./common.js";
import { SurfaceId } from "./surface.js";

/**
 * Override (spec §8.1; Slice 2 Increment 3). Per invocation only: one check, once (§8.2). The justification is
 * mandatory free text; the risk statement shown is stored verbatim; it enters the trajectory as an `override` entry.
 */

/** §8.3: parks the operator can never override, because the consequence of proceeding cannot be observed. */
export const NEVER_OVERRIDABLE = ["integrity_floor", "adapter_quarantined", "steer_routing_violation"] as const;

/** D-283: the one admission check an Override may clear, §5.3's whole-filesystem scope. */
export const OVERRIDABLE_ADMISSION_CHECKS = ["5.3"] as const;

export const OverrideTarget = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("park"), record: Ref, park_seq: z.int().min(0) }),
  z.strictObject({ kind: z.literal("admission"), task_id: Ref, check: z.enum(OVERRIDABLE_ADMISSION_CHECKS) }),
]);
export type OverrideTarget = z.infer<typeof OverrideTarget>;

/** A justification is free text with something in it: never empty or only whitespace (§8.2). */
export const Justification = z
  .string()
  .max(4000)
  .refine((text) => text.trim().length > 0, "a justification is mandatory free text; an empty or blank one is refused (§8.2)");

export const Override = z.strictObject({
  id: Ref,
  target: OverrideTarget,
  /** The park reason, or the admission check, being cleared. */
  overridden_check: z.string().min(1).max(64),
  principal: Ref,
  justification: Justification,
  /** The structured risk statement shown, stored verbatim (§8.2). */
  risk_disclosed: z.string().min(1),
  acknowledged_at: Timestamp,
  /** The console surface the decision came from (D-277). */
  surface: SurfaceId,
});
export type Override = z.infer<typeof Override>;
