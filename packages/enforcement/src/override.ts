import { Justification, NEVER_OVERRIDABLE, type Surface } from "../../contracts/src/index.js";
import { quoted } from "../../journal/src/index.js";

/**
 * When an Override is offered for a park (spec §8.2, §8.3, §6.2; D-283, D-306; Slice 2 Increment 3). One rule, used by
 * every presentation and by everything that accepts an Override: what is not offered is refused wherever it arrives.
 */

/**
 * What clears a park that no Override clears (operator ruling D-334): a grant, a new session (or task), or nothing the
 * operator decides on a screen. `remedy` says it in full.
 */
export type RemedyKind = "grant" | "new_session" | "none";

export type OverrideOffer =
  | { readonly offered: true }
  | { readonly offered: false; readonly why: string; readonly remedy: string; readonly remedy_kind: RemedyKind };

/** Whether the one asking can apply an Override at all: it holds the task, live, and can resume it (D-326, D-334). */
export type OverrideHolder =
  | {
      readonly applies: true;
      /**
       * What would stop the task before its next model call once resumed, if anything (D-344). An Override whose waiver
       * is for that next call is then not offered: its waiver could never reach the call.
       */
      readonly blocked_before_next_call?: { readonly why: string; readonly remedy: string; readonly remedy_kind: RemedyKind } | null;
    }
  | {
      readonly applies: false;
      readonly why: string;
      readonly remedy: string;
      /**
       * D-382: the task can never run again (`neverRunsAgain`). The screen says so first, ahead of anything the park
       * itself says, with the only true remedy and no other.
       */
      readonly never_runs_again?: true;
    };

const NEVER: ReadonlySet<string> = new Set(NEVER_OVERRIDABLE);

/** The `why` of a presentation asked for an entry that is not a park. */
export const NO_PARK = "no park at that entry";

const REMEDY: Readonly<Record<(typeof NEVER_OVERRIDABLE)[number], { readonly text: string; readonly kind: RemedyKind }>> = {
  integrity_floor: { text: "start a new session (or task) that uses a typed capability with the value in a data field, or passes it as a bound reference (§8.3)", kind: "new_session" },
  adapter_quarantined: { text: "nothing on this screen: repair the adapter, or route the capability to a conforming provider, outside JUNO's decisions (§8.3)", kind: "none" },
  steer_routing_violation: { text: "nothing on this screen: re-route the task to a provider that may hold this sensitivity, or withdraw the steer (§8.3)", kind: "none" },
};

function field(payload: unknown, name: string): unknown {
  return typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>)[name] : undefined;
}

/**
 * The facts a runner holds about one park (operator ruling D-341), and the one place they become whether it can apply
 * an Override. Every condition under which the runner could not apply one is here, so its screen and its apply path
 * decide from the same answer: the runner refuses nothing outside the shared decision.
 */
export type RunnerFacts = {
  readonly record: string;
  readonly park_seq: number;
  /** The runner holds the task in memory. */
  readonly held: boolean;
  /** The task's journal verifies now, and no earlier failure to verify was recorded. */
  readonly verifies: boolean;
  /**
   * D-203, D-372: why the task's session is stopped for good (`anchor_unavailable`: its journal head could not be copied
   * off the machine, §3.4.1), or null. A task stopped for good never runs again: it is never resumed and never overridden.
   */
  readonly stopped_for_good: string | null;
  /** The task's TTL has run out (§6.4). */
  readonly ttl_expired: boolean;
  /** D-387: the state the task has ended in, or null. */
  readonly ended: string | null;
  /** The task is parked, on this very entry. */
  readonly parked_here: boolean;
  /** Another task the runner is running now, or null. */
  readonly other_running: string | null;
  /** What would stop the task before its next model call once resumed (the runner's own checks, D-344), or null. */
  readonly blocked_before_next_call: { readonly why: string; readonly remedy: string; readonly remedy_kind: RemedyKind } | null;
};

/** D-382: the facts that decide whether a task can ever run again, wherever they are read from. */
export type RunAgainFacts = {
  /** The task's journal verifies now, and no earlier failure to verify was recorded (§3.4.5, D-056). */
  readonly verifies: boolean;
  /** Why its session is stopped for good (D-203), or null. */
  readonly stopped_for_good: string | null;
  /** Its time limit has run out (§6.4). */
  readonly ttl_expired: boolean;
  /** D-387: the state the task has ended in (failed, verified, accepted, aborted, complete_unverified), or null. */
  readonly ended: string | null;
  /**
   * D-387: the record is a Claude Code (hook) or gateway session, never resumed by anyone: what is true of it then is
   * that every later call of it is denied.
   */
  readonly mediated?: boolean;
};

