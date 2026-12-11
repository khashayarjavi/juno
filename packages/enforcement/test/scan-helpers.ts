import type { SecretPattern } from "../src/classify-content.js";
import type { ScanTimer } from "../src/content-scan.js";

/** A deadline clock the test fires by hand (D-456 item 7): it remembers when each deadline was set. */
export function manualTimer(): { readonly timer: ScanTimer; readonly pending: () => number; readonly set: () => number; readonly fireOlderThan: (ms: number) => number; readonly oldest: () => number } {
  const waiting = new Set<{ readonly fire: () => void; readonly at: number }>();
  let set = 0;
  return {
    timer: (fire) => {
      const entry = { fire, at: Date.now() };
      set += 1;
      waiting.add(entry);
      return () => {
        waiting.delete(entry);
      };
    },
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
