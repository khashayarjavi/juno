import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ownCopy } from "../../../test/support/own-copy.js";
import { platform } from "../../platform/src/index.js";
import { SealedChanges, SealedWorkspace, undoRunsIn } from "../src/index.js";

/**
 * Phase 3A Increment 3A.3 (P3A-R3, P3A-R4; D-684, D-685): the workspace copy as JUNO's own program, on the system this
 * test runs on, in a folder of the person's own. No container.
 */
let dir: string;
let work: string;
let project: string;
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const at = (...names: string[]): string => join(project, ...names);
const read = (...names: string[]): string => readFileSync(at(...names), "utf8");
const root = "/work/my project";
const changes = (): SealedChanges => new SealedChanges(new SealedWorkspace(work, ownCopy()));

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-own-")));
  work = join(dir, "Work \u0641\u0627\u0631\u0633\u06cc");
  project = join(work, "my project");
  mkdirSync(join(project, "texts"), { recursive: true });
  writeFileSync(at("notes.txt"), "one\n");
  writeFileSync(at("texts", "\u06cc\u06a9.txt"), "\u0633\u0644\u0627\u0645\n");
  writeFileSync(join(dir, "outside.txt"), "outside\n");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the workspace copy as JUNO's own program (D-684)", () => {
  // proves P3A-R3: files are kept and put back without a container, in a folder whose name holds spaces and Persian
  it("keeps files as they are, and puts them back", async () => {
    const kept = await changes().files(root, ["notes.txt", "texts/\u06cc\u06a9.txt", "new/deep.txt"]);
    if (!kept.ok) throw new Error(kept.reason);
    expect(kept.files).toEqual([{ path: "notes.txt", sha256: sha("one\n") }, { path: "texts/\u06cc\u06a9.txt", sha256: sha("\u0633\u0644\u0627\u0645\n") }, { path: "new/deep.txt", sha256: null }]);
    writeFileSync(at("notes.txt"), "two\n");
    rmSync(at("texts"), { recursive: true });
    mkdirSync(at("new"));
    writeFileSync(at("new", "deep.txt"), "made\n");
    const put = await changes().put(root, kept.files, (hash) => kept.contents.get(hash) ?? Buffer.alloc(0));
    if (!put.ok) throw new Error(put.reason);
    expect(put.put.map((file) => file.replaced).sort()).toEqual([null, sha("made\n"), sha("two\n")].sort());
    expect(read("notes.txt")).toBe("one\n");
    expect(read("texts", "\u06cc\u06a9.txt")).toBe("\u0633\u0644\u0627\u0645\n");
    expect(existsSync(at("new", "deep.txt"))).toBe(false);
    // Nothing of JUNO's own is left beside them.
    expect(readdirSync(project).sort()).toEqual(["new", "notes.txt", "texts"]);
  });

  // proves D-685: a file that holds something else than JUNO's record says is left alone, and every other with it
  it("changes nothing when somebody changed a file since", async () => {
    writeFileSync(at("notes.txt"), "his\n");
    writeFileSync(at("b.txt"), "ai\n");
    const put = await changes().put(root, [{ path: "b.txt", sha256: null, now: sha("ai\n") }, { path: "notes.txt", sha256: sha("one\n"), now: sha("ai too\n") }], () => Buffer.from("one\n"));
    expect(put).toMatchObject({ ok: false, changed: false, touched: ["notes.txt"] });
    expect(read("notes.txt")).toBe("his\n");
    expect(read("b.txt")).toBe("ai\n");
  });

  // proves D-684: in his own project a file keeps what it could do (run as a program), and a new one is his as any other
  it.skipIf(statMode() === null)("keeps a file's mode", async () => {
    chmodSync(at("notes.txt"), 0o755);
    const put = await changes().put(root, [{ path: "notes.txt", sha256: sha("back\n") }], () => Buffer.from("back\n"));
    expect(put.ok).toBe(true);
    expect(statSync(at("notes.txt")).mode & 0o777).toBe(0o755);
  });

  // proves D-683, D-685: a name that only changed its letter case comes back under its first spelling
  it("undoes a change of letter case", async () => {
    renameSync(at("notes.txt"), at("Notes.txt"));
    const put = await changes().put(root, [{ path: "notes.txt", sha256: sha("one\n"), now: null }, { path: "Notes.txt", sha256: null, now: sha("one\n") }], () => Buffer.from("one\n"));
    if (!put.ok) throw new Error(put.reason);
    expect(readdirSync(project).sort()).toEqual(["notes.txt", "texts"]);
    expect(read("notes.txt")).toBe("one\n");
  });

  // proves D-228 without a container: a link to a folder outside is never followed, and nothing outside is touched
  it("never goes through a link", async () => {
    symlinkSync(dir, at("away"), "junction");
    const kept = await changes().files(root, ["away/outside.txt"]);
    expect(kept).toMatchObject({ ok: false });
    const put = await changes().put(root, [{ path: "away/outside.txt", sha256: null }], () => Buffer.alloc(0));
    expect(put).toMatchObject({ ok: false, changed: false });
    expect(readFileSync(join(dir, "outside.txt"), "utf8")).toBe("outside\n");
    const scanned = await changes().scan(root, { ignore: [], gitignore: false, known: {}, content: true });
    if (!scanned.ok) throw new Error(scanned.reason);
    expect(scanned.files.map((file) => file.path).sort()).toEqual(["notes.txt", "texts/\u06cc\u06a9.txt"].sort());
    expect(scanned.uncaptured.map((item) => item.path)).toEqual(["away"]);
  });

  // proves D-228's identity check on every system: another folder put in the project's place is refused
  it("refuses a folder that is not the one JUNO opened", async () => {
    const answer = await ownCopy()({ op: "files", workspace: work, root, dev: "1", ino: "1", input: JSON.stringify({ paths: ["notes.txt"], limits: { entries: 10, bytes: 1_000 } }) });
    expect(answer.stdout).toContain("is not the one JUNO opened");
  });

  // proves P3A-R3 for a whole folder: checkpoint, change, restore; the folder as it stood is kept beside it
  it("takes a whole folder's checkpoint and puts it back", async () => {
    const sealed = new SealedWorkspace(work, ownCopy());
    const taken = await sealed.checkpoint(root);
    if (!taken.ok) throw new Error(taken.reason);
    writeFileSync(at("notes.txt"), "two\n");
    const restored = await sealed.restore(root, taken.snapshot.manifest, (hash) => taken.snapshot.contents.get(hash) ?? Buffer.alloc(0));
    if (!restored.ok) throw new Error(restored.reason);
    expect(read("notes.txt")).toBe("one\n");
    expect(readFileSync(join(work, (restored.kept ?? "").slice("/work/".length), "notes.txt"), "utf8")).toBe("two\n");
  });

  // proves D-684: one process a request; past its limit the system ends it, and that is no answer
  it("ends the program at its limit", async () => {
    const kept = await new SealedChanges(new SealedWorkspace(work, ownCopy(1))).files(root, ["notes.txt"]);
    expect(kept).toMatchObject({ ok: false, reason: expect.stringContaining("did not answer") });
  });
});

describe("where checkpoints run (D-684)", () => {
  // proves THE choice: his own folder needs no container; his word decides otherwise
  it("runs in JUNO's own program for a folder of its own account", () => {
    expect(undoRunsIn(work)).toBe("program");
    expect(undoRunsIn(work, "container")).toBe("container");
    expect(undoRunsIn(join(dir, "missing"))).toBe(platform().accounts.separate ? "container" : "program");
  });
});

/** The mode bits a file can be given here, or null where the system has none. */
function statMode(): number | null {
  return platform().accounts.separate || platform().system === "macOS" ? 0o755 : null;
}
