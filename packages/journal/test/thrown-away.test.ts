import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type EntryDraft, JournalWriter, verifyTrajectory } from "../src/index.js";

/** Point 3 (D-791): the journals of a conformance run are thrown away, and are not flushed; every other journal is. */

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return { ...actual, fsyncSync: vi.fn(actual.fsyncSync) };
});

const note: EntryDraft = { kind: "note", actor: "runner", provider: null, data_class: { sensitivity: "internal", integrity: "operator" }, cost: { tokens_in: 0, tokens_out: 0, tokens_cached: 0, currency: 0, duration_ms: 0 } };
let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), "juno-thrown-"));
  vi.mocked(fs.fsyncSync).mockClear();
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("a journal that is thrown away (D-791)", () => {
  // proves D-791: it holds the same chained, verifiable record, and waits for the disk not once
  it("is written and verifies without a flush", () => {
    const writer = JournalWriter.open(join(root, "j"), { thrownAway: true });
    writer.append("task-1", note, Buffer.from("one"));
    writer.append("task-1", note, Buffer.from("two"));
    expect(verifyTrajectory(writer.root, "task-1")).toMatchObject({ ok: true });
    expect(fs.fsyncSync).not.toHaveBeenCalled();
  });

  // proves it: a journal that does not say so is flushed, as before
  it("is the only one that is not flushed", () => {
    JournalWriter.open(join(root, "j")).append("task-1", note, Buffer.from("one"));
    expect(fs.fsyncSync).toHaveBeenCalled();
  });
});
