import { describe, expect, it } from "vitest";
import { NEVER_OVERRIDABLE, Override, PARK_REASONS } from "../../contracts/src/index.js";
import { admissionOverrideOffer, overrideOffer } from "../src/index.js";

/** Slice 2 Increment 3: when an Override is offered (spec §8.2, §8.3, §6.2; D-283, D-306) and what one must hold (§8.1). */

describe("§8.3, §8.2, D-306: when an Override is offered", () => {
  // proves §8.3: a park the operator cannot evaluate is never overridden, in any mode, whatever its payload says
  it("never offers one for integrity_floor, adapter_quarantined or steer_routing_violation", () => {
    for (const reason of NEVER_OVERRIDABLE) for (const mode of ["own_loop", "hook", "gateway", null] as const) {
      expect(overrideOffer({ reason, overridable: true }, mode), `${reason} ${String(mode)}`).toMatchObject({ offered: false, why: expect.stringContaining("§8.3") });
    }
  });

  // proves D-306: a hook or gateway park has no Override anywhere; its remedy is a grant
  it("never offers one for a hook or gateway park", () => {
    for (const mode of ["hook", "gateway"] as const) expect(overrideOffer({ reason: "budget_exceeded", overridable: true }, mode)).toMatchObject({ offered: false, remedy: expect.stringContaining("grant") });
  });

  // proves §8.2 A2: an untrusted scope violation offers no Override and names the grant remedy; an operator-integrity one
  // is overridable
  it("offers none for an untrusted scope violation, and one for an operator-integrity one", () => {
    expect(overrideOffer({ reason: "scope_violation", overridable: false, remedy: "grant" }, "own_loop")).toMatchObject({ offered: false, why: expect.stringContaining("§8.2 A2"), remedy: expect.stringContaining("grant") });
    expect(overrideOffer({ reason: "scope_violation", overridable: true, untrusted: ["/work/x"] }, "own_loop")).toMatchObject({ offered: false });
    expect(overrideOffer({ reason: "scope_violation", overridable: true, untrusted: [] }, "own_loop")).toEqual({ offered: true });
  });

  // proves §6.2: every other §6.2 reason is overridable in JUNO's own loop when its park was recorded so; a park recorded
  // not overridable, one with no recognised reason, or one in a record with no readable admission, is not
  it("offers one for every other §6.2 reason recorded overridable, and none otherwise", () => {
    for (const reason of PARK_REASONS.filter((r) => !(NEVER_OVERRIDABLE as readonly string[]).includes(r))) {
      expect(overrideOffer({ reason, overridable: true }, "own_loop"), reason).toEqual({ offered: true });
      expect(overrideOffer({ reason, overridable: false }, "own_loop"), reason).toMatchObject({ offered: false });
      expect(overrideOffer({ reason, overridable: true }, null), reason).toMatchObject({ offered: false });
    }
    expect(overrideOffer({ reason: 7, overridable: true }, "own_loop")).toMatchObject({ offered: false });
    expect(overrideOffer(null, "own_loop")).toMatchObject({ offered: false });
  });

  // proves §5.3, D-283: of the admission checks, only §5.3's whole-filesystem scope is overridable
  it("offers an admission Override only for §5.3", () => {
    expect(admissionOverrideOffer("5.3")).toEqual({ offered: true });
    for (const check of ["3.2", "5.4.6", "D-136", "9"]) expect(admissionOverrideOffer(check)).toMatchObject({ offered: false, why: expect.stringContaining("D-283") });
  });
});

describe("§8.1, §8.2: an Override's record", () => {
  const base = { id: "override-1", target: { kind: "park", record: "task-a", park_seq: 4 }, overridden_check: "budget_exceeded", principal: "operator", risk_disclosed: "risk", acknowledged_at: "2026-12-02T10:00:00Z", surface: `surface-${"a".repeat(32)}` };

  // proves §8.2: the justification is mandatory free text; an empty or blank one is refused
  it("refuses an empty or blank justification", () => {
    for (const justification of ["", " ", "\n\t "]) expect(Override.safeParse({ ...base, justification }).success, JSON.stringify(justification)).toBe(false);
    expect(Override.safeParse({ ...base, justification: "the grant is being reissued; this one write is expected" }).success).toBe(true);
  });

  // proves D-283: an Override targets a park, or the §5.3 admission check, and nothing else
  it("targets a park or §5.3 only", () => {
    expect(Override.safeParse({ ...base, justification: "x", target: { kind: "admission", task_id: "task-a", check: "5.3" } }).success).toBe(true);
    expect(Override.safeParse({ ...base, justification: "x", target: { kind: "admission", task_id: "task-a", check: "3.2" } }).success).toBe(false);
    expect(Override.safeParse({ ...base, justification: "x", target: { kind: "grant", id: "g" } }).success).toBe(false);
  });
});
