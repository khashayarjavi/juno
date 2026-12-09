import { readTrajectory } from "../../journal/src/index.js";
import type { SessionLayer } from "./session-layer.js";

/**
 * Estate budgets (spec §9, §9.1; Slice 2 Increment 7; D-290, D-448). The estate is every task the journal admitted, and
 * its budget is daily, on two axes: currency and tokens (§9: "a currency-only ceiling is escaped by token runaway on a
 * cheap provider"). What the estate has spent on a day is read from the journal's own cost fields, by one function
 * (D-413), so a restarted service and a replay find the same totals.
 */

/** The axes of the estate's budget (§9). */
export const ESTATE_AXES = ["currency", "tokens"] as const;
export type EstateAxis = (typeof ESTATE_AXES)[number];

export type EstateConfig = {
  /** The daily ceiling of currency across every task. */
  readonly currency: number;
  /** The daily ceiling of tokens (in, out and cached) across every task. */
  readonly tokens: number;
  /** §9.1 step 3: recovery halts once this share of the daily budget is committed. Default 0.5. */
  readonly recoveryFraction?: number;
  /** The local time zone's offset from UTC in minutes east, which fixes when a day starts (default: the host's). */
  readonly utcOffsetMinutes?: number;
};

export type EstateSpend = { readonly currency: number; readonly tokens: number };

/** The ledger's reading of a day: what was spent, and the records it could not read (D-448, review round 1 F3). */
export type EstateLedger = { readonly spent: EstateSpend; readonly unreadable: readonly string[] };

export const NO_ESTATE_SPEND: EstateSpend = Object.freeze({ currency: 0, tokens: 0 });

/**
 * §9.1, §6.2 (D-413, D-449): THE one fact whether an automatic restart may lift a park: only the estate's own pause
 * (`estate_budget_exceeded`), which resumes on its own in §9.1's recovery. Every other park (`rejection_limit`,
 * `awaiting_grant`, every reason §6.2 lists) is lifted only by the operator. Recovery's list, its check just before each
 * resumption, and the queue's choice not to enqueue an estate park all ask this, and keep no copy of their own.
 */
export function automaticallyLiftable(reason: unknown): boolean {
  return reason === "estate_budget_exceeded";
}

/** The local day holding `at`: from its midnight to the next, in milliseconds since the epoch. */
export function estateDay(at: number, utcOffsetMinutes: number): { readonly start: number; readonly end: number } {
  const offset = utcOffsetMinutes * 60_000;
  const start = Math.floor((at + offset) / 86_400_000) * 86_400_000 - offset;
  return { start, end: start + 86_400_000 };
}

/** The offset a configuration names, else the host's at `at`. */
export function estateOffset(config: EstateConfig, at: number): number {
  return config.utcOffsetMinutes ?? -new Date(at).getTimezoneOffset();
}

/**
 * THE estate ledger (§9, D-413): what every record the journal admitted spent in the day holding `at`, from each entry's
 * cost fields (tokens in, out and cached; currency), by the entry's journal time. A record that cannot be read is named
 * (`unreadable`): what it spent cannot be known, so the estate reads as exhausted (`estateExhausted`, fail-closed, D-448).
 */
export function estateSpent(layer: SessionLayer, config: EstateConfig, at: number): EstateLedger {
  const day = estateDay(at, estateOffset(config, at));
  let currency = 0;
  let tokens = 0;
  const unreadable: string[] = [];
  for (const record of layer.admittedRecords()) {
    let entries;
    try {
      entries = readTrajectory(layer.root, record);
    } catch {
      unreadable.push(record);
      continue;
    }
    for (const entry of entries) {
      const time = Date.parse(entry.timestamp);
      if (!(time >= day.start && time < day.end)) continue;
      currency += entry.cost.currency;
      tokens += entry.cost.tokens_in + entry.cost.tokens_out + entry.cost.tokens_cached;
    }
  }
  return { spent: { currency, tokens }, unreadable };
}

/**
 * The axes on which the estate is exhausted (§9): spent at or above the ceiling; every axis when a record could not be
 * read (fail-closed: what it spent is unknown).
 */
export function estateExhausted(config: EstateConfig, ledger: EstateLedger): EstateAxis[] {
  if (ledger.unreadable.length > 0) return [...ESTATE_AXES];
  return ESTATE_AXES.filter((axis) => ledger.spent[axis] >= config[axis]);
}

/** What the estate has left today, never below zero; nothing when a record could not be read (fail-closed). */
export function estateRemaining(config: EstateConfig, ledger: EstateLedger): EstateSpend {
  if (ledger.unreadable.length > 0) return { currency: 0, tokens: 0 };
  return { currency: Math.max(0, config.currency - ledger.spent.currency), tokens: Math.max(0, config.tokens - ledger.spent.tokens) };
}