/** D-387: the only true remedy for a hook or gateway session that can never run again. */
export const SESSION_NEVER_RUNS_AGAIN_REMEDY = "none: every later call of this session is denied; start a new session";

/** D-387: the task states a task never leaves to run again. */
export const ENDED_TASK_STATES: ReadonlySet<string> = new Set(["failed", "verified", "accepted", "aborted", "complete_unverified"]);

/** D-382: the only true remedy for a task that can never run again: there is none. */
export const NEVER_RUNS_AGAIN_REMEDY = "none: the task fails on its next resume";

/** D-382, D-387: why a task can never run again, its one true remedy, and whether it must still fail or has ended. */
export type NeverRunsAgain = {
  /** The reason it fails with (`fails`), or the state it ended in (`ended`). */
  readonly reason: string;
  readonly why: string;
  /** The only true remedy (D-382): none. */
  readonly remedy: string;
  /** `fails`: the task has not ended, and fails at its next step (the write gate and every run path act on it). `ended`: it already has. */
  readonly kind: "fails" | "ended";
};

/**
 * D-382 (operator ruling), D-387: THE predicate of whether a task can ever run again. Null when it can; else why not,
 * with the only true remedy. Every reason is here, in one order: a journal that does not verify, a stop for good, an
 * expired time limit (the task fails at its next step), and a state the task has ended in (any later reason is added
 * here). The runner's write gate and every run path act on a task that must fail; every screen reads every reason.
 */
export function neverRunsAgain(facts: RunAgainFacts): NeverRunsAgain | null {
  const found = ownLoopNeverRunsAgain(facts);
  return found === null || facts.mediated !== true ? found : { ...found, remedy: SESSION_NEVER_RUNS_AGAIN_REMEDY };
}

function ownLoopNeverRunsAgain(facts: RunAgainFacts): NeverRunsAgain | null {
  if (!facts.verifies) return { reason: "journal_unverifiable", why: "the task's journal does not verify, so it never runs again: it is never resumed and never overridden (§3.4.5, D-056)", remedy: NEVER_RUNS_AGAIN_REMEDY, kind: "fails" };
  if (facts.stopped_for_good !== null) return { reason: facts.stopped_for_good, why: stoppedForGoodWhy(facts.stopped_for_good), remedy: NEVER_RUNS_AGAIN_REMEDY, kind: "fails" };
  if (facts.ttl_expired) return { reason: "ttl_expired", why: "the task's TTL has expired, so it never runs again: it is never resumed and never overridden (§6.4)", remedy: NEVER_RUNS_AGAIN_REMEDY, kind: "fails" };
  if (facts.ended !== null) {
    const remedy = facts.ended === "complete_unverified" ? "none on this park: the task completed unverified, and only its principal's acceptance closes it" : "none: the task has ended; start a new task for anything left to do";
    return { reason: facts.ended, why: `the task has ended (${facts.ended}), so it never runs again: this park is never resumed and never overridden`, remedy, kind: "ended" };
  }
  return null;
}

/** D-382: the holder a screen shows for a task that can never run again, whoever would otherwise hold it. */
export function neverRunsAgainHolder(never: NeverRunsAgain): OverrideHolder {
  return { applies: false, why: never.why, remedy: never.remedy, never_runs_again: true };
}

/** D-203, D-372: why a task stopped for good is never resumed or overridden, in the operator's words. */
export function stoppedForGoodWhy(reason: string): string {
  const cause = reason === "anchor_unavailable" ? "its journal head could not be copied off the machine (§3.4.1)" : `its session stopped (${JSON.stringify(reason)})`;
  return `the task is stopped for good: ${cause}, so it never runs again: it is never resumed and never overridden (D-203)`;
}

