import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EffectiveParameters, ParameterRegistry } from "../../config/src/index.js";
import { ordinaryHost, unsealedLauncher } from "../../enforcement/test/index.js";
import { RecordingLauncher } from "../../engine/src/index.js";
import { HostedCalls, runRealTask, scratchLayers } from "../../mediated/src/index.js";
import type { TaskReport } from "../../service/src/index.js";
import { CLAUDE_SDK_PARAMETERS, ClaudeSdkEngine, type FakeCall, FakeClaudeSdk, type FakeTurn } from "../src/index.js";

// Phase 2 Increment 2.9 item 3 (D-667): the one real task JUNO Setup and `juno doctor` ask of an engine, on the scripted
// SDK: what counts as done, and what it says of each way it can fail. The real programs do it in test/real.

const USAGE = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const READ: FakeCall = { id: "t1", name: "Read", input: { file_path: "notes.txt" } };
const EDIT: FakeCall = { id: "t2", name: "Edit", input: { file_path: "notes.txt", old_string: "red", new_string: "blue" } };
const turn = (...calls: FakeCall[]): FakeTurn => ({ calls, usage: USAGE, text: calls.length === 0 ? "done" : "" });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-real-task-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The task on a model that makes `turns`; `edits`: what its edit writes in place of the change asked for. */
async function task(turns: readonly FakeTurn[], edits?: string): Promise<{ readonly report: TaskReport; readonly asked: string }> {
  const parameters = EffectiveParameters.defaults(new ParameterRegistry(CLAUDE_SDK_PARAMETERS));
  const sdk: FakeClaudeSdk = new FakeClaudeSdk(turns, (call, input) => {
    if (call.name !== "Edit") return;
    const named = String(input["file_path"]);
    const path = isAbsolute(named) ? named : join(sdk.received[0]?.cwd ?? "", named);
    writeFileSync(path, edits ?? readFileSync(path, "utf8").replace(String(input["old_string"]), String(input["new_string"])));
  });
  const report = await runRealTask({
    engineOn: (kernel, journal) => new ClaudeSdkEngine({ sdk, kernel, journal, parameters, launcher: new RecordingLauncher(), program: "/opt/claude-code/bin/claude" }),
    model: "claude",
    layers: scratchLayers({ folder: dir, host: ordinaryHost() }),
    sealed: unsealedLauncher,
    hosted: new HostedCalls(),
    seconds: 60,
  });
  return { report, asked: JSON.stringify(sdk.received[0] ?? {}) };
}

describe("Phase 2 Increment 2.9 item 3: the real task of an engine (D-667)", () => {
  // proves item 3: read, edit and undo, each really done
  it("passes when the model read the file, edited it, and JUNO undid the edit", async () => {
    const { report } = await task([turn(READ), turn(EDIT), turn()]);
    expect(report).toEqual({ ok: true, model: "claude", steps: { read: true, edit: true, undo: true }, says: "claude did a real task: it read a file, edited it and undid the edit" });
    // Hang guard (D-471): the first test of the file, so it pays for the kernel's first start: 0.6 s alone; beside the
    // engine's six other files on GitHub's Linux 2.6 s, and once over 5.0 s (runs 51744105945, 51746252579). A
    // Windows Server 2025 of GitHub's, up to twice as slow in the other tests here, was stopped by the guard after 15.5 s
    // (run 51790376192; 3.2 s on another one, 4.5 s on Windows 11 ARM64). So 15.5 s is the least it took, and the cause is
    // not known. 3 times that is 46.5 s; past that it is a hang to be found, never a reason for a larger guard (B-744).
  }, 46_500);

  // proves item 9 (an answer in words does not count) and item 3 (it says in plain words what failed)
  it("fails, with what is missing, when the model only answered", async () => {
    expect((await task([turn()])).report).toMatchObject({ ok: false, steps: { read: false, edit: false, undo: false }, says: "claude answered, but it did not read the file it was asked to read, so nothing is proven" });
  });
  it("fails, with what is missing, when the model only read the file", async () => {
    expect((await task([turn(READ), turn()])).report).toMatchObject({ ok: false, steps: { read: true, edit: false }, says: expect.stringContaining("it did not change the file as it was asked to") });
  });
  it("fails, with what is missing, when the model wrote something else", async () => {
    expect((await task([turn(READ), turn(EDIT), turn()], "something else\n")).report).toMatchObject({ ok: false, steps: { read: true, edit: false } });
  });

  // proves review round 2 of PR #135 (D-659): an edit the kernel allowed and Claude Code then found invalid is over for the
  // kernel too, so the next edit is not held back by its lock
  it("goes on after an edit Claude Code found invalid", async () => {
    const wrong: FakeCall = { id: "t0", name: "Edit", input: { file_path: "notes.txt", old_string: "green", new_string: "blue" }, invalid: "String to replace not found in file." };
    expect((await task([turn(READ), turn(wrong), turn(EDIT), turn()])).report).toMatchObject({ ok: true });
  });

  // proves item 3 on the fault of 2026-12-23: a denied call is named with its reason, whoever denied it
  it("fails with the reason when a call was denied", async () => {
    const { report } = await task([turn({ id: "t1", name: "Read", input: { file_path: "/etc/hostname" } }), turn()]);
    expect(report).toMatchObject({ ok: false, steps: { read: false } });
    expect(report.says).toMatch(/^claude could not do a real task: JUNO denied its call of .+, because .+/);
  });
});
