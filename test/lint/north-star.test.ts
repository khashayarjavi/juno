import { describe, expect, it } from "vitest";
import { northStarProblems, selfTestFailures } from "../../tools/check-north-star.mjs";

// proves D-480 and docs/plans/phase-0-reset.md Increment 0.1 item 2: the pull request North Star check passes a
// description with its `Layer:` and `North Star:` lines and rejects one without them.

const check = northStarProblems;
const failures = selfTestFailures;

const GOOD = "## Phase 0, Increment 0.1: Adoption\n\nLayer: L0\nNorth Star: The charter becomes binding in the repository.\n";

describe("the pull request North Star check (D-480)", () => {
  it("decides every self-test case as required", () => {
    expect(failures()).toEqual([]);
  });

  it("passes a description with both lines", () => {
    expect(check(GOOD)).toEqual([]);
  });

  it.each([
    ["no description", null],
    ["no Layer line", GOOD.replace("Layer: L0\n", "")],
    ["no North Star line", GOOD.replace(/North Star:.*\n/, "")],
    ["only the template", "```\n## Phase <n>, Increment <n.m>: <name>\n\nLayer: L<n>[, L<n>...]\nNorth Star: <one sentence: how this moves JUNO toward the mothership>\n```\n"],
  ])("rejects a description with %s", (_label, body) => {
    expect(check(body).length).toBeGreaterThan(0);
  });
});
