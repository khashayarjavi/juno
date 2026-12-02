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
  const untrusted = field(park, "untrusted") ?? field(field(park, "detail"), "untrusted");
  if (reason === "scope_violation" && (field(park, "remedy") === "grant" || untrusted === true || (Array.isArray(untrusted) && untrusted.length > 0))) {
    return { offered: false, why: "a scope violation caused by an untrusted value is not overridden (§8.2 A2)", remedy: "issue or widen a grant covering it, then resume" };
  }
  // D-330: a sensitivity park a grant's own limit caused is cleared by a grant, never an Override (D-046): no Override
  // passes a signed grant's bound.
  const limits = field(park, "grants") ?? field(field(park, "detail"), "grants");
  if (reason === "sensitivity_ceiling" && Array.isArray(limits) && limits.length > 0) {
    return { offered: false, why: "this sensitivity park was caused by a grant's own limit, which an Override never passes (D-046)", remedy: "issue a grant whose sensitivity bound covers this input, then resume" };
  }
  if (field(park, "overridable") !== true) return { offered: false, why: "the park was recorded as not overridable", remedy: "remedy its cause, then resume" };
  return { offered: true };
}

/** D-283: an Override clears only §5.3's whole-filesystem admission check; every other admission check is not overridable. */
export function admissionOverrideOffer(check: string): OverrideOffer {
  return check === "5.3" ? { offered: true } : { offered: false, why: `admission check ${check} is not overridable (D-283)`, remedy: "change the task or its grants and admit it again" };
}

/** One argument as a presentation shows it (§11.1): its value quoted, its provenance, and where it came from. */
export type PresentedArgument = {
  readonly argument: string;
  /** The value exactly as the call held it; the console prints it as quoted, escaped data (§11.2). */
  readonly value: unknown;
  readonly class: string;
  readonly integrity: string;
  /** A bound value: the journal entry it came from (A3). A synthesized one: the possible sources (V6-8). A constant: its slot. */
  readonly source: { readonly entry: number } | { readonly possible_sources: readonly { readonly seq: number; readonly kind: string }[] } | { readonly constant: string } | { readonly unknown: true };
};

/** The presentation of one park (spec §11.1, §11.2; Slice 2 Increment 3): facts and provenance, no summary, no persuasion. */
export type ParkPresentation = {
  readonly record: string;
  readonly park_seq: number;
  readonly reason: string | null;
  readonly offer: OverrideOffer;
  /** The effect the call would have, or null when the park names no call. */
  readonly effect: { readonly capability: string; readonly side_effect: string; readonly irreversible: boolean; readonly call_seq: number; readonly arguments: readonly PresentedArgument[] } | null;
  /** What admission decided (§11.1): the task's grants, TTL and budget, as admitted. */
  readonly admission: { readonly grants: readonly string[]; readonly ttl_ms: number | null; readonly budget: unknown } | null;
  /** The side-effect class, as a mark the console shows first, so prompts differ visibly by class (§11.1). */
  readonly mark: string;
  readonly accountability: string;
  /** The structured risk statement an Override stores verbatim (§8.2), and its hash, which an Override must name. */
  readonly risk_statement: string;
  readonly risk_hash: string;
  /** The choices, none pre-selected (§11.1): an Override must be typed with a justification. */
  readonly choices: readonly string[];
};

/** A record's entry as the presentation reads it. */
export type PresentationEntry = { readonly entry: { readonly seq: number; readonly kind: string; readonly data_class: { readonly sensitivity: string; readonly integrity: string } }; readonly payload: unknown };

/**
 * Builds the presentation of the park at `parkSeq` from its record's entries (§11.1, A3, V6-8). `sideEffect` gives a
 * capability's declared side effect (null when unknown, shown as irreversible: JUNO cannot tell). Nothing in it is a
 * summary or an argument for approving (§11.2); every value the model wrote is carried as data.
 */
