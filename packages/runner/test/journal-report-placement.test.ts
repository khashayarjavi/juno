import { describe, expect, it } from "vitest";
import { packageSources } from "../../../test/support/shared-sources.js";
import { ENTRY_KINDS, type TrajectoryEntry } from "../../contracts/src/index.js";
import { ENTRY_PLACEMENT, replaySession } from "../../enforcement/src/index.js";

// Operator ruling 2 of 2026-11-26 on PR #70 (DECISIONS.md D-266): every kind of journal entry and every note type JUNO
// writes is either counted by `juno journal report` (through THE replay, `replaySession`) or named in its "not counted"
// list (`ENTRY_PLACEMENT`). The note types are read from JUNO's own source, so a type added later fails this test until
// it is placed; and each place is checked against what the replay does with such an entry, so "counted" and "not
// counted" are true of the code, not only of the table.

/**
 * `type: "<x>"` literals in JUNO's source that are not journal payload types, each pinned to the files it appears in:
 * the same word in any other file must be placed (or pinned here, with a reason).
 */
const NOT_JOURNAL: Readonly<Record<string, { readonly files: readonly string[]; readonly why: string }>> = {
  string: { files: ["packages/app/src/parameters.ts", "packages/claude-sdk/src/parameters.ts", "packages/enforcement/src/kept-paths.ts", "packages/service/src/parameters.ts", "packages/enforcement/src/secret-files.ts", "packages/runner/src/groq.ts", "packages/config/src/schema.ts", "packages/config/src/parameter.ts", "packages/router/src/parameters.ts", "packages/enforcement/src/parameters.ts", "packages/extensions/src/parameters.ts", "packages/open/src/parameters.ts"], why: "a JSON Schema type in the provider's tool definitions and the configuration schema (D-483), and a parameter's declared type (D-558)" },
  object: { files: ["packages/runner/src/groq.ts", "packages/config/src/schema.ts"], why: "a JSON Schema type" },
  function: { files: ["packages/runner/src/groq.ts", "packages/open/src/forms/openai.ts", "packages/open/src/scripted-provider.ts"], why: "the provider's tool kind" },
  number: { files: ["packages/app/src/parameters.ts", "packages/runner/src/groq.ts", "packages/config/src/parameter.ts", "packages/config/src/schema.ts", "packages/enforcement/src/parameters.ts", "packages/open/src/parameters.ts"], why: "a JSON Schema type, and a parameter's declared type (D-484)" },
  integer: { files: ["packages/reader/src/parameters.ts", "packages/runner/src/own-service.ts", "packages/runner/src/own-download.ts", "packages/runner/src/own-update.ts", "packages/enforcement/src/secret-files.ts", "packages/extensions/src/parameters.ts", "packages/runner/src/groq.ts", "packages/config/src/parameter.ts", "packages/enforcement/src/parameters.ts", "packages/runner/src/parameters.ts", "packages/claude-sdk/src/parameters.ts", "packages/open/src/parameters.ts", "packages/service/src/parameters.ts", "packages/router/src/parameters.ts", "packages/runner/src/doctor.ts", "packages/runner/src/up.ts"], why: "a JSON Schema type, and a parameter's declared type (D-484)" },
  boolean: { files: ["packages/reader/src/parameters.ts", "packages/runner/src/own-update.ts", "packages/runner/src/groq.ts", "packages/config/src/parameter.ts", "packages/config/src/schema.ts", "packages/claude-sdk/src/parameters.ts", "packages/router/src/parameters.ts", "packages/enforcement/src/parameters.ts"], why: "a JSON Schema type, and a parameter's declared type (D-484)" },
  enum: { files: ["packages/app/src/parameters.ts", "packages/enforcement/src/parameters.ts", "packages/config/src/parameter.ts", "packages/claude-sdk/src/parameters.ts", "packages/open/src/parameters.ts", "packages/router/src/parameters.ts", "packages/service/src/parameters.ts"], why: "a parameter's declared type (D-484)" },
  system: { files: ["packages/claude-sdk/src/scripted-sdk.ts"], why: "a Claude Agent SDK message's kind, in the scripted SDK the conformance suite runs at the service's start (D-549)" },
  array: { files: ["packages/runner/src/groq.ts"], why: "a JSON Schema type" },
  directory: { files: ["packages/enforcement/src/checkpoint.ts", "packages/enforcement/src/host-restore.ts"], why: "a checkpoint manifest entry's type" },
  file: { files: ["packages/enforcement/src/checkpoint.ts", "packages/enforcement/src/host-restore.ts"], why: "a checkpoint manifest entry's type" },
  symlink: { files: ["packages/enforcement/src/checkpoint.ts", "packages/enforcement/src/host-restore.ts"], why: "a checkpoint manifest entry's type" },
  pkcs8: { files: ["packages/journal/src/sinks.ts", "packages/runner/src/kept-key.ts"], why: "a private key's export format" },
  spki: { files: ["packages/enforcement/src/session-layer.ts", "packages/journal/src/sinks.ts"], why: "a public key's export format" },
  adaptive: { files: ["packages/claude-sdk/src/engine.ts", "packages/claude-sdk/src/parameters.ts", "packages/claude-sdk/src/sdk.ts"], why: "the Claude Agent SDK's thinking kind (D-543)" },
  disabled: { files: ["packages/claude-sdk/src/engine.ts", "packages/claude-sdk/src/parameters.ts", "packages/claude-sdk/src/sdk.ts", "packages/claude-sdk/src/conformance.ts"], why: "the Claude Agent SDK's thinking kind (D-543)" },
  preset: { files: ["packages/claude-sdk/src/engine.ts", "packages/claude-sdk/src/sdk.ts"], why: "the Claude Agent SDK's system prompt kind (D-495)" },
  tool_use: { files: ["packages/claude-sdk/src/sdk.ts", "packages/claude-sdk/src/scripted-sdk.ts", "packages/open/src/forms/anthropic.ts"], why: "a Claude Agent SDK message's content block (D-495), and a content block of Anthropic's own form (D-757)" },
  assistant: { files: ["packages/claude-sdk/src/sdk.ts", "packages/claude-sdk/src/scripted-sdk.ts"], why: "a Claude Agent SDK message's kind (D-495)" },
  result: { files: ["packages/claude-sdk/src/sdk.ts", "packages/claude-sdk/src/scripted-sdk.ts"], why: "a Claude Agent SDK message's kind (D-495)" },
  text: { files: ["packages/engine/src/reader.ts", "packages/mediated/src/tool-door.ts", "packages/mediated/src/gateway.ts", "packages/engine/src/contract.ts", "packages/runner/src/native-engine.ts", "packages/claude-sdk/src/engine.ts", "packages/claude-sdk/src/sdk.ts", "packages/claude-sdk/src/scripted-sdk.ts", "packages/open/src/forms/anthropic.ts", "packages/open/src/loop.ts", "packages/open/src/forms/openai.ts"], why: "an MCP content item's type, and an engine session's event (D-489), and a content block of Anthropic's own form (D-757), and a content block of OpenAI's form that an attached file is sent as (D-783)" },
  tool_call: { files: ["packages/engine/src/contract.ts", "packages/runner/src/native-engine.ts", "packages/claude-sdk/src/engine.ts", "packages/open/src/loop.ts"], why: "an engine session's event (D-489, D-499)" },
  skill: { files: ["packages/engine/src/contract.ts", "packages/mediated/src/engine-events.ts"], why: "an engine session's event: the kernel gave it a skill's file (its journal entry is `skill_read`)" },
  tool_decision: { files: ["packages/engine/src/contract.ts", "packages/runner/src/native-engine.ts", "packages/mediated/src/engine-events.ts"], why: "an engine session's event (D-489, D-499)" },
  tool_blocked: { files: ["packages/engine/src/contract.ts", "packages/claude-sdk/src/engine.ts", "packages/open/src/loop.ts"], why: "an engine session's event: a call another guard blocked (D-664)" },
  user: { files: ["packages/claude-sdk/src/sdk.ts", "packages/claude-sdk/src/scripted-sdk.ts", "packages/claude-sdk/src/engine.ts"], why: "a Claude Agent SDK message's kind (D-664), and the message that carries attached files (D-783)" },
  stream_event: { files: ["packages/claude-sdk/src/sdk.ts", "packages/claude-sdk/src/scripted-sdk.ts"], why: "a Claude Agent SDK message's kind (D-662)" },
  message_delta: { files: ["packages/claude-sdk/src/scripted-sdk.ts"], why: "an event of the model's stream, in the scripted SDK (D-662)" },
  tool_result: { files: ["packages/claude-sdk/src/scripted-sdk.ts", "packages/engine/src/contract.ts", "packages/runner/src/native-engine.ts", "packages/mediated/src/engine-events.ts", "packages/open/src/forms/anthropic.ts"], why: "an engine session's event (D-489, D-499), and a content block of Anthropic's own form (D-757)" },
  usage: { files: ["packages/engine/src/contract.ts", "packages/runner/src/native-engine.ts", "packages/claude-sdk/src/engine.ts", "packages/open/src/loop.ts"], why: "an engine session's event (D-489, D-499)" },
  parked: { files: ["packages/engine/src/contract.ts", "packages/runner/src/native-engine.ts", "packages/mediated/src/engine-events.ts"], why: "an engine session's event (D-489, D-499)" },
  done: { files: ["packages/engine/src/contract.ts", "packages/runner/src/native-engine.ts", "packages/claude-sdk/src/engine.ts", "packages/open/src/loop.ts"], why: "an engine session's event (D-489, D-499)" },
  stdio: { files: ["packages/mediated/src/install.ts", "packages/claude-sdk/src/engine.ts", "packages/claude-sdk/src/sdk.ts"], why: "an MCP server's transport in Claude Code's settings" },
  command: { files: ["packages/mediated/src/install.ts"], why: "a Claude Code hook's type in its settings" },
  notice: { files: ["packages/engine/src/contract.ts", "packages/open/src/loop.ts", "packages/claude-sdk/src/engine.ts"], why: "an engine session's event: what an engine tells him (D-757, D-766)" },
  kept: { files: ["packages/engine/src/contract.ts", "packages/claude-sdk/src/engine.ts"], why: "an engine session's event: the name of the engine's own record of the conversation (D-766)" },
  todos: { files: ["packages/engine/src/contract.ts", "packages/open/src/loop.ts"], why: "an engine session's event: the model's own steps (D-757)" },
  message: { files: ["packages/open/src/conversation.ts"], why: "a line of a conversation JUNO's engine keeps, which is no journal (D-757)" },
  shortened: { files: ["packages/open/src/conversation.ts"], why: "a line of a conversation JUNO's engine keeps, which is no journal (D-757)" },
  unkept: { files: ["packages/open/src/conversation.ts"], why: "a line of a conversation JUNO's engine keeps, which is no journal (D-757)" },
  ephemeral: { files: ["packages/open/src/forms/anthropic.ts"], why: "how long Anthropic's own form keeps what it read (D-757)" },
  base64: { files: ["packages/claude-sdk/src/engine.ts", "packages/claude-sdk/src/sdk.ts", "packages/open/src/forms/anthropic.ts"], why: "how a content block carries an attached file (D-783)" },
  image: { files: ["packages/claude-sdk/src/engine.ts", "packages/claude-sdk/src/sdk.ts"], why: "a content block that is an attached picture (D-783)" },
  document: { files: ["packages/claude-sdk/src/engine.ts", "packages/claude-sdk/src/sdk.ts"], why: "a content block that is an attached PDF (D-783)" },
  image_url: { files: ["packages/open/src/forms/openai.ts"], why: "a content block of OpenAI's form that is an attached picture (D-783)" },
  recovery_pending: { files: ["packages/journal/src/repair.ts"], why: "the unfinished-repair file beside the journal, not a journal entry (D-213)" },
};

