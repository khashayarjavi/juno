import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { platform, temporaryFolder } from "../../platform/src/index.js";
import { unsealedLauncher } from "../../enforcement/test/index.js";
import type { EngineEvent } from "../../engine/src/index.js";
import { LoopWorld, type LoopWorldOptions } from "../src/loop-conformance.js";
import type { ScriptedAnswer } from "../src/scripted-provider.js";
import { testLayers } from "./layers.js";

/** Phase 3A Increment 3A.9 (D-757): what engine `open` does with its tools, on the real kernel and real files. */
// Hang guard (D-471): the longest test here has eight calls, each judged, done and flushed to the disk. Measured: 2.7 to 3.5 s,
// 6.0 s on Windows 11 ARM64 (run 51746252579), and over 5 s once on a busy Linux machine (run 51760607070); 3 times 6.0 s is 18 s.
vi.setConfig({ testTimeout: 20_000 });

const worlds: LoopWorld[] = [];
const folders: string[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) world.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const scratch = (): string => {
  const folder = mkdtempSync(join(temporaryFolder(), "juno-loop-"));
  folders.push(folder);
  return folder;
};
const ALL = ["cc.read", "cc.glob", "cc.grep", "cc.write", "cc.edit", "cc.patch", "cc.todo", "cc.bash.read"];
let ids = 0;
export const calls = (...each: readonly (readonly [string, unknown])[]): ScriptedAnswer => ({ calls: each.map(([name, input]) => ({ id: `call_${String((ids += 1))}`, name, input })) });

async function open(answers: readonly ScriptedAnswer[], options: Partial<LoopWorldOptions> = {}): Promise<LoopWorld> {
  const world = await LoopWorld.open({ granted: true, turns: [] }, { layers: testLayers, capabilities: ALL, sealed: unsealedLauncher, answers, ...options });
  worlds.push(world);
  return world;
}
/** What the model was told of its calls, in order. */
const told = (world: LoopWorld): readonly string[] => ((world.provider.asked.at(-1)?.body["messages"] ?? []) as { role: string; content: string }[]).filter(({ role }) => role === "tool").map(({ content }) => content);
const read = (world: LoopWorld, name: string): string => readFileSync(join(world.kernel.project, name), "utf8");
const of = <T extends EngineEvent["type"]>(world: LoopWorld, type: T): readonly Extract<EngineEvent, { type: T }>[] => world.session.events().filter((event): event is Extract<EngineEvent, { type: T }> => event.type === type);

