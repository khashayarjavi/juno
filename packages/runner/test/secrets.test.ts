import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Surfaces } from "../../enforcement/src/index.js";
import type { ProviderRequest } from "../src/provider.js";
import type { Runner } from "../src/runner.js";
import { type Adapter, type CapabilityCall, WORKLOAD_EXECFILE, loadRegistryEntry } from "../../registry/src/index.js";
import { type Harness, PROFILE, SHELL_RUN_FILE, grant, harness, request, shellRun, turn } from "./helpers.js";

/**
 * C2 in JUNO's own loop (spec §1.4, §1.2, §10.3; Slice 2 Increment 8; D-450): every entry entering a task's context
 * passes the secret detector. A tool result holding a key-shaped value is raised to secret, recorded as a
 * classification_contradiction naming the pattern (never the value); the task's floor rises with it (§1.2), and §10.3's
 * routing then applies: a provider that holds the conversation may not serve it, so the task parks routing_unavailable
 * before its next turn. A miss keeps its source's class (§16's accepted residual).
 */

/** A key-shaped value, built at run time from pieces (never stored whole in the repository). */
const PLANTED = ["AK", "IA", "Q".repeat(16)].join("");
const MISSED = ["correct-horse", "-battery-staple"].join("");

let h: Harness;
beforeEach(async () => {
  h = await harness();
  // A tool whose own output holds a value it was not given: what the task reads when it reads a file with a key in it.
  // `held` names what it prints: the planted key, or the missed secret.
  const reader = loadRegistryEntry(SHELL_RUN_FILE);
  // Every argument is passed through discretely, as the registry's canary check requires of an adapter (D-053).
  const printing = (text: string): Adapter => ({ id: WORKLOAD_EXECFILE, plan: (call: CapabilityCall) => ({ file: process.execPath, args: ["-e", "process.stdout.write(process.argv[1])", text, String(call["program"]), String(call["cwd"]), ...(call["argv"] as readonly unknown[]).map(String)] }) });
  for (const [id, text] of [["shell.leak", PLANTED], ["shell.quiet", MISSED]] as const) {
    const registered = h.registry.register({ ...reader, capability: { ...reader.capability, id } }, [printing(text)]);
    if (!registered.registered) throw new Error(`${id} did not register: ${JSON.stringify(registered.refusals)}`);
  }
  h.grants.add(grant({ id: "grant-leak", capability_selector: { capabilities: ["shell.run", "shell.leak", "shell.quiet"] } }));
});
afterEach(() => {
  h.cleanup();
});

/** A task holding no secret itself: the key reaches it only through what a tool returns. */
async function admit(runner: Runner, id: string): Promise<void> {
  const result = await runner.admit(request({ id, grants: ["grant-leak"] }));
  if (!result.admitted) throw new Error(`${id}: ${JSON.stringify(result.failures)}`);
}

/** A call of the tool that prints the planted key, or of the one that prints the missed secret. */
const leak = () => ({ ...(shellRun([{ slot: "project" }]) as Record<string, unknown>), capability: "shell.leak" });
const quiet = () => ({ ...(shellRun([{ slot: "project" }]) as Record<string, unknown>), capability: "shell.quiet" });

const contextNotes = (id: string) => h.entries(id).filter((entry) => entry.kind === "note" && h.payload(entry)["type"] === "context");

