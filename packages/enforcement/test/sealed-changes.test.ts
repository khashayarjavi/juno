import { createHash } from "node:crypto";
import { chmodSync, closeSync, constants, existsSync, openSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CheckpointStore, DIR_MODE, FILE_MODE, SealedChanges, SealedWorkspace } from "../src/index.js";
import { TEST_LIMITS, testLimits, unsealedLauncher } from "./sealed.js";
// @ts-expect-error the sealed program is plain JavaScript, with no declarations
import { putFiles, setLimits } from "../src/workspace-copy.mjs";

// Phase 1 Increment 1.7 (D-546, D-547): the sealed program's two change operations, `files` (a change's files kept as
// they are before it runs) and `put` (an undo putting them back), by the very program the sealed context runs (here on
// the host, `unsealedLauncher`; the seal itself is proven in test/containers/sealed-copy.test.ts). They take only regular
// files with one name and no special bit, never follow a link, and check everything before changing anything.

let dir: string;
let work: string;
let project: string;
let store: CheckpointStore;

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const changes = (): SealedChanges => new SealedChanges(new SealedWorkspace(work, unsealedLauncher, testLimits));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-changes-"));
  work = join(dir, "work");
  project = join(work, "project");
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "notes.txt"), "notes\n");
  writeFileSync(join(project, "src", "a.ts"), "a\n");
  store = new CheckpointStore(join(dir, "checkpoints"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("files: a change's files kept before it runs (D-546)", () => {
  // proves D-546: each file's bytes and hash, a file (or a folder above it) that does not exist kept as absent
  it("keeps existing files with their bytes, and absent ones as absent", async () => {
    const kept = await changes().files("/work/project", ["notes.txt", "src/new.ts", "gone/deep/x.ts"]);
    expect(kept).toMatchObject({ ok: true, files: [{ path: "notes.txt", sha256: sha("notes\n") }, { path: "src/new.ts", sha256: null }, { path: "gone/deep/x.ts", sha256: null }] });
    expect(kept.ok && kept.contents.get(sha("notes\n"))?.toString("utf8")).toBe("notes\n");
  });

  // proves D-546 with D-157, D-228: a link on the way or as the file, a second name, a special bit, a path that is not
  // plain, or a file past the bound is never kept
  it("refuses a link, a hard link, a special bit, a climbing path and a file past the bound", async () => {
    symlinkSync(join(dir, "elsewhere"), join(project, "link"));
    symlinkSync(join(project, "notes.txt"), join(project, "notes-link"));
    linkSync(join(project, "src", "a.ts"), join(dir, "second-name"));
    writeFileSync(join(project, "big.bin"), Buffer.alloc(8 * 1024 * 1024 + 1));
    writeFileSync(join(project, "setuid"), "x");
    chmodSync(join(project, "setuid"), 0o4755);
    for (const [path, why] of [["link/x.ts", "symbolic link"], ["notes-link", "symbolic link"], ["src/a.ts", "hard link"], ["big.bin", "bytes"], ["setuid", "set-user-ID"], ["../outside", "not a plain path"], ["src", "folder"]] as const) {
      expect(await changes().files("/work/project", [path]), path).toMatchObject({ ok: false, reason: expect.stringContaining(why) });
    }
    expect(await changes().files("/work/project", ["notes.txt", "notes.txt"])).toMatchObject({ ok: false, reason: expect.stringContaining("named twice") });
  });
});

describe("put: an undo puts files back (D-547)", () => {
  async function keep(paths: readonly string[]) {
    const kept = await changes().files("/work/project", paths);
    if (!kept.ok) throw new Error(kept.reason);
    for (const bytes of kept.contents.values()) store.put(bytes);
    return kept.files;
  }

  // proves D-547: each file goes back to its kept bytes with FILE_MODE (folders made again with DIR_MODE), a file that
  // was absent is removed, and what each replaced is answered with its bytes
  it("puts kept files back, removes made ones, and answers what each replaced", async () => {
    const files = await keep(["notes.txt", "src/a.ts", "made/new.ts"]);
    writeFileSync(join(project, "notes.txt"), "changed\n");
    rmSync(join(project, "src"), { recursive: true });
    mkdirSync(join(project, "made"));
    writeFileSync(join(project, "made", "new.ts"), "new\n");
    const put = await changes().put("/work/project", files, (hash) => store.get(hash));
    expect(put).toMatchObject({ ok: true, put: [{ path: "notes.txt", replaced: sha("changed\n") }, { path: "src/a.ts", replaced: null }, { path: "made/new.ts", replaced: sha("new\n") }] });
    expect(put.ok && put.contents.get(sha("changed\n"))?.toString("utf8")).toBe("changed\n");
    expect(readFileSync(join(project, "notes.txt"), "utf8")).toBe("notes\n");
    expect(lstatSync(join(project, "notes.txt")).mode & 0o7777).toBe(FILE_MODE);
    expect(readFileSync(join(project, "src", "a.ts"), "utf8")).toBe("a\n");
    expect(lstatSync(join(project, "src")).mode & 0o7777).toBe(DIR_MODE);
    expect(existsSync(join(project, "made", "new.ts"))).toBe(false);
  });

  // proves D-547 with D-228 (fail closed, nothing changed): a link planted where a kept file was, or as a folder on its
  // way, or a second name, refuses the whole put before any file is touched; the link's target is never written
  it("refuses, changing nothing, when a link or a second name stands where a file goes back", async () => {
    const files = await keep(["notes.txt", "src/a.ts"]);
    writeFileSync(join(project, "notes.txt"), "changed\n");
    writeFileSync(join(dir, "target"), "target\n");
    rmSync(join(project, "src"), { recursive: true });
    symlinkSync(dir, join(project, "src"));
    expect(await changes().put("/work/project", files, (hash) => store.get(hash))).toMatchObject({ ok: false, changed: false, reason: expect.stringContaining("symbolic link") });
    expect(readFileSync(join(project, "notes.txt"), "utf8")).toBe("changed\n");
    rmSync(join(project, "src"));
    mkdirSync(join(project, "src"));
    symlinkSync(join(dir, "target"), join(project, "src", "a.ts"));
    expect(await changes().put("/work/project", files, (hash) => store.get(hash))).toMatchObject({ ok: false, changed: false });
    rmSync(join(project, "src", "a.ts"));
    linkSync(join(dir, "target"), join(project, "src", "a.ts"));
    expect(await changes().put("/work/project", files, (hash) => store.get(hash))).toMatchObject({ ok: false, changed: false, reason: expect.stringContaining("hard link") });
    expect(readFileSync(join(dir, "target"), "utf8")).toBe("target\n");
    expect(readFileSync(join(project, "notes.txt"), "utf8")).toBe("changed\n");
  });

  // proves D-547: content that does not match its hash is refused before anything changes
  it("refuses content that does not match its hash", async () => {
    const files = await keep(["notes.txt"]);
    writeFileSync(join(project, "notes.txt"), "changed\n");
    expect(await changes().put("/work/project", files, () => Buffer.from("forged\n"))).toMatchObject({ ok: false, changed: false, reason: expect.stringContaining("does not match its hash") });
    expect(readFileSync(join(project, "notes.txt"), "utf8")).toBe("changed\n");
  });
});

describe("put: an undo that stops part way loses nothing (D-547)", () => {
  // proves D-547: when a put stops after moving a file out of the way, it answers the files put back so far and the bytes
  // of every file it moved (one moved and not yet replaced included), so the undo keeps them in the store and journals them
  it("answers what it put back and the bytes it moved when the folder changes under it", () => {
    writeFileSync(join(project, "b.txt"), "b now\n");
    const kept = Buffer.from("a before\n");
    const fd = openSync(project, constants.O_RDONLY | constants.O_DIRECTORY);
    try {
      setLimits(TEST_LIMITS);
      const planned = putFiles(fd, [{ path: "src/a.ts", sha256: sha("a before\n") }, { path: "b.txt", sha256: null }, { path: "notes.txt", sha256: null }], () => kept, { mayChange: () => true }) as { change: () => unknown };
      // Between the check and the change, notes.txt becomes a folder: the put stops there.
      rmSync(join(project, "notes.txt"));
      mkdirSync(join(project, "notes.txt"));
      let thrown: unknown;
      try {
        planned.change();
      } catch (error: unknown) {
        thrown = error;
      }
      const partial = (thrown as { partial: { put: { path: string; replaced: string | null }[]; contents: Map<string, Buffer> } }).partial;
      expect(partial.put).toEqual([{ path: "src/a.ts", replaced: sha("a\n") }, { path: "b.txt", replaced: sha("b now\n") }]);
      expect([...partial.contents.keys()].sort()).toEqual([sha("a\n"), sha("b now\n")].sort());
      expect(readFileSync(join(project, "src", "a.ts"), "utf8")).toBe("a before\n");
      expect(existsSync(join(project, "b.txt"))).toBe(false);
    } finally {
      closeSync(fd);
    }
  });
});