export function runnerHolder(facts: RunnerFacts): OverrideHolder {
  // D-382: a task that can never run again is said so first, whatever else is true of it.
  const never = neverRunsAgain(facts);
  if (never !== null) return neverRunsAgainHolder(never);
  if (!facts.held) return { applies: false, why: `this runner has not loaded task ${JSON.stringify(facts.record)}: it holds in memory only the tasks it admitted or resumed since it started, and overrides only those`, remedy: "nothing on this screen: a task is loaded from the journal when it is resumed" };
  if (!facts.parked_here) return { applies: false, why: `task ${facts.record} is not parked on entry ${String(facts.park_seq)}`, remedy: "nothing on this screen: present the park it is parked on now" };
  if (facts.other_running !== null) return { applies: false, why: `task ${facts.other_running} is running; this runner runs one task at a time, so nothing would apply the Override now`, remedy: "nothing now: present the park again once that task stops" };
  return { applies: true, blocked_before_next_call: facts.blocked_before_next_call };
}

/**
 * The presentation of a park whose record does not verify (D-341): nothing of it is shown, and its Override section,
 * built by the one decision from the runner's facts, says it cannot be overridden and why.
 */
export function unverifiedPresentation(record: string, parkSeq: number, holder: OverrideHolder, hash: (text: string) => string): ParkPresentation {
  const offer: OverrideOffer = holder.applies ? { offered: false, why: NO_PARK, remedy: "nothing: there is no park to decide", remedy_kind: "none" } : { offered: false, why: holder.why, remedy: holder.remedy, remedy_kind: "none" };
  return { record, park_seq: parkSeq, reason: null, effect: null, admission: null, mark: "[DOES NOT VERIFY]", override: overrideSection(offer, () => ({ claims: [], accountability: "" }), hash) };
}

/**
 * Exactly what an Override of a scope or sensitivity park waives (D-339): the violations its park recorded (each
 * argument, the resolved path it reached, the grant and that grant's scope), or the aggregate its park recorded and the
 * ceiling it exceeded. The presentation shows it, the risk statement names every item of it, and the runner's waiver is
 * built from it alone, so what is waived is what was shown.
 */
export type Waives =
  | { readonly kind: "scope_violation"; readonly violations: readonly { readonly grant: string; readonly scope: unknown; readonly argument: string; readonly path: string }[] }
  | { readonly kind: "sensitivity_ceiling"; readonly aggregate: string; readonly ceiling: string };

const SENSITIVITY: ReadonlySet<string> = new Set(["public", "internal", "confidential", "secret"]);

/** What a scope or sensitivity park's waiver would clear, read from the park alone; null when it records nothing it could. */
export function parkWaives(park: unknown): Waives | null {
  const reason = field(park, "reason");
  const detail = field(park, "detail");
  const pick = (name: string): unknown => field(park, name) ?? field(detail, name);
  if (reason === "scope_violation") {
    const grants = pick("grants");
    if (!Array.isArray(grants) || grants.length === 0) return null;
    const violations: { grant: string; scope: unknown; argument: string; path: string }[] = [];
    for (const g of grants) {
      const outside = field(g, "outside");
      if (typeof field(g, "grant") !== "string" || !Array.isArray(outside) || outside.length === 0) return null;
      for (const v of outside) {
        if (typeof field(v, "argument") !== "string" || typeof field(v, "path") !== "string" || field(v, "unresolved") !== undefined) return null;
        violations.push({ grant: field(g, "grant") as string, scope: field(g, "scope") ?? null, argument: field(v, "argument") as string, path: field(v, "path") as string });
      }
    }
    return { kind: "scope_violation", violations };
  }
  if (reason === "sensitivity_ceiling") {
    const aggregate = pick("aggregate");
    const ceiling = pick("ceiling");
    const limits = pick("grants");
    if (typeof aggregate !== "string" || typeof ceiling !== "string" || !SENSITIVITY.has(aggregate) || !SENSITIVITY.has(ceiling)) return null;
    if (Array.isArray(limits) && limits.length > 0) return null;
    return { kind: "sensitivity_ceiling", aggregate, ceiling };
  }
  return null;
}

/**
 * THE decision whether an Override is offered for the park whose payload is `park`, in a record of `mode`, by `holder`
 * (operator ruling D-334). It is the only one: the boundary accepts or refuses an Override with it (`acceptOverride`),
 * and every presentation builds its Override section from it (`overrideSection`), so a screen shows Override text if
 * and only if an Override would be accepted.
 *   - Never for a park the operator cannot evaluate (§8.3).
 *   - Never for a hook or gateway park: the call is already denied, and its remedy is a grant (D-306).
 *   - Never for a scope violation caused by an untrusted value: its remedy is a grant (§8.2 A2).
 *   - Never for a sensitivity park a grant's own limit caused (D-330).
 *   - Never for a park its writer recorded as not overridable, or one whose reason JUNO does not recognise.
 *   - Never where the one asking holds no task an Override could resume (D-326).
 */