describe("3A.9: JUNO's own hands on a project's files", () => {
  // proves D-757: one conversation finds, searches, reads, changes and writes, each once, and each allowed by the kernel first
  it("finds, searches, reads, edits, edits several files at once and writes", async () => {
    const world = await open([
      calls(["Glob", { pattern: "**/*.ts" }], ["Grep", { pattern: "gre+t", output_mode: "content" }]),
      calls(["Read", { file_path: "src/a.ts" }]),
      calls(["Edit", { file_path: "src/a.ts", old_string: "greet", new_string: "hello" }]),
      calls(["MultiEdit", { edits: [{ file_path: "src/a.ts", old_string: "one", new_string: "two" }, { file_path: "src/b.ts", old_string: "x", new_string: "y", replace_all: true }] }]),
      calls(["Write", { file_path: "docs/new/readme.md", content: "# سلام\n" }]),
      { text: "All done." },
    ], { files: { "src/a.ts": "export const greet = 'one';\n", "src/b.ts": "x x x\n" } });
    expect(await world.session.send("change it")).toMatchObject({ state: "ended", reason: null });
    const [glob, grep, shown, edited, several, written] = told(world);
    expect(glob?.split("\n").sort()).toEqual(["src/a.ts", "src/b.ts"]);
    expect(grep).toBe("src/a.ts:1:export const greet = 'one';");
    expect(shown).toBe("1\texport const greet = 'one';");
    expect(edited).toContain("1 place");
    expect(several).toContain("3 places");
    expect(written).toContain("Made ");
    expect([read(world, "src/a.ts"), read(world, "src/b.ts"), read(world, "docs/new/readme.md")]).toEqual(["export const hello = 'two';\n", "y y y\n", "# سلام\n"]);
    expect(of(world, "tool_decision").map(({ decision }) => decision)).toEqual(Array(6).fill("allow"));
    expect(of(world, "tool_result")).toHaveLength(6);
  });

  // proves D-757: of several edits, all are made or none
  it("makes no edit of several when one does not fit, and says what stands there", async () => {
    const world = await open([calls(["MultiEdit", { edits: [{ file_path: "a.txt", old_string: "one", new_string: "1" }, { file_path: "b.txt", old_string: "tow", new_string: "2" }] }])], { files: { "a.txt": "one\n", "b.txt": "two\n" } });
    await world.session.send("change it");
    expect(told(world)[0]).toMatch(/does not stand in .*b\.txt/);
    expect(read(world, "a.txt")).toBe("one\n");
  });

  // proves D-757: Windows' line ends stay, and text that stands twice is not guessed at
  it("keeps a file's own line ends, and refuses an edit that fits two places", async () => {
    const world = await open([calls(["Edit", { file_path: "w.txt", old_string: "a\nb", new_string: "a\nc" }]), calls(["Edit", { file_path: "w.txt", old_string: "z", new_string: "q" }])], { files: { "w.txt": "a\r\nb\r\nz z\r\n" } });
    await world.session.send("change it");
    expect(read(world, "w.txt")).toBe("a\r\nc\r\nz z\r\n");
    expect(told(world)[1]).toContain("stands 2 times");
  });

  // proves P3A-R3 with D-757: a secret file is given to no model, by its name, by its content, or through a search
  it("gives no model a secret file, whichever way it asks", async () => {
    const key = `ghp_${"aB3dE6gH9j".repeat(4).slice(0, 36)}`;
    const world = await open([calls(["Read", { file_path: ".env" }], ["Read", { file_path: "secrets.ts" }], ["Grep", { pattern: "SECRET|ghp_" }], ["Glob", { pattern: "**/*", hidden: true }])], { files: { ".env": "SECRET=1\n", "secrets.ts": `export const token = "${key}";\n`, "ok.txt": "fine\n" } });
    await world.session.send("read them");
    const everything = JSON.stringify(told(world));
    expect(everything).not.toContain("SECRET=1");
    expect(everything).not.toContain(key);
    expect(told(world)[3]?.split("\n").sort()).toEqual(["notes.txt", "ok.txt"]);
  });

  // proves D-757: a link in the project that leads out of it is judged by where it leads, and never followed by a search
  it("follows no link out of the project", async () => {
    const outside = scratch();
    writeFileSync(join(outside, "private.txt"), "not yours\n");
    const world = await open([{ text: "ready" }, calls(["Grep", { pattern: "yours" }]), { text: "nothing" }, calls(["Read", { file_path: "way/private.txt" }]), { text: "no" }], {});
    await world.session.send("hello");
    symlinkSync(outside, join(world.kernel.project, "way"), "junction");
    await world.session.send("search");
    expect(told(world).at(-1)).toBe("Nothing found.");
    await world.session.send("read it");
    expect(JSON.stringify([world.provider.asked, world.session.events()])).not.toContain("not yours");
    expect(of(world, "tool_decision").at(-1)?.decision).not.toBe("allow");
  });

  // proves D-546 with D-757: what cannot be read as it was asked is said, and the work goes on
  it("says plainly what a file is that it cannot show", async () => {
    const world = await open([calls(["Read", { file_path: "gone.txt" }], ["Read", { file_path: "data.bin" }], ["Read", { file_path: "." }], ["Read", { file_path: "empty.txt" }], ["Read", { file_path: "notes.txt", offset: 9 }])], { files: { "data.bin": Buffer.from([0, 1, 2]), "empty.txt": "" } });
    expect(await world.session.send("read")).toMatchObject({ state: "ended" });
    const [gone, binary, folder, empty, past] = told(world);
    expect(gone).toContain("ENOENT");
    expect(binary).toContain("not a text file");
    expect(folder).toContain("data.bin\nempty.txt\nnotes.txt");
    expect(empty).toBe("(The file is empty.)");
    expect(past).toContain("has 1 line");
  });

  // proves D-757: the user's list of steps is reported whole
  it("reports the model's list of steps", async () => {
    const todos = [{ content: "one", status: "completed" }, { content: "two", status: "in_progress" }] as const;
    const world = await open([calls(["TodoWrite", { todos }])]);
    await world.session.send("plan");
    expect(of(world, "todos").map((event) => event.todos)).toEqual([todos]);
  });

  // proves D-757: an agent is told of its own tools alone, and the kernel refuses it the others
  it("offers an agent its own tools alone", async () => {
    const world = await open([calls(["Write", { file_path: "x.txt", content: "x" }])], { session: { tools: ["Read"] } });
    await world.session.send("write");
    expect((world.provider.asked[0]?.body["tools"] as { function: { name: string } }[]).map((tool) => tool.function.name)).toEqual(["Read"]);
    expect(told(world)[0]).toContain("JUNO denied this call");
    expect(existsSync(join(world.kernel.project, "x.txt"))).toBe(false);
  });
});

