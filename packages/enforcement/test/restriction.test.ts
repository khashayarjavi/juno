import { describe, expect, it } from "vitest";
import { type CallOutcome, strictest, stricter } from "../src/index.js";

/** Phase 2 Increment 2.5 item 3: THE combining function. The boundary's use of it is in packages/mediated/test/plugins.test.ts. */
const ORDER: readonly CallOutcome[] = ["proceed", "park", "reject"];

describe("Increment 2.5 item 3: the stricter answer wins", () => {
  // proves item 3, over every pair: the answer is never less strict than either, and is one of the two
  it.each(ORDER.flatMap((one) => ORDER.map((other) => [one, other] as const)))("%s and %s", (one, other) => {
    const both = stricter(one, other);
    expect(ORDER.indexOf(both)).toBe(Math.max(ORDER.indexOf(one), ORDER.indexOf(other)));
    expect(stricter(other, one)).toBe(both);
  });

  it("keeps the strictest of several, the first of equals, and nothing of none", () => {
    const said = (outcome: CallOutcome, plugin: string) => ({ outcome, plugin, says: plugin });
    expect(strictest([])).toBeNull();
    expect(strictest([said("proceed", "a"), said("reject", "b"), said("park", "c"), said("reject", "d")])?.plugin).toBe("b");
    expect(strictest([said("park", "a"), said("park", "b")])?.plugin).toBe("a");
  });
});