/** Every `type: "<x>"` literal in every package's source, with the files it appears in (the run's one read, D-468 item 5). */
function typeLiterals(): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const [file, text] of packageSources()) {
    for (const match of text.matchAll(/\btype: "([A-Za-z0-9_]+)"/g)) {
      const name = match[1] ?? "";
      const set = found.get(name) ?? new Set<string>();
      set.add(file);
      found.set(name, set);
    }
  }
  return found;
}

let seq = 0;
function entry(kind: TrajectoryEntry["kind"], payload: Record<string, unknown>): { entry: TrajectoryEntry; payload: unknown } {
  seq += 1;
  return { entry: { seq, kind, task_id: "session-x", timestamp: new Date(0).toISOString() } as unknown as TrajectoryEntry, payload };
}

/** A minimal entry of each counted place, as JUNO writes it. */
const COUNTED_EXAMPLES: Readonly<Record<string, () => { entry: TrajectoryEntry; payload: unknown }>> = {
  capability_call: () => entry("capability_call", { capability: "cc.read", grant: "g", verdict: { outcome: "proceed" } }),
  park: () => entry("park", { reason: "integrity_floor" }),
  capability_result: () => entry("capability_result", { call_seq: null, tool_use_id: "t", tool: "Read", outcome: "succeeded", without_authorized_call: true }),
  "note:admission": () => entry("note", { type: "admission", outcome: "rejected", mode: "hook" }),
  "note:rejection": () => entry("note", { type: "rejection", tool: "mcp__x", reason: "r" }),
  "note:result_missing": () => entry("note", { type: "result_missing", calls: [{ tool_use_id: "t", call_seq: 1 }] }),
  "note:state": () => entry("note", { type: "state", to: "failed", reason: "ttl_expired" }),
  "note:stopped": () => entry("note", { type: "stopped", reason: "anchor_unavailable" }),
  "note:gateway_call": () => entry("note", { type: "gateway_call", tool: "mcp__juno__x", tool_use_id: "t", reads: "internal" }),
  "note:authorized": () => entry("note", { type: "authorized", call_seq: 1, tool_use_id: "t", reads: "internal" }),
  "note:gateway_error": () => entry("note", { type: "gateway_error", method: "tools/call", error: "x" }),
  "note:updated_input": () => entry("note", { type: "updated_input", call_seq: 1, tool_use_id: "t", command: "/usr/bin/cat 'x'", reads: "internal" }),
  "note:lock_denied": () => entry("note", { type: "lock_denied", call_seq: 1, tool: "Write", resources: [{ kind: "path", path: "/work/a" }], held_by: ["runner:1/task-1"] }),
  "note:skill_read": () => entry("note", { type: "skill_read", call_seq: null, tool: "Read", tool_use_id: "t", skill: "s", version: "1.0.0", hash: "a", file: "SKILL.md", reads: "internal" }),
  "note:command_look": () => entry("note", { type: "command_look", call_seq: null, tool: "BashOutput", tool_use_id: "t", command: 3, reads: "internal" }),
  "note:asker_gone": () => entry("note", { type: "asker_gone", call_seq: 1, tool: "Read", tool_use_id: "toolu_1" }),
  "note:change_refused": () => entry("note", { type: "change_refused", call_seq: 1, tool: "Write", why: "the file holds more than 8388608 bytes" }),
};