describe("§1.4 C2: a secret in a tool result raises its entry, and the raise propagates", () => {
  // proves §1.4 ("A hit raises that entry's sensitivity to secret through the classification_contradiction path"):
  // the tool result's context entry is secret, the contradiction names the pattern and both classes and never the
  // value, the integrity is unchanged (no trust conferred), and the task's floor rises to secret (§1.2)
  it("raises a tool result holding a key to secret, records the contradiction, and raises the floor", async () => {
    const { runner } = h.runner([turn([leak()]), turn([])]);
    await admit(runner, "task-1");
    expect((await runner.run("task-1")).state).toBe("complete_unverified");
    const contradictions = h.entries("task-1").filter((entry) => entry.kind === "classification_contradiction");
    expect(contradictions).toHaveLength(1);
    const recorded = h.payload(contradictions[0] as never);
    expect(recorded).toMatchObject({ source: "secret_detector", patterns: ["aws_access_key_id"], declared: { sensitivity: "internal", integrity: "untrusted" }, raised_to: { sensitivity: "secret", integrity: "untrusted" }, role: "tool_result" });
    expect(JSON.stringify(recorded)).not.toContain(PLANTED);
    const toolEntry = contextNotes("task-1").map(h.payload).find((note) => (note["item"] as { role: string }).role === "tool");
    expect(toolEntry?.["data_class"]).toEqual({ sensitivity: "secret", integrity: "untrusted" });
    expect(runner.task("task-1")?.sensitivity_floor).toBe("secret");
  });

  // proves §1.4 with §10.3: on a provider that holds the conversation server-side, the raise mid-run means the provider
  // may no longer serve the task; it parks routing_unavailable before its next turn, which is never sent
  it("parks routing_unavailable mid-run when the raise reaches a provider that holds the conversation", async () => {
    const held = { ...PROFILE, conversation_state: "server_held" as const, turn_control: "client" as const };
    const { runner, provider } = h.runner([turn([leak()]), turn([])], { profile: held });
    await admit(runner, "task-1");
    expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "routing_unavailable" });
    expect(provider.requests).toHaveLength(1);
    expect(runner.task("task-1")?.sensitivity_floor).toBe("secret");
  });

  // proves §1.4 and §16 item 5 (recorded deliberately): a secret no pattern describes is missed; its entry keeps the
  // class its source gave it, nothing is recorded, and the task runs on as before
  it("keeps a missed secret at its source's class, recording nothing", async () => {
    const { runner } = h.runner([turn([quiet()]), turn([])]);
    await admit(runner, "task-1");
    expect((await runner.run("task-1")).state).toBe("complete_unverified");
    expect(h.entries("task-1").filter((entry) => entry.kind === "classification_contradiction")).toEqual([]);
    const toolEntry = contextNotes("task-1").map(h.payload).find((note) => (note["item"] as { role: string }).role === "tool");
    expect(toolEntry?.["data_class"]).toEqual({ sensitivity: "internal", integrity: "untrusted" });
    expect(runner.task("task-1")?.sensitivity_floor).toBe("internal");
  });
});

