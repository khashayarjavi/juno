import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Runner } from "../src/runner.js";
import { type Harness, PROFILE, harness, request, shellRun, turn } from "./helpers.js";

/**
 * C2 in JUNO's own loop (spec §1.4, §1.2, §10.3; Slice 2 Increment 8; D-450): every entry entering a task's context
 * passes the secret detector. A tool result holding a key-shaped value is raised to secret, recorded as a
 * classification_contradiction naming the pattern (never the value); the task's floor rises with it (§1.2), and §10.3's
 * routing then applies: a provider that holds the conversation may not serve it, so the task parks routing_unavailable
 * before its next turn. A miss keeps its source's class (§16's accepted residual).
 */

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(() => {
  h.cleanup();
});

/** A key-shaped value, built at run time from pieces (never stored whole in the repository). */
const PLANTED = ["AK", "IA", "Q".repeat(16)].join("");
const MISSED = ["correct-horse", "-battery-staple"].join("");

/** The stand-in echoes each argument it is given as `read:<argument>`: the result carries the constant's value. */
function admit(runner: Runner, id: string, value: string): void {
  const result = runner.admit(request({ id, constants: { cat: { value: "/usr/bin/cat" }, project: { value: "/work/project" }, held: { value } } }));
  if (!result.admitted) throw new Error(`${id}: ${JSON.stringify(result.failures)}`);
}

const contextNotes = (id: string) => h.entries(id).filter((entry) => entry.kind === "note" && h.payload(entry)["type"] === "context");

describe("§1.4 C2: a secret in a tool result raises its entry, and the raise propagates", () => {
  // proves §1.4 ("A hit raises that entry's sensitivity to secret through the classification_contradiction path"):
  // the tool result's context entry is secret, the contradiction names the pattern and both classes and never the
  // value, the integrity is unchanged (no trust conferred), and the task's floor rises to secret (§1.2)
  it("raises a tool result holding a key to secret, records the contradiction, and raises the floor", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "held" }])]), turn([])]);
    admit(runner, "task-1", PLANTED);
    expect((await runner.run("task-1")).state).toBe("complete_unverified");
    const contradictions = h.entries("task-1").filter((entry) => entry.kind === "classification_contradiction");
    expect(contradictions).toHaveLength(1);
    const recorded = h.payload(contradictions[0] as never);
    expect(recorded).toMatchObject({ source: "secret_detector", patterns: ["aws_access_key_id"], declared: { sensitivity: "internal", integrity: "untrusted" }, raised_to: { sensitivity: "secret", integrity: "untrusted" }, role: "tool" });
    expect(JSON.stringify(recorded)).not.toContain(PLANTED);
    const toolEntry = contextNotes("task-1").map(h.payload).find((note) => (note["item"] as { role: string }).role === "tool");
    expect(toolEntry?.["data_class"]).toEqual({ sensitivity: "secret", integrity: "untrusted" });
    expect(runner.task("task-1")?.sensitivity_floor).toBe("secret");
  });

  // proves §1.4 with §10.3: on a provider that holds the conversation server-side, the raise mid-run means the provider
  // may no longer serve the task; it parks routing_unavailable before its next turn, which is never sent
  it("parks routing_unavailable mid-run when the raise reaches a provider that holds the conversation", async () => {
    const held = { ...PROFILE, conversation_state: "server_held" as const, turn_control: "client" as const };
    const { runner, provider } = h.runner([turn([shellRun([{ slot: "held" }])]), turn([])], { profile: held });
    admit(runner, "task-1", PLANTED);
    expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "routing_unavailable" });
    expect(provider.requests).toHaveLength(1);
    expect(runner.task("task-1")?.sensitivity_floor).toBe("secret");
  });

  // proves §1.4 and §16 item 5 (recorded deliberately): a secret no pattern describes is missed; its entry keeps the
  // class its source gave it, nothing is recorded, and the task runs on as before
  it("keeps a missed secret at its source's class, recording nothing", async () => {
    const { runner } = h.runner([turn([shellRun([{ slot: "held" }])]), turn([])]);
    admit(runner, "task-1", MISSED);
    expect((await runner.run("task-1")).state).toBe("complete_unverified");
    expect(h.entries("task-1").filter((entry) => entry.kind === "classification_contradiction")).toEqual([]);
    const toolEntry = contextNotes("task-1").map(h.payload).find((note) => (note["item"] as { role: string }).role === "tool");
    expect(toolEntry?.["data_class"]).toEqual({ sensitivity: "internal", integrity: "untrusted" });
    expect(runner.task("task-1")?.sensitivity_floor).toBe("internal");
  });
});