describe("every entry JUNO writes is placed in the report (D-266, operator ruling 2)", () => {
  // proves ruling 2: each kind of journal entry (§3.4.2's kinds) is counted or named as not counted
  it("places every entry kind", () => {
    for (const kind of ENTRY_KINDS) {
      if (kind === "note") continue;
      expect(ENTRY_PLACEMENT[kind], kind).toBeDefined();
    }
  });

  // proves ruling 2: each note type any of JUNO's code writes is counted or named as not counted; a new one fails here
  it("places every note type JUNO's source writes", () => {
    const unplaced: string[] = [];
    for (const [name, files] of typeLiterals()) {
      if (ENTRY_PLACEMENT[`note:${name}`] !== undefined) continue;
      const pinned = NOT_JOURNAL[name];
      const elsewhere = [...files].filter((file) => !(pinned?.files ?? []).includes(file));
      if (elsewhere.length > 0) unplaced.push(`${name} (${elsewhere.join(", ")})`);
    }
    expect(unplaced).toEqual([]);
    // The table names no note type JUNO's source never writes.
    const written = typeLiterals();
    const stale = Object.keys(ENTRY_PLACEMENT).filter((key) => key.startsWith("note:") && !written.has(key.slice("note:".length)));
    expect(stale).toEqual([]);
  });

  // proves ruling 1 with ruling 2: what the table says is what the replay does. A counted entry is judged (as a call,
  // an end, a result, an admission or a call waiting for its result); a not-counted one is judged as nothing
  it("counts exactly the entries the table says it counts", () => {
    for (const [key, place] of Object.entries(ENTRY_PLACEMENT)) {
      const example = "counted" in place ? COUNTED_EXAMPLES[key]?.() : key.startsWith("note:") ? entry("note", { type: key.slice("note:".length), reason: "x", to: "failed" }) : entry(key as TrajectoryEntry["kind"], { reason: "x", grant: "g", verdict: { outcome: "proceed" } });
      expect(example, `an example of ${key}`).toBeDefined();
      if (example === undefined) continue;
      const replay = replaySession([example]);
      const judged = replay.judged[0];
      expect(judged?.placement, key).toBe(key);
      const something = judged !== undefined && (judged.call !== null || judged.end !== null || judged.result !== null || judged.grant_use !== null || judged.gateway_error !== null || replay.admission.kind !== "not_recorded" || replay.pending.size > 0);
      expect(something, key).toBe("counted" in place);
    }
  });

  // proves the report's fail-closed side: an entry of a type the table does not hold has no place, and the report refuses
  it("gives no place to a note type the table does not hold", () => {
    const replay = replaySession([entry("note", { type: "a_type_juno_does_not_write" }), entry("note", {})]);
    expect(replay.judged.map((judged) => judged.placement)).toEqual([null, null]);
  });
});
