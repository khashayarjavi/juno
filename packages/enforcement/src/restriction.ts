/**
 * What the operator's plugins may answer about a tool call, and THE way it joins the kernel's own answer (layer L1;
 * architecture §5.4, the monotonic rule; Phase 2 Increment 2.5 item 3). A plugin's answer can only make a call stricter:
 * nothing else reads one, and no answer of a plugin's holds an argument, a grant, a budget or a parameter.
 */

/** The outcomes of a call, from the least strict to the strictest. */
const STRICTNESS = ["proceed", "park", "reject"] as const;
export type CallOutcome = (typeof STRICTNESS)[number];

/** THE combining function (D-413): the stricter of two answers about one call. */
export function stricter(one: CallOutcome, other: CallOutcome): CallOutcome {
  return STRICTNESS.indexOf(one) >= STRICTNESS.indexOf(other) ? one : other;
}

/** A plugin's answer to one call: which plugin, and what the call is refused or held with, in plain words. */
export type Restriction = { readonly outcome: CallOutcome; readonly plugin: string; readonly says: string };

/** The strictest of several plugins' answers, the first of them in the plugins' order; null when none was asked. */
export function strictest(answers: readonly Restriction[]): Restriction | null {
  return answers.reduce<Restriction | null>((held, next) => (held !== null && stricter(held.outcome, next.outcome) === held.outcome ? held : next), null);
}
