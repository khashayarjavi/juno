import { z } from "zod";
import { Ref, Timestamp } from "./common.js";
import { type DataClass, Integrity, Sensitivity, maxSensitivity, minIntegrity } from "./lattice.js";

/**
 * Surface (spec §3.6, the stub contract; §7.5). Only JUNO creates a surface, lowers its floor or raises its
 * `sensitivity_max`; both are monotonic within the surface's life and reset only by a new surface.
 *
 * Slice 2 rulings (DECISIONS.md): a surface is the principal's alone, never shared, and lives until it is closed, until
 * the service stops, or for 24 hours, whichever comes first; its `journal_read` ends with it (D-278, O10). The phone is
 * not a composing surface and its floor is `untrusted` from creation (D-279): its kind is `phone`, it has no
 * `journal_read`, and it composes nothing (D-296).
 */

export const SURFACE_KINDS = ["chat_session", "clean_compose", "console", "terminal", "phone"] as const;
export const SurfaceKind = z.enum(SURFACE_KINDS);
export type SurfaceKind = z.infer<typeof SurfaceKind>;

/** D-278: the longest a surface lives. */
export const SURFACE_MAX_LIFE_MS = 24 * 60 * 60 * 1000;

/** The surface ids JUNO issues: `surface-` and 32 lower-case hex digits. */
export const SurfaceId = z.string().regex(/^surface-[0-9a-f]{32}$/, "must be a surface id JUNO issued");
export type SurfaceId = z.infer<typeof SurfaceId>;

export const Surface = z.strictObject({
  id: SurfaceId,
  /** Whose surface this is (§3.6). */
  principal: Ref,
  kind: SurfaceKind,
  /** Initialised `operator` (§7.5); `untrusted` for a phone (D-279, D-296). Monotonic non-increasing. */
  integrity_floor: Integrity,
  /** Initialised `public` (§7.5). Monotonic non-decreasing: the highest sensitivity read into this surface. */
  sensitivity_max: Sensitivity,
  /** Whether this surface may read trajectories through the §3.4.1 interface. */
  journal_read: z.boolean(),
  opened_at: Timestamp,
  /** D-278: `opened_at` plus at most 24 hours. */
  expires_at: Timestamp,
});
export type Surface = z.infer<typeof Surface>;

/** §7.5: what a new composing surface starts at; a phone, which composes nothing, starts at `untrusted` (D-279, D-296). */
export function initialFloor(kind: SurfaceKind): Integrity {
  return kind === "phone" ? "untrusted" : "operator";
}

/**
 * §7.5: the surface after `material` of class `read` is read into it. The floor can only fall (to the read's
 * integrity, the join's min) and `sensitivity_max` can only rise (the join's max); nothing else changes.
 */
export function afterRead(surface: Surface, read: DataClass): Surface {
  return {
    ...surface,
    integrity_floor: minIntegrity(surface.integrity_floor, read.integrity),
    sensitivity_max: maxSensitivity(surface.sensitivity_max, read.sensitivity),
  };
}

/** The class a steer composed on this surface carries before its payload is joined in (§3.6, §7.5). */
export function surfaceClass(surface: Surface): DataClass {
  return { sensitivity: surface.sensitivity_max, integrity: surface.integrity_floor };
}

/** The park reasons of §6.2, exactly. A park reason a view shows is one of these or is not shown (D-298). */
export const PARK_REASONS = [
  "awaiting_grant",
  "awaiting_classification",
  "routing_unavailable",
  "integrity_floor",
  "scope_violation",
  "rejection_limit",
  "sensitivity_ceiling",
  "adapter_quarantined",
  "resource_deadlock",
  "resource_starved",
  "budget_exceeded",
  "estate_budget_exceeded",
  "gate_unmet",
  "steer_conflict",
  "steer_routing_violation",
  "steer_undeliverable",
] as const;
export const ParkReason = z.enum(PARK_REASONS);
export type ParkReason = z.infer<typeof ParkReason>;

/**
 * The name of the §3.4.1 read interface. It is not a Capability and cannot appear in any Grant: every capability id
 * and every record selector whose first segment is `juno` is refused where it is parsed, so this name, and any other of
 * JUNO's own, can never be written into a capability or a grant (D-299).
 */
export const JOURNAL_READ_INTERFACE = "juno.journal.read";

/** The reserved first segment of JUNO's own names (D-299). */
export const RESERVED_NAME_SEGMENT = "juno";
