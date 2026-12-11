import type { SecretPattern } from "../src/classify-content.js";
import type { ScanTimer } from "../src/content-scan.js";
import { Happening } from "../../../test/support/events.js";

/** A deadline clock the test fires by hand (D-456 item 7): it remembers when each deadline was set. */
export function manualTimer(): {
  readonly timer: ScanTimer;
  readonly pending: () => number;
  readonly set: () => number;
  readonly fireOlderThan: (ms: number) => number;
  readonly oldest: () => number;
  readonly lengths: () => readonly number[];
  readonly fireNewest: () => boolean;
  readonly fireOldest: () => boolean;
  readonly fireAll: () => number;
  /** D-465: resolves once `n` deadlines have been set in all: the event a test waits on, never a clock. */
  readonly whenSet: (n: number) => Promise<void>;
  /** D-465: resolves when the next deadline is set. */
  readonly nextSet: () => Promise<void>;
} {
  const waiting = new Set<{ readonly fire: () => void; readonly at: number }>();
  const lengths: number[] = [];
  let set = 0;
  const sets = new Happening();
  const fire = (entry: { readonly fire: () => void } | undefined): boolean => {
    if (entry === undefined) return false;
    waiting.delete(entry as { readonly fire: () => void; readonly at: number });
    entry.fire();
    return true;
  };
  return {
    lengths: () => [...lengths],
    fireNewest: () => fire([...waiting].at(-1)),
    fireOldest: () => fire([...waiting][0]),
    fireAll: () => {
      const due = [...waiting];
      for (const entry of due) fire(entry);
      return due.length;
    },
    timer: (fire, ms) => {
      lengths.push(ms);
      const entry = { fire, at: Date.now() };
      set += 1;
      waiting.add(entry);
      sets.mark();
      return () => {
        waiting.delete(entry);
      };
    },
    whenSet: (n) => sets.reached(n),
    nextSet: () => sets.next(),
    pending: () => waiting.size,
    set: () => set,
    oldest: () => Math.max(0, ...[...waiting].map((entry) => Date.now() - entry.at)),
    fireOlderThan: (ms) => {
      const due = [...waiting].filter((entry) => Date.now() - entry.at >= ms);
      for (const entry of due) {
        waiting.delete(entry);
        entry.fire();
      }
      return due.length;
    },
  };
}

/** A pattern that backtracks for a very long time on `SLOW_TEXT`: supplied by this test only, never by the shipped list. */
export const SLOW_PATTERN: SecretPattern = { id: "forced_slow", description: "test only: catastrophic backtracking", regex: /^(a+)+$/u };
export const SLOW_TEXT = `${"a".repeat(40)}!`;