export function overrideOffer(park: unknown, mode: "hook" | "gateway" | "own_loop" | null, holder: OverrideHolder): OverrideOffer {
  const no = (why: string, remedy: string, remedy_kind: RemedyKind): OverrideOffer => ({ offered: false, why, remedy, remedy_kind });
  // D-382: a task that can never run again is said so first, ahead of anything the park itself says, with the only true
  // remedy and no other.
  if (!holder.applies && holder.never_runs_again === true) return no(holder.why, holder.remedy, "none");
  const reason = field(park, "reason");
  if (typeof reason !== "string") return no("the park names no reason JUNO recognises", "nothing: no decision on a screen clears it", "none");
  if (NEVER.has(reason)) {
    const remedy = REMEDY[reason as (typeof NEVER_OVERRIDABLE)[number]];
    return no(`${reason} is never overridden: the consequence of proceeding cannot be observed (§8.3)`, remedy.text, remedy.kind);
  }
  if (mode === "hook" || mode === "gateway") return no("the call was already denied; nothing is pending to override (D-306)", "issue a grant; the model's next call is judged against it", "grant");
  if (mode !== "own_loop") return no("the park's record has no admission JUNO can read", "nothing: no decision on a screen clears it", "none");
  // D-350: a park made by a call already judged with an Override's waiver offers no further Override: one Override
  // clears one check, once (§8.2), so a call that fails a second check can never proceed by Override.
  const waivedBefore = field(park, "waived") ?? field(field(park, "detail"), "waived");
  if (Array.isArray(waivedBefore) && waivedBefore.length > 0) {
    return no(`this call was already judged with ${waivedBefore.map(String).join(", ")} waived by an Override, and parked on another check; one Override clears one check, once (§8.2), so no second one is offered for it (D-350)`, "issue a grant that covers what was waived, then resume: the call is judged afresh, and an Override of the one remaining check may then be offered", "grant");
  }
  const untrusted = field(park, "untrusted") ?? field(field(park, "detail"), "untrusted");
  if (reason === "scope_violation" && (field(park, "remedy") === "grant" || untrusted === true || (Array.isArray(untrusted) && untrusted.length > 0))) {
    return no("a scope violation caused by an untrusted value is not overridden (§8.2 A2)", "issue or widen a grant covering it, then resume", "grant");
  }
  // D-330: a sensitivity park a grant's own limit caused is cleared by a grant, never an Override (D-046): no Override
  // passes a signed grant's bound.
  const limits = field(park, "grants") ?? field(field(park, "detail"), "grants");
  if (reason === "sensitivity_ceiling" && Array.isArray(limits) && limits.length > 0) {
    return no("this sensitivity park was caused by a grant's own limit, which an Override never passes (D-046)", "issue a grant whose sensitivity bound covers this input, then resume", "grant");
  }
  // D-347 (operator ruling): no Override waives a check for a park the verifier's own call made (the criterion's command,
  // the protected-path listing, the pin hashing; at baseline or check). The verifier is JUNO's own check, and waiving it
  // would weaken what makes a closure verified. In JUNO's own loop a waiving Override is offered only for the executing
  // model's call, which the park must name.
  if ((reason === "scope_violation" || reason === "sensitivity_ceiling") && field(park, "call_point") !== "executing") {
    const point = field(park, "call_point");
    return no(typeof point === "string" ? `this park was made by JUNO's verifier's own call (${point}), which checks the task's closure; no Override waives JUNO's own check (D-347)` : "this park does not name the executing model's call, and only that call's check is ever waived (D-347)", "issue a grant that covers the verifier's call, or correct the criterion, then resume", "grant");
  }
  // D-338, D-339: a scope or sensitivity Override waives exactly what its park recorded, and that is what is shown. A
  // park that does not record it in full (a path that did not resolve, a violation with no grant, no aggregate or
  // ceiling) offers no Override: nothing could be shown that the waiver would clear.
  if ((reason === "scope_violation" || reason === "sensitivity_ceiling") && parkWaives(park) === null) {
    return reason === "scope_violation"
      ? no("a scope violation whose recorded paths did not all resolve, or that records no violation, is never waived (D-329, D-338)", "issue or widen a grant covering it, then resume", "grant")
      : no("this sensitivity park does not record the sensitivity and the ceiling an Override would waive (D-339)", "issue a grant, or remedy the read, then resume", "grant");
  }
  if (field(park, "overridable") !== true) return no("the park was recorded as not overridable", "nothing: remedy its cause, then resume", "none");
  if (!holder.applies) return no(holder.why, holder.remedy, "none");
  // D-344, D-354 (operator ruling): where the task, once resumed, would stop before its next model turn (its grants, its
  // routing, its budget), no Override is offered, whatever it waives: it would only lead back to a park.
  const blocked = holder.blocked_before_next_call ?? null;
  if (blocked !== null) return no(blocked.why, blocked.remedy, blocked.remedy_kind);
  return { offered: true };
}

