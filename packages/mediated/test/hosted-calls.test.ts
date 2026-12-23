import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { HostedCalls, sameCall, settledInput, unclearPath } from "../src/index.js";

/**
 * Phase 2 Increment 2.9 item 1 (D-659): the guest hook, in a conversation JUNO itself is running. Every call is judged
 * once, by the engine's own judgement; and naming a hosted conversation gains a Claude Code started by hand nothing.
 */

const RUN = "run-1";
const CONVERSATION = "conversation-1";
const CWD = resolve("/work/app");
const call = (id: string, tool: string, input: unknown, session = CONVERSATION): Record<string, unknown> => ({ session_id: session, hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: id, cwd: CWD });

/** A hosted conversation whose judge allows everything but `denied`, and counts how often it is asked. */
function hosted(denied: string | null = null) {
  const calls = new HostedCalls();
  const judged: Readonly<Record<string, unknown>>[] = [];
  const conversation = calls.host(RUN, CONVERSATION, (input) => {
    judged.push(input);
    return Promise.resolve(denied === null ? { decision: "none" } : { decision: "deny", reason: denied });
  });
  return { calls, conversation, judged, ask: (input: Record<string, unknown>) => calls.answer("PreToolUse", input) };
}
const denies = (reason: RegExp): unknown => ({ decision: "deny", reason: expect.stringMatching(reason) as unknown });

