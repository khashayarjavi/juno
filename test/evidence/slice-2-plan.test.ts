import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The Slice 2 plan against the director's rulings and the autopilot's (DECISIONS.md D-275 to D-308), proven on the plan's own text.
 *
 * Review round 3 of PR #75 found a digest statement that D-295 had already corrected elsewhere in the plan (the same
 * mechanism as round 2's). The class is closed here, structurally: every statement of the plan's increments, method and
 * acceptance (§3 to §5) that says what the digest is must name the rulings that decide it, and no line may say the
 * day's parks go in "one digest". A statement written later without its ruling fails this test.
 */

const plan = readFileSync(new URL("../../docs/plans/slice-2-build-plan.md", import.meta.url), "utf8");
const decisions = readFileSync(new URL("../../DECISIONS.md", import.meta.url), "utf8");

/** The plan's text from the heading `## <from>.` up to the heading `## <to>.`. */
function sections(from: number, to: number): string {
  const start = plan.indexOf(`\n## ${String(from)}. `);
  const end = plan.indexOf(`\n## ${String(to)}. `);
  expect(start, `section ${String(from)} exists`).toBeGreaterThan(-1);
  expect(end, `section ${String(to)} exists`).toBeGreaterThan(start);
  return plan.slice(start, end);
}

/** The digest's rulings: what one interruption is and the reserved slot (D-280), its size (D-295), its content (D-288). */
const DIGEST_RULINGS = ["D-280", "D-295", "D-288"];

describe("the Slice 2 plan says what the rulings decided", () => {
  // proves D-295 (and D-280): no statement of an increment, the method or the acceptance describes the digest without
  // the rulings that bound it, so none can promise one digest of any size again
  it("cites the digest's rulings on every line of §3 to §5 that mentions the digest", () => {
    const body = sections(3, 6);
    const lines = body.split("\n").filter((line) => /digest/i.test(line));
    expect(lines.length).toBeGreaterThan(5);
    const uncited = lines.filter((line) => !DIGEST_RULINGS.some((ruling) => line.includes(ruling)));
    expect(uncited).toEqual([]);
  });

  // proves D-295, D-308 (review rounds 3 and 6 of PR #75, the class "a digest statement that promises an item gets in",
  // closed structurally): no line promises that items go in one digest, in the next digest, only or always in a digest,
  // or nowhere else; the digest holds at most its maximum, and everything else waits in the queue, visible at the console
  it("never promises that an item gets into a digest", () => {
    const promises = [/in one digest/i, /one digest,? (?:of|holding) (?:every|all)/i, /\bnext (?:daily )?digest\b/i, /\bonly in (?:the |a )?(?:daily )?digest\b/i, /\bappears? in (?:the |a )?(?:daily )?digest\b/i, /digest[^.]*\bnowhere else\b/i, /\balways in (?:the |a )?digest\b/i];
    const offending = plan.split("\n").filter((line) => promises.some((promise) => promise.test(line)));
    expect(offending).toEqual([]);
  });

  // proves D-276 to D-292: every objection of §6 is marked ruled, with a D-number DECISIONS.md holds
  it("marks every objection ruled, with a recorded D-number", () => {
    const rows = sections(6, 7).split("\n").filter((line) => /^\| S2-\d+ \|/.test(line));
    expect(rows).toHaveLength(17);
    for (const row of rows) {
      const id = /^\| (S2-\d+) \|/.exec(row)?.[1];
      const ruling = /\*\*Ruled \([ab]\)\*\*[^|]*?(D-\d{3})/.exec(row)?.[1] ?? "";
      expect(ruling, `${String(id)} is marked ruled with its D-number`).not.toBe("");
      expect(decisions, `${String(id)} -> ${ruling}`).toContain(`## ${ruling} — ${String(id)}`);
    }
  });

  // proves D-293: no increment is blocked
  it("blocks no increment", () => {
    const blocked = plan.split("\n").filter((line) => line.includes("**Blocked by:**"));
    // Ten increments since D-457 added Increment 10 (restated, D-459).
    expect(blocked).toHaveLength(10);
    for (const line of blocked) expect(line).toMatch(/\*\*Blocked by:\*\* nothing\./);
  });

  // proves D-302 (review rounds 3 and 4 of PR #75, the class "a ruling an increment applies that none of its tests
  // asserts", closed structurally): every ruling an increment names in its "Applies" is named by one of its own tests
  it("tests, in each increment, every ruling that increment applies", () => {
    const body = sections(3, 4);
    const increments = body.split("\n### Increment ").slice(1);
    // Ten increments since D-457 added Increment 10 (restated, D-459).
    expect(increments).toHaveLength(10);
    for (const text of increments) {
      const name = text.split("\n")[0] ?? "";
      const applies = new Set(/\*\*Blocked by:\*\*[^\n]*/.exec(text)?.[0].match(/D-\d{3}/g) ?? []);
      const testStart = text.indexOf("**Tests");
      const tests = testStart === -1 ? "" : text.slice(testStart, text.indexOf("**Done when", testStart));
      const asserted = new Set(tests.match(/D-\d{3}/g) ?? []);
      const untested = [...applies].filter((id) => !asserted.has(id));
      expect(untested, `Increment ${name}`).toEqual([]);
    }
  });

  // proves D-311 (operator ruling, replacing D-309 and D-310; the class "an item leaves the queue for a reason other
  // than a decision, its task's or session's end, or its TTL", closed structurally): every line of the plan that says
  // when an item leaves the queue names D-311, and no line lets a button, a digest or a token remove one
  it("leaves a queue item only for a decision, its task's or session's end, or its TTL", () => {
    const exits = plan.split("\n").filter((line) => /\bleaves? the queue\b|\bleft the queue\b/i.test(line) && !line.startsWith("| S2-"));
    expect(exits.length).toBeGreaterThan(2);
    for (const line of exits) expect(line, line).toMatch(/D-311/);
    const byButton = /leaves? the queue (?:when|once|after) (?:one of )?its (?:buttons?|tokens?)|button[^.;]*\b(?:removes|ends the item|clears)\b(?! nothing)|once (?:it has been )?(?:in|counted in) one sent digest/i;
    expect(plan.split("\n").filter((line) => byButton.test(line))).toEqual([]);
  });

  // proves D-311: the phone has exactly two actions, and "keep parked" changes nothing but the record that it was seen
  it("gives the phone exactly two actions, as D-311 says them", () => {
    const increment5 = sections(3, 4).split("\n### Increment ").find((text) => text.startsWith("5 ")) ?? "";
    expect(increment5).toMatch(/exactly two actions/);
    expect(increment5).toMatch(/"keep parked" records that the operator saw the item and changes nothing else/);
    expect(increment5).toMatch(/"decline" fails the one task its token names, or, for a hook or gateway item, ends that one session's admission/);
    expect(increment5).toMatch(/expires in no other way/);
  });

  // proves CLAUDE.md rule 10: every D-number the plan cites is recorded
  it("cites only D-numbers DECISIONS.md records", () => {
    const cited = new Set(plan.match(/D-\d{3}/g) ?? []);
    const missing = [...cited].filter((id) => !decisions.includes(`## ${id} — `));
    expect(missing).toEqual([]);
  });
});