describe("3A.9: undo", () => {
  // proves D-546 with D-757: what this engine changed is put back by the kernel's undo, a new file taken away
  it("undoes its edits and its new files", async () => {
    const world = await open([calls(["Edit", { file_path: "notes.txt", old_string: "notes", new_string: "changed" }], ["Write", { file_path: "new.txt", content: "new\n" }], ["MultiEdit", { edits: [{ file_path: "notes.txt", old_string: "changed", new_string: "again" }] }]), { text: "done" }]);
    await world.session.send("change it");
    expect([read(world, "notes.txt"), read(world, "new.txt")]).toEqual(["again\n", "new\n"]);
    expect(await world.kernel.kernel.undo(["conformance-session"], { count: 3, file: null }, "operator:test")).toMatchObject({ outcome: "undone" });
    expect(read(world, "notes.txt")).toBe("notes\n");
    expect(existsSync(join(world.kernel.project, "new.txt"))).toBe(false);
  });
});

describe("3A.9: commands", () => {
  // proves D-757: a command's end and words are told, and one that fails is no success
  it("tells a command's words and its exit code", async () => {
    const world = await open([calls(["Bash", { command: "cat notes.txt" }], ["Bash", { command: "cat gone.txt" }])], { commands: ({ args }) => (args.includes("gone.txt") || args.some((arg) => arg.length > 200 && Buffer.from(arg, "base64").toString("utf16le").includes("gone")) ? { prints: "no such file\n", code: 1 } : { prints: "\u001b[31mnotes\u001b[0m\n" }) });
    await world.session.send("run");
    expect(told(world)).toEqual(["notes", "no such file\nIt ended with exit code 1."]);
  });

  // proves D-757 with D-504: a command that runs on is read, ended, and never outlives the turn it was started in
  it("runs a command in the background, reads it, and ends it with the turn", async () => {
    const id = ({ body }: { body: Readonly<Record<string, unknown>> }): unknown => ({ bash_id: /bash_[0-9a-f]+/.exec(JSON.stringify(body["messages"]))?.[0] ?? "" });
    const world = await open([calls(["Bash", { command: "cat notes.txt", run_in_background: true }]), calls(["BashOutput", id]), calls(["KillBash", id]), calls(["Bash", { command: "cat notes.txt", run_in_background: true }]), calls(["BashOutput", { bash_id: "bash_none" }]), { text: "done" }], { commands: () => ({ prints: "listening\n", runs: true }) });
    expect(await world.session.send("run")).toMatchObject({ state: "ended" });
    const [started, seen, killed, , unknown] = told(world);
    expect(started).toMatch(/runs on under the id bash_/);
    expect(seen).toBe("listening\n\nIt is still running.");
    expect(killed).toContain("It has ended.");
    expect(unknown).toContain("no such command");
    expect(world.launcher).toMatchObject({ processes: [{ killed: true }, { killed: true }] });
  });
});

describe("3A.9: the kernel and a command that runs on (D-757)", () => {
  const id = ({ body }: { body: Readonly<Record<string, unknown>> }): unknown => ({ bash_id: /bash_[0-9a-f]+/.exec(JSON.stringify(body["messages"]))?.[0] ?? "" });
  type Note = { readonly type: string; readonly files?: readonly { readonly path: string }[] };
  /** The session's own notes in the journal, from now on. */
  const notesOf = (world: LoopWorld): readonly Note[] => {
    const notes: Note[] = [];
    world.kernel.layer.observeEntries((entry, bytes) => {
      if (entry.kind === "note") notes.push(JSON.parse(Buffer.from(bytes).toString("utf8")) as Note);
    });
    return notes;
  };
  const undo = (world: LoopWorld, count: number): Promise<{ readonly outcome: string }> => world.kernel.kernel.undo(["conformance-session"], { count, file: null }, "operator:test");

  // proves D-757: the session's own edit goes on beside its running command; each change is journalled as its own, and both are undone
  it("journals what a running command changed when it ends, apart from the edits made meanwhile", async () => {
    const world = await open([
      calls(["Bash", { command: "make build", run_in_background: true }]),
      calls(["Edit", { file_path: "notes.txt", old_string: "notes", new_string: "edited" }]),
      calls(["KillBash", id]),
      { text: "done" },
    ], { capabilities: [...ALL, "cc.bash.write"], session: { checkpoint: "files", name_map: [{ name: "make", program: platform().programs.print, side_effect: "write" }] }, commands: () => {
      writeFileSync(join(world.kernel.project, "built.txt"), "built\n");
      return { prints: "building\n", runs: true };
    } });
    const notes = notesOf(world);
    expect(await world.session.send("build")).toMatchObject({ state: "ended" });
    expect([read(world, "notes.txt"), read(world, "built.txt")]).toEqual(["edited\n", "built\n"]);
    const changes = notes.flatMap(({ type, files }) => (type === "change" ? [(files ?? []).map(({ path }) => basename(path))] : []));
    expect(changes).toEqual([["notes.txt"], ["built.txt"]]);
    expect(await undo(world, 2)).toMatchObject({ outcome: "undone" });
    expect(read(world, "notes.txt")).toBe("notes\n");
    expect(existsSync(join(world.kernel.project, "built.txt"))).toBe(false);
  });

  // proves D-757 with P4: only the session's own commands can be looked at or ended, and nothing else can be asked with it
  it("lets a model see no command but its own", async () => {
    const world = await open([calls(["BashOutput", { bash_id: "bash_ffffffffffff" }], ["KillBash", { bash_id: "bash_ffffffffffff" }])]);
    await world.session.send("look");
    expect(told(world).every((text) => text.includes("this session has no such command"))).toBe(true);
    expect(of(world, "tool_decision").map(({ decision }) => decision)).not.toContain("allow");
  });

  // proves D-757 with §3.3: an ended command holds nothing any more, so another session works in the project
  it("lets go of the project once the command has ended with its turn", async () => {
    const world = await open([calls(["Bash", { command: "make serve", run_in_background: true }]), { text: "started" }], { capabilities: [...ALL, "cc.bash.write"], session: { checkpoint: "files", name_map: [{ name: "make", program: platform().programs.print, side_effect: "write" }] }, commands: () => ({ prints: "listening\n", runs: true }) });
    const notes = notesOf(world);
    await world.session.send("serve");
    expect(notes.map(({ type }) => type).filter((type) => type.startsWith("lock"))).toEqual(["locked", "locks_released"]);
  });
});