export function presentPark(record: string, entries: readonly PresentationEntry[], parkSeq: number, mode: "hook" | "gateway" | "own_loop" | null, sideEffect: (capability: string) => string | null, hash: (text: string) => string): ParkPresentation {
  const at = entries.find(({ entry }) => entry.seq === parkSeq && entry.kind === "park");
  const park = at?.payload;
  const reason = typeof field(park, "reason") === "string" ? (field(park, "reason") as string) : null;
  const offer = at === undefined ? { offered: false as const, why: "no park at that entry", remedy: "none" } : overrideOffer(park, mode);
  const callSeq = field(park, "call_seq");
  const call = typeof callSeq === "number" ? entries.find(({ entry }) => entry.seq === callSeq && entry.kind === "capability_call") : undefined;
  // V6-8: the untrusted entries since the last operator input before the call, as possible sources of a synthesized value.
  const before = call === undefined ? [] : entries.filter(({ entry }) => entry.seq < call.entry.seq);
  // D-332: the last operator *input* is the task's admission or an operator-integrity steer, never another kind of entry
  // journalled at operator integrity (an Override's entry, say), so no untrusted entry since that input is left out.
  const lastOperator = [...before].reverse().find(({ entry, payload }) => entry.data_class.integrity === "operator" && (entry.kind === "steer" || (entry.kind === "note" && field(payload, "type") === "admission")))?.entry.seq ?? -1;
  const possible = before.filter(({ entry }) => entry.seq > lastOperator && entry.data_class.integrity === "untrusted").map(({ entry }) => ({ seq: entry.seq, kind: entry.kind }));
  let effect: ParkPresentation["effect"] = null;
  if (call !== undefined) {
    const capability = String(field(call.payload, "capability"));
    const declared = sideEffect(capability);
    const args = Array.isArray(field(call.payload, "arguments")) ? (field(call.payload, "arguments") as unknown[]) : [];
    effect = {
      capability,
      side_effect: declared ?? "unknown",
      irreversible: declared === null || declared === "irreversible",
      call_seq: call.entry.seq,
      arguments: args.map((arg): PresentedArgument => {
        const origin = field(arg, "origin");
        const kind = String(field(arg, "class"));
        const source: PresentedArgument["source"] = field(origin, "class") === "bound" && typeof field(origin, "bound_to") === "number"
          ? { entry: field(origin, "bound_to") as number }
          : field(origin, "class") === "constant" ? { constant: String(field(origin, "slot")) }
          : kind === "synthesized" ? { possible_sources: possible } : { unknown: true };
        return { argument: String(field(arg, "argument")), value: field(arg, "value"), class: kind, integrity: String(field(arg, "integrity")), source };
      }),
    };
  }
  const admitted = entries.find(({ entry, payload }) => entry.kind === "note" && field(payload, "type") === "admission" && field(payload, "outcome") === "admitted")?.payload;
  const task = field(admitted, "task");
  const ttl = field(task, "ttl");
  const admission = admitted === undefined ? null : { grants: Array.isArray(field(task, "grants")) ? (field(task, "grants") as unknown[]).map(String) : [], ttl_ms: typeof ttl === "number" ? ttl : null, budget: field(task, "budget") ?? null };
  const mark = effect === null ? "[NO CALL NAMED]" : effect.irreversible ? "[IRREVERSIBLE]" : `[${effect.side_effect.toUpperCase()}]`;
  // D-326, D-332: what the Override does depends on the reason, and the statement says exactly that. Only a scope or
  // sensitivity park's check is waived, once, for the call shown; for every other reason the task resumes, nothing is
  // waived, and the call runs only if its cause has cleared by then.
  const waives = effect !== null && (reason === "scope_violation" || reason === "sensitivity_ceiling");
  const callNamed = effect === null ? "" : `${effect.capability} (call entry ${String(effect.call_seq)}), with ${effect.arguments.map((a) => `${a.argument} = ${JSON.stringify(a.value)}`).join(", ") || "no arguments"}`;
  const effectLine = effect === null ? "" : effect.irreversible ? `Its effect is ${effect.side_effect === "unknown" ? "one JUNO cannot tell" : "irreversible"}: it cannot be undone.` : `Its effect is ${effect.side_effect}.`;
  const risk_statement = (waives
    ? [
        `Overriding ${String(reason)} (park entry ${String(parkSeq)} of task ${JSON.stringify(record)}) lets ${callNamed} run once, with this one check waived.`,
        effectLine,
        "The check stays in force for every other call; this Override clears it once, for this call only.",
      ]
    : [
        `Overriding ${reason ?? "this park"} (park entry ${String(parkSeq)} of task ${JSON.stringify(record)}) resumes the task; no check is waived.`,
        effect === null ? "" : `The parked call, ${callNamed}, runs only if its cause has cleared by then; otherwise the task parks again.`,
        effectLine,
      ]).filter((line) => line !== "").join(" ");
  return {
    record,
    park_seq: parkSeq,
    reason,
    offer,
    effect,
    admission,
    mark,
    accountability: waives
      ? "By overriding you take responsibility for this one call proceeding despite the check; your justification and this risk statement are journalled verbatim."
      : "By overriding you take responsibility for resuming this task with nothing waived; your justification and this risk statement are journalled verbatim.",
    risk_statement,
    risk_hash: hash(risk_statement),
    choices: offer.offered ? ["override <justification> (typed; nothing is pre-selected)", "leave it parked"] : ["leave it parked", `remedy: ${offer.remedy}`],
  };
}