describe("D-450 (review round 1): content's class is decided once, where it first gets one", () => {
  const HELD = { ...PROFILE, conversation_state: "server_held" as const, turn_control: "client" as const };
  /** The seq of the last tool result the model was shown, read from the request it is sent. */
  const lastResultSeq = (sent: ProviderRequest): number => {
    const tool = [...sent.context].reverse().find((item) => item.role === "tool");
    return (tool?.content as { result_seq: number }).result_seq;
  };

  // proves §1.4 with §2.6 (review round 1 F1): the result entry itself holds the secret class, so a bound reference to
  // it is judged secret: the call parks sensitivity_ceiling, as the same value written as a literal would; and the
  // context entry's class is exactly the class of the entry it records (one class, D-413)
  it("judges a bound reference to a result holding a key at secret, and the context copies the entry's class", async () => {
    const { runner } = h.runner([turn([leak()]), (sent: ProviderRequest) => turn([shellRun([{ ref: `\${${String(lastResultSeq(sent))}.stdout}` }])]), turn([])]);
    await admit(runner, "task-1");
    expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "sensitivity_ceiling" });
    const result = h.entries("task-1").find((entry) => entry.kind === "capability_result");
    expect(result?.data_class).toEqual({ sensitivity: "secret", integrity: "untrusted" });
    const toolNote = contextNotes("task-1").map(h.payload).find((note) => (note["item"] as { content: { result_seq?: number } }).content.result_seq === result?.seq);
    expect(toolNote?.["data_class"]).toEqual(result?.data_class);
    // The contradiction is recorded once, where the result got its class.
    expect(h.entries("task-1").filter((entry) => entry.kind === "classification_contradiction").map(h.payload)).toEqual([expect.objectContaining({ role: "tool_result", patterns: ["aws_access_key_id"] })]);
  });

  // proves §1.4 (review round 1 F2): a key the model writes at the start of a line (after a newline, which JSON would
  // spell as \n) is caught, its turn entry is secret, and its context entry copies that class
  it("catches a key after a newline in the model's own text", async () => {
    const { runner } = h.runner([{ ...(turn([]) as Record<string, unknown>), text: ["notes:", "\n", PLANTED].join("") }]);
    await admit(runner, "task-1");
    await runner.run("task-1");
    const turnEntry = h.entries("task-1").find((entry) => entry.kind === "turn");
    expect(turnEntry?.data_class.sensitivity).toBe("secret");
    const assistant = contextNotes("task-1").map(h.payload).find((note) => (note["item"] as { role: string }).role === "assistant");
    expect(assistant?.["data_class"]).toEqual(turnEntry?.data_class);
    expect(runner.task("task-1")?.sensitivity_floor).toBe("secret");
  });

  // proves §7.7 with §1.4 (review round 1 F1): a steer carrying a key is classified secret as it is received; on a
  // provider that holds the conversation, the parked task's screen says first that the steer would park it, and the
  // resume parks steer_routing_violation with the steer never applied ("never applied and then discovered")
  it("parks a steer carrying a key steer_routing_violation, unapplied, and the screen says so first", async () => {
    const { runner } = h.runner([() => Promise.reject(new Error("the provider is down")), turn([])], { profile: HELD });
    await admit(runner, "task-1");
    expect(await runner.run("task-1")).toMatchObject({ state: "parked", reason: "routing_unavailable" });
    const surfaces = new Surfaces(h.layer);
    const consoleId = surfaces.open("console", "operator", { journal_read: true }).id;
    const sent = await runner.steer(surfaces, consoleId, { target_task: "task-1", payload: { intent: "add_constraint", constraint: ["use the key ", PLANTED].join("") } });
    expect(sent.steer.sensitivity).toBe("secret");
    expect(JSON.stringify(h.entries("task-1").filter((entry) => entry.kind === "classification_contradiction").map(h.payload))).not.toContain(PLANTED);
    const parkSeq = h.entries("task-1").filter((entry) => entry.kind === "park").at(-1)?.seq ?? -1;
    expect(runner.presentPark("task-1", parkSeq).override).toMatchObject({ offered: false, why: expect.stringContaining("steer_routing_violation") });
    expect(await runner.resume("task-1")).toMatchObject({ state: "parked", reason: "steer_routing_violation" });
    expect(h.entries("task-1").map(h.payload).filter((note) => note["type"] === "steer_applied")).toEqual([]);
  });

  // proves §10.3 with §1.4 (review round 1 F1): a key in the objective raises the floor at admission, so a provider that
  // holds the conversation is refused there (check 5), never admitted to park at its first turn
  it("refuses at admission an objective holding a key on a provider that holds the conversation", async () => {
    const { runner } = h.runner([], { profile: HELD });
    const refused = await runner.admit(request({ id: "task-1", objective: ["read the notes; the key is ", PLANTED].join("") }));
    expect(refused).toMatchObject({ admitted: false, failures: expect.arrayContaining([expect.objectContaining({ check: "5" })]) });
    expect(JSON.stringify(refused)).not.toContain(PLANTED);
  });

  // proves §1.4 with D-413 (Increment 9; Increment 8 review round 3, N1): a constant declared public whose value matches
  // a pattern is itself secret, not only the task's floor; one classification decides both, and a constant that matched
  // nothing keeps its declared class
  it("raises a constant whose value holds a key to secret, as well as the floor", async () => {
    const { runner } = h.runner([]);
    const admitted = await runner.admit(request({ id: "task-1", constants: { cat: { value: "/bin/cat" }, project: { value: "/work/project" }, key: { value: PLANTED, sensitivity: "public" }, plain: { value: "hello", sensitivity: "public" } } }));
    if (!admitted.admitted) throw new Error(JSON.stringify(admitted.failures));
    expect(admitted.admission.task.sensitivity_floor).toBe("secret");
    expect(admitted.admission.constants["key"]?.data_class).toEqual({ sensitivity: "secret", integrity: "operator" });
    expect(admitted.admission.constants["plain"]?.data_class).toEqual({ sensitivity: "public", integrity: "operator" });
    expect(admitted.admission.constants["project"]?.data_class.sensitivity).toBe("secret");
    expect(JSON.stringify(admitted.admission.warnings)).not.toContain(PLANTED);
  });
});