describe("3A.9: the conversation", () => {
  // proves D-757: the same conversation goes on in a new session, as after a start of JUNO, and with another model
  it("goes on after a restart, whole, and on another model", async () => {
    const conversation = { folder: join(scratch(), "conversations"), id: "session-1" };
    const first = await open([calls(["Read", { file_path: "notes.txt" }]), { text: "It says notes." }], { conversation });
    await first.session.send("what is in notes.txt?");
    const second = await open([{ text: "As I said." }], { conversation, model: "scripted/other" });
    await second.session.send("say it again");
    expect((second.provider.asked[0]?.body["messages"] as { role: string; content: string | null }[]).slice(1).map(({ role, content }) => [role, content])).toEqual([["user", "what is in notes.txt?"], ["assistant", null], ["tool", "1\tnotes"], ["assistant", "It says notes."], ["user", "say it again"]]);
  });

  // proves D-757: JUNO ended in the middle of a call, or of a line; the conversation still goes on
  it("goes on after JUNO ended in the middle of a call", async () => {
    const folder = join(scratch(), "conversations");
    mkdirSync(folder, { mode: 0o700 });
    const line = (message: unknown): string => JSON.stringify({ type: "message", message });
    writeFileSync(join(folder, "cut.jsonl"), `${line({ role: "user", text: "go" })}\n${line({ role: "assistant", text: "", calls: [{ id: "a", name: "Read", input: { file_path: "x" } }], by: "scripted/model" })}\n{"type":"mess`);
    chmodSync(join(folder, "cut.jsonl"), 0o600);
    const world = await open([{ text: "on" }], { conversation: { folder, id: "cut" } });
    expect(await world.session.send("go on")).toMatchObject({ state: "ended" });
    expect(told(world)[0]).toContain("no result");
  });

  // proves contract 1.6: his words while the model works reach its next turn; at rest they are to be sent
  it("takes his words while the model is at work", async () => {
    let inside: () => void = () => undefined;
    let go: () => void = () => undefined;
    const asked = new Promise<void>((resolve) => (inside = resolve));
    const released = new Promise<void>((resolve) => (go = resolve));
    const world = await open([{ ...calls(["Read", { file_path: "notes.txt" }]), held: () => { inside(); return released; } }, { text: "ok" }]);
    expect(world.session.steer?.("too early")).toBe(false);
    const turn = world.session.send("start");
    await asked;
    expect(world.session.steer?.("use Farsi")).toBe(true);
    go();
    await turn;
    const last = world.provider.asked.at(-1)?.body["messages"] as { role: string; content: string }[];
    expect(last.at(-1)).toEqual({ role: "user", content: "use Farsi" });
  });

  // proves contract 1.6: the answer is seen as it is written
  it("shows the answer as it is written", async () => {
    const world = await open([{ text: "one two three four five six seven" }]);
    const seen = new Set<string>();
    world.session.observe?.(() => seen.add(world.session.partial?.() ?? ""));
    await world.session.send("count");
    expect(seen.size).toBeGreaterThan(2);
    expect(world.session.partial?.()).toBe("");
    expect(of(world, "text").map(({ text }) => text)).toEqual(["one two three four five six seven"]);
  });
});