/**
 * D-353 (operator ruling, amending D-283): no admission check is overridable in Slice 2; §5.3's Override is deferred, not
 * rejected. An admission Override sent through any surface is refused with this decision, and the refusal journalled.
 */
export const ADMISSION_OVERRIDE_REFUSED: { readonly accepted: false; readonly why: string } = {
  accepted: false,
  why: "no admission check is overridable in Slice 2 (D-353): §5.3's whole-filesystem scope is refused at admission; remedy: narrow the task's scope",
};

/**
 * The claims a risk statement is made of (D-351). Each says one thing an applied Override does, or one fact about the
 * parked call, and only what is guaranteed; the differential test (D-342, D-348) checks each claim of every Override it
 * applies against what then happened, through a checker typed over this list, so a claim added without a checker fails
 * to compile, and a claim that does not hold fails the test.
 */
export const CLAIMS = ["resumes", "waives_next_exact_call", "waived_items", "model_decides", "nothing_waived", "parked_call_not_made", "effect"] as const;
export type ClaimId = (typeof CLAIMS)[number];
export type Claim = { readonly id: ClaimId; readonly text: string };

/** The risk statement a section stores: its claims' words, in order (D-351). */
export function statementOf(claims: readonly Claim[]): string {
  return claims.map((claim) => claim.text).join(" ");
}

/**
 * The Override section of any presentation (operator ruling D-334), built from the one decision alone. Its risk
 * statement, its responsibility line and its override code exist if and only if an Override is offered: `words` is
 * called only then. Otherwise the section says the park cannot be overridden, why, and its remedy.
 */
export type OverrideSection =
  | {
      readonly offered: true;
      /** The structured risk statement an Override stores verbatim (§8.2), and its hash, which an Override must name. */
      readonly risk_statement: string;
      readonly risk_hash: string;
      /** The claims the statement is made of, each checked against the outcome by the differential test (D-351). */
      readonly claims: readonly Claim[];
      /** The responsibility line (§11.1 accountability framing). */
      readonly accountability: string;
      /** Exactly what the Override waives (D-339); null when it waives nothing and only resumes the task. */
      readonly waives: Waives | null;
      /** The choices, none pre-selected (§11.1): an Override must be typed with a justification. */
      readonly choices: readonly string[];
    }
  | {
      readonly offered: false;
      readonly statement: string;
      readonly why: string;
      readonly remedy: string;
      readonly remedy_kind: RemedyKind;
      readonly choices: readonly string[];
    };

export function overrideSection(offer: OverrideOffer, words: () => { readonly claims: readonly Claim[]; readonly accountability: string; readonly waives?: Waives | null }, hash: (text: string) => string, subject = "This park"): OverrideSection {
  if (!offer.offered) {
    return { offered: false, statement: `${subject} cannot be overridden.`, why: offer.why, remedy: offer.remedy, remedy_kind: offer.remedy_kind, choices: ["leave it as it is", `remedy (${offer.remedy_kind === "new_session" ? "a new session" : offer.remedy_kind === "grant" ? "a grant" : "nothing on this screen"}): ${offer.remedy}`] };
  }
  const { claims, accountability, waives } = words();
  const risk_statement = statementOf(claims);
  return { offered: true, risk_statement, risk_hash: hash(risk_statement), claims, accountability, waives: waives ?? null, choices: ["override <justification> (typed; nothing is pre-selected)", "leave it as it is"] };
}