describe("Increment 2.9 item 1: the guest hook in JUNO's own conversations (D-659)", () => {
  // proves item 1 "judged once, by that session's own rules": the guest's question is answered by the engine's judgement,
  // whether it is asked before or after the engine read the call
  it("answers with the engine's own judgement, asked before or after the engine saw the call", async () => {
    const { conversation, judged, ask } = hosted();
    const early = ask(call("t1", "Read", { file_path: resolve("/work/app/a") }));
    expect(judged).toEqual([]);
    conversation.seen({ id: "t1", tool: "Read", input: { file_path: resolve("/work/app/a") } });
    expect(await early).toEqual({ decision: "none" });
    conversation.seen({ id: "t2", tool: "Read", input: { file_path: "/work/app/b" } });
    expect(await ask(call("t2", "Read", { file_path: "/work/app/b" }))).toEqual({ decision: "none" });
    expect(judged.map(({ tool_use_id: id }) => id)).toEqual(["t1", "t2"]);
  });

  // proves item 1: the engine's denial reaches the program in the engine's own words
  it("denies with the engine's reason", async () => {
    const { conversation, ask } = hosted("the grant does not allow it");
    conversation.seen({ id: "t1", tool: "Read", input: {} });
    expect(await ask(call("t1", "Read", {}))).toEqual({ decision: "deny", reason: "the grant does not allow it" });
  });

  // proves D-659 (read from Claude Code 2.1.356): a call whose input Claude Code settles is asked about twice, the second
  // time with a whole path; both are the same call
  it("takes the settled input for the same call, once", async () => {
    const { conversation, ask } = hosted();
    conversation.seen({ id: "t1", tool: "Read", input: { file_path: "a", limit: "3" } });
    expect(await ask(call("t1", "Read", { file_path: "a", limit: "3" }))).toEqual({ decision: "none" });
    expect(await ask(call("t1", "Read", { file_path: resolve("/work/app/a"), limit: 3 }))).toEqual({ decision: "none" });
    expect(await ask(call("t1", "Read", { file_path: resolve("/work/app/a"), limit: 3 }))).toEqual(denies(/already answered/));
    expect(settledInput({ file_path: "../b", limit: "3", command: "./x" }, CWD)).toEqual({ file_path: resolve("/work/b"), limit: 3, command: "./x" });
    expect(sameCall({ file_path: "a" }, { file_path: resolve("/work/other/a") }, CWD)).toBe(false);
  });

  // proves the attack fails (item 1): a Claude Code started by hand with a hosted conversation's id asks for a call the
  // engine never saw; it is never judged as the session's, and it is denied once the run ends, and after it
  it("never answers a call the hosted program did not make, and denies it when the run ends", async () => {
    const { conversation, judged, ask } = hosted();
    const attack = ask(call("by-hand", "Bash", { command: "npm test" }));
    conversation.seen({ id: "t1", tool: "Read", input: {} });
    expect(await ask(call("t1", "Read", {}))).toEqual({ decision: "none" });
    conversation.end();
    expect(await attack).toEqual(denies(/never asked for this call/));
    expect(judged).toHaveLength(1);
    // After the run the id is no hosted one: it is judged as any guest's, which JUNO has not admitted.
    expect(ask(call("by-hand-2", "Bash", { command: "npm test" }))).toBeNull();
  });

  // proves the attack fails with a stolen call id too: another tool, another input, or the same call a second time
  it("denies a call that borrows the id of one the hosted program made", async () => {
    const { conversation, judged, ask } = hosted();
    conversation.seen({ id: "t1", tool: "Read", input: { file_path: resolve("/work/app/a") } });
    expect(await ask(call("t1", "Bash", { command: "npm publish" }))).toEqual(denies(/another call under this id/));
    expect(await ask(call("t1", "Read", { file_path: "/work/app/private" }))).toEqual(denies(/another call under this id/));
    expect(await ask({ ...call("t1", "Read", { file_path: resolve("/work/app/a") }), tool_use_id: undefined })).toEqual(denies(/no tool use id/));
    expect(judged).toEqual([]);
    expect(await ask(call("t1", "Read", { file_path: resolve("/work/app/a") }))).toEqual({ decision: "none" });
    expect(await ask(call("t1", "Read", { file_path: resolve("/work/app/a") }))).toEqual(denies(/already answered/));
  });

  // proves review round 1 of PR #135, B2: one judgement lets a call run once, however it is spelled; only the questions
  // Claude Code itself asks are answered, and none once the call's result came
  it("denies the same call in any other spelling, and a search asked about twice", async () => {
    const { calls, conversation, judged, ask } = hosted();
    conversation.seen({ id: "t1", tool: "Grep", input: { pattern: "x", path: "." } });
    expect(await ask(call("t1", "Grep", { pattern: "x", path: ".//" }))).toEqual(denies(/written in another way/));
    expect(await ask(call("t1", "Grep", { pattern: "x", path: "." }))).toEqual({ decision: "none" });
    for (const path of [".", ".//", "./././", CWD]) expect(await ask(call("t1", "Grep", { pattern: "x", path }))).toEqual(denies(/already answered/));
    conversation.seen({ id: "t2", tool: "Bash", input: { command: "npm test", timeout: 5000 } });
    for (const timeout of ["5000", "05000"]) expect(await ask(call("t2", "Bash", { command: "npm test", timeout }))).toEqual(denies(/so it is blocked/));
    expect(await ask(call("t2", "Bash", { command: "npm test", timeout: 5000 }))).toEqual({ decision: "none" });
    conversation.seen({ id: "t3", tool: "Read", input: { file_path: "a" } });
    expect(await ask(call("t3", "Read", { file_path: "a" }))).toEqual({ decision: "none" });
    expect(await ask(call("t3", "Read", { file_path: "./a" }))).toEqual(denies(/already answered/));
    await calls.answer("PostToolUse", call("t3", "Read", { file_path: "a" }));
    expect(await ask(call("t3", "Read", { file_path: resolve("/work/app/a") }))).toEqual(denies(/already answered/));
    expect(judged).toHaveLength(3);
  });

  // proves review round 1 of PR #135, B1: a path Claude Code would open as another is never made whole, and is refused
  it("names a path with white space at an end as one it cannot judge", () => {
    for (const space of [" ", "\t", "\n", "\u00a0"]) {
      for (const field of ["path", "file_path", "notebook_path"]) {
        expect(unclearPath({ [field]: `${space}/etc/x` })).toMatch(/white space/);
        expect(unclearPath({ [field]: `/work/app/x${space}` })).toMatch(/white space/);
      }
      expect(settledInput({ path: `${space}/etc/x` }, CWD)).toEqual({ path: `${space}/etc/x` });
    }
    expect(unclearPath({ path: "/work/app/a file.txt", pattern: " x " })).toBeNull();
  });

  // proves item 1: a command JUNO rebuilt is handed over as rebuilt, whoever asks first
  it("answers with the command as JUNO rebuilt it", async () => {
    const calls = new HostedCalls();
    const rebuilt = { decision: "allow", updatedInput: { command: "'/usr/bin/npm' 'test'" } } as const;
    calls.host(RUN, CONVERSATION, () => Promise.resolve(rebuilt)).seen({ id: "t1", tool: "Bash", input: { command: "npm test" } });
    expect(await calls.answer("PreToolUse", call("t1", "Bash", { command: "npm test" }))).toEqual(rebuilt);
  });

  // proves item 1: JUNO's own name for a session is no way in either, during its run and after it
  it("denies a guest that names a session by JUNO's own id", async () => {
    const { calls, conversation, ask } = hosted();
    expect(await ask(call("t1", "Read", {}, RUN))).toEqual(denies(/only JUNO's engine speaks for/));
    conversation.end();
    expect(await ask(call("t1", "Read", {}, RUN))).toEqual(denies(/only JUNO's engine speaks for/));
    expect(await calls.answer("PostToolUse", call("t1", "Read", {}, RUN))).toEqual({ recorded: false });
  });

  // proves item 1 "journalled once": the guest's report of a result is taken, and never recorded a second time
  it("takes the result of a call that ran, and of no other", async () => {
    const { calls, conversation, ask } = hosted();
    conversation.seen({ id: "t1", tool: "Read", input: {} });
    await ask(call("t1", "Read", {}));
    expect(await calls.answer("PostToolUse", call("t1", "Read", {}))).toEqual({ recorded: true });
    expect(await calls.answer("PostToolUse", call("t2", "Read", {}))).toEqual({ recorded: false });
  });

  // proves fail closed: a judgement that throws blocks the call, and the service goes on
  it("blocks the call when the judgement fails", async () => {
    const calls = new HostedCalls();
    const conversation = calls.host(RUN, CONVERSATION, () => Promise.reject(new Error("the disk is full")));
    conversation.seen({ id: "t1", tool: "Read", input: {} });
    expect(await calls.answer("PreToolUse", call("t1", "Read", {}))).toEqual(denies(/failed while judging.*the disk is full/));
    expect(() => calls.host("run-2", CONVERSATION, () => Promise.resolve({ decision: "none" }))).toThrow(/running already/);
  });

  // proves that every other conversation is judged as before: the hosted one's rules say nothing of it
  it("leaves every other conversation to the guest's own rules", () => {
    const { ask, calls } = hosted();
    expect(ask(call("t1", "Read", {}, "a guest's"))).toBeNull();
    expect(calls.answer("PreToolUse", null)).toBeNull();
  });
});
