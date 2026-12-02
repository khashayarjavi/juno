import { NEVER_OVERRIDABLE } from "../../contracts/src/index.js";

/**
 * When an Override is offered for a park (spec §8.2, §8.3, §6.2; D-283, D-306; Slice 2 Increment 3). One rule, used by
 * every presentation and by everything that accepts an Override: what is not offered is refused wherever it arrives.
 */

export type OverrideOffer =
  | { readonly offered: true }
  | { readonly offered: false; readonly why: string; readonly remedy: string };

const NEVER: ReadonlySet<string> = new Set(NEVER_OVERRIDABLE);

const REMEDY: Readonly<Record<(typeof NEVER_OVERRIDABLE)[number], string>> = {
  integrity_floor: "use a typed capability with the value in a data field, or pass it as a bound reference (§8.3)",
  adapter_quarantined: "repair the adapter, or route the capability to a conforming provider (§8.3)",
  steer_routing_violation: "re-route the task to a provider that may hold this sensitivity and resume, or withdraw the steer (§8.3)",
};

function field(payload: unknown, name: string): unknown {
  return typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>)[name] : undefined;
}

/**
 * Whether an Override is offered for the park whose payload is `park`, in a record of `mode`.
 *   - Never for a park the operator cannot evaluate (§8.3).
 *   - Never for a hook or gateway park: the call is already denied, and its remedy is a grant (D-306).
 *   - Never for a scope violation caused by an untrusted value: its remedy is a grant (§8.2 A2).
 *   - Never for a park its writer recorded as not overridable, or one whose reason JUNO does not recognise.
 */
export function overrideOffer(park: unknown, mode: "hook" | "gateway" | "own_loop" | null): OverrideOffer {
  const reason = field(park, "reason");
  if (typeof reason !== "string") return { offered: false, why: "the park names no reason JUNO recognises", remedy: "none: it is not overridden" };
  if (NEVER.has(reason)) return { offered: false, why: `${reason} is never overridden: the consequence of proceeding cannot be observed (§8.3)`, remedy: REMEDY[reason as (typeof NEVER_OVERRIDABLE)[number]] };
  if (mode === "hook" || mode === "gateway") return { offered: false, why: "the call was already denied; nothing is pending to override (D-306)", remedy: "issue a grant; the model's next call is judged against it" };
  if (mode !== "own_loop") return { offered: false, why: "the park's record has no admission JUNO can read", remedy: "none: it is not overridden" };
  if (reason === "scope_violation" && (field(park, "remedy") === "grant" || field(park, "untrusted") === true || (Array.isArray(field(park, "untrusted")) && (field(park, "untrusted") as unknown[]).length > 0))) {
    return { offered: false, why: "a scope violation caused by an untrusted value is not overridden (§8.2 A2)", remedy: "issue or widen a grant covering it, then resume" };
  }
  if (field(park, "overridable") !== true) return { offered: false, why: "the park was recorded as not overridable", remedy: "remedy its cause, then resume" };
  return { offered: true };
}

/** D-283: an Override clears only §5.3's whole-filesystem admission check; every other admission check is not overridable. */
export function admissionOverrideOffer(check: string): OverrideOffer {
  return check === "5.3" ? { offered: true } : { offered: false, why: `admission check ${check} is not overridable (D-283)`, remedy: "change the task or its grants and admit it again" };
}