/**
 * The boundary's acceptance of an Override (operator ruling D-334; §8.2, D-277): from the principal's open console
 * only; only where the section offers one; naming the hash of the risk statement that section shows; with a
 * justification that is not blank. It reads nothing but the section the screen was built from, so what a screen offers
 * and what is accepted cannot differ.
 */
export function acceptOverride(section: OverrideSection, surface: Surface | null, request: { readonly risk_hash: string; readonly justification: string }): { readonly accepted: true; readonly risk_disclosed: string; readonly justification: string } | { readonly accepted: false; readonly why: string } {
  // D-342: what the screen says comes first, so a refusal of a park the screen shows as not overridable is always the
  // screen's own reason and remedy, word for word; only then is the request itself judged.
  if (!section.offered) return { accepted: false, why: refusalOf(section) };
  if (surface === null) return { accepted: false, why: "no open surface sent it" };
  if (surface.kind !== "console") return { accepted: false, why: `a ${surface.kind} surface makes no decision; only the principal's console does (D-277)` };
  if (request.risk_hash !== section.risk_hash) return { accepted: false, why: "the risk statement it names is not the one this presentation shows now (§8.2)" };
  const justification = Justification.safeParse(request.justification);
  if (!justification.success) return { accepted: false, why: "a justification is mandatory free text; an empty or blank one is refused (§8.2)" };
  return { accepted: true, risk_disclosed: section.risk_statement, justification: justification.data };
}

/** What an Override waives, item by item, as a screen lists it (D-339). */
function waivesLines(waives: Waives | null): string[] {
  if (waives === null) return [];
  if (waives.kind === "sensitivity_ceiling") return [`waives: the capability's sensitivity ceiling ${quoted(waives.ceiling)}, for data up to ${quoted(waives.aggregate)}`];
  return waives.violations.map((v) => `waives: ${quoted(v.argument)} reaching ${quoted(v.path)}, outside grant ${quoted(v.grant)} (scope ${quoted(v.scope)})`);
}

/** The refusal of an Override a section does not offer: its reason and its remedy, as the screen shows them (D-342). */
export function refusalOf(section: Extract<OverrideSection, { offered: false }>): string {
  return `${section.why}; remedy: ${section.remedy}`;
}

/** The lines every screen prints for an Override section (D-334): the only renderer of one. */
export function overrideLines(section: OverrideSection): string[] {
  return section.offered
    ? [section.accountability, `risk: ${section.risk_statement}`, ...waivesLines(section.waives), `risk hash: ${section.risk_hash}`, `choices (none pre-selected): ${section.choices.join(" | ")}`]
    : [section.statement, `why: ${section.why}`, `choices: ${section.choices.join(" | ")}`];
}

/** One argument as a presentation shows it (§11.1): its value quoted, its provenance, and where it came from. */
export type PresentedArgument = {
  readonly argument: string;
  /** The value exactly as the call held it; the console prints it as quoted, escaped data (§11.2). */
  readonly value: unknown;
  readonly class: string;
  readonly integrity: string;
  /** The value's sensitivity, as the call recorded it (§11.1: which value a sensitivity park is about). */
  readonly sensitivity: string;
  /** A bound value: the journal entry it came from (A3). A synthesized one: the possible sources (V6-8). A constant: its slot. */
  readonly source: { readonly entry: number } | { readonly possible_sources: readonly { readonly seq: number; readonly kind: string }[] } | { readonly constant: string } | { readonly unknown: true };
};

/** The presentation of one park (spec §11.1, §11.2; Slice 2 Increment 3): facts and provenance, no summary, no persuasion. */
export type ParkPresentation = {
  readonly record: string;
  readonly park_seq: number;
  readonly reason: string | null;
  /** The effect the call would have, or null when the park names no call. */
  readonly effect: { readonly capability: string; readonly side_effect: string; readonly irreversible: boolean; readonly call_seq: number; readonly arguments: readonly PresentedArgument[] } | null;
  /** What admission decided (§11.1): the task's grants, TTL and budget, as admitted. */
  readonly admission: { readonly grants: readonly string[]; readonly ttl_ms: number | null; readonly budget: unknown } | null;
  /** The side-effect class, as a mark the console shows first, so prompts differ visibly by class (§11.1). */
  readonly mark: string;
  /** Built from the one decision (D-334): risk statement, responsibility line and code only when an Override is offered. */
  readonly override: OverrideSection;
};

/** A record's entry as the presentation reads it. */
export type PresentationEntry = { readonly entry: { readonly seq: number; readonly kind: string; readonly data_class: { readonly sensitivity: string; readonly integrity: string } }; readonly payload: unknown };

/**
 * Builds the presentation of the park at `parkSeq` from its record's entries (§11.1, A3, V6-8). `sideEffect` gives a
 * capability's declared side effect (null when unknown, shown as irreversible: JUNO cannot tell). Nothing in it is a
 * summary or an argument for approving (§11.2); every value the model wrote is carried as data.
 */
export function presentPark(record: string, entries: readonly PresentationEntry[], parkSeq: number, mode: "hook" | "gateway" | "own_loop" | null, holder: OverrideHolder, sideEffect: (capability: string) => string | null, hash: (text: string) => string): ParkPresentation {
  const at = entries.find(({ entry }) => entry.seq === parkSeq && entry.kind === "park");
  const park = at?.payload;
  const reason = typeof field(park, "reason") === "string" ? (field(park, "reason") as string) : null;
  const offer: OverrideOffer = at === undefined ? { offered: false, why: NO_PARK, remedy: "nothing: there is no park to decide", remedy_kind: "none" } : overrideOffer(park, mode, holder);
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
        return { argument: String(field(arg, "argument")), value: field(arg, "value"), class: kind, integrity: String(field(arg, "integrity")), sensitivity: typeof field(arg, "sensitivity") === "string" ? (field(arg, "sensitivity") as string) : "unknown", source };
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
  // waived, and the call runs only if its cause has cleared by then. D-334: these words exist only when an Override is
  // offered. D-336: every name and value the model wrote is quoted by the one helper.
  const words = (): { claims: Claim[]; accountability: string; waives: Waives | null } => {
    // D-339: what is waived is read from the park once, shown in full here, and is what the runner's waiver holds.
    const cleared = effect === null ? null : parkWaives(park);
    const callNamed = effect === null ? "" : `${quoted(effect.capability)} (call entry ${String(effect.call_seq)}), with ${effect.arguments.map((a) => `${quoted(a.argument)} = ${quoted(a.value)}`).join(", ") || "no arguments"}`;
    // D-351: only what is guaranteed. The Override resumes the task; the model, not the Override, decides the next call.
    const claims: Claim[] = [{ id: "resumes", text: `Overriding ${reason ?? "this park"} (park entry ${String(parkSeq)} of task ${quoted(record)}) resumes the task.` }];
    if (cleared !== null) {
      claims.push({ id: "waives_next_exact_call", text: `It waives this one check, once, for the task's next call if that call is exactly the parked call: ${callNamed}.` });
      claims.push({
        id: "waived_items",
        text: cleared.kind === "scope_violation"
          ? `It waives the scope check for exactly these values outside their grant's scope: ${cleared.violations.map((v) => `${quoted(v.argument)} reaches ${quoted(v.path)}, outside grant ${quoted(v.grant)} (its scope: ${quoted(v.scope)})`).join("; ")}.`
          : `It waives the capability's sensitivity ceiling, ${quoted(cleared.ceiling)}, for this call reading data up to ${quoted(cleared.aggregate)}; a call reading anything more sensitive is judged in full.`,
      });
      claims.push({ id: "model_decides", text: "The model decides that next call; any other call, or this one again later, is judged in full, and every other check still applies to the next call, so it may park on one of them." });
    } else {
      claims.push({ id: "nothing_waived", text: "No check is waived." });
      if (effect !== null) claims.push({ id: "parked_call_not_made", text: `The Override does not make the parked call, ${callNamed}; the model decides the task's next call, and any call it makes is judged in full.` });
    }
    if (effect !== null) claims.push({ id: "effect", text: `The parked call's effect, if it is ever allowed, is ${effect.irreversible ? `${effect.side_effect === "unknown" ? "one JUNO cannot tell" : "irreversible"}: it cannot be undone` : effect.side_effect}.` });
    return {
      claims,
      waives: cleared,
      accountability: cleared !== null
        ? "By overriding you take responsibility for the task's next call proceeding past this check, if it is exactly the parked call; your justification and this risk statement are journalled verbatim."
        : "By overriding you take responsibility for resuming this task with nothing waived; your justification and this risk statement are journalled verbatim.",
    };
  };
  return { record, park_seq: parkSeq, reason, effect, admission, mark, override: overrideSection(offer, words, hash) };
}

