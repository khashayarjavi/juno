import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type CanonicalPath, HostPathResolver, HostReadView } from "../../enforcement/src/index.js";
import { platform } from "../../platform/src/index.js";
import { PathMap } from "../src/session.js";

/**
 * Phase 3A Increment 3A.2: "File names that differ only in letter case, long paths, reserved names, links and junctions,
 * and Persian names each have tests." What the kernel judges is what the system would open: each name goes the way a tool
 * call's goes (`PathMap`, then the resolver), on the system the suite runs on.
 */
let project: string;
let outside: string;
let base: string;
beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-names-")));
  project = join(base, "project");
  outside = join(base, "outside");
  mkdirSync(project);
  mkdirSync(outside);
  writeFileSync(join(outside, "private.txt"), "private");
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

/** What the kernel is told of the file at `path`, as a tool names it: null when it lies in no workspace. */
async function judged(path: string): Promise<CanonicalPath | null> {
  const work = new PathMap([project]).toWork(path);
  if (work === null) return null;
  return (await new HostPathResolver(project).resolve([work])).get(work) ?? null;
}
/** Whether this system takes `a` and `b` for one name in the project's folder. */
function oneName(a: string, b: string): boolean {
  writeFileSync(join(project, a), "asked");
  try {
    writeFileSync(join(project, b), "asked", { flag: "wx" });
    return false;
  } catch {
    return true;
  } finally {
    for (const name of [a, b]) rmSync(join(project, name), { force: true });
  }
}

describe("names on every system (Phase 3A Increment 3A.2; D-683)", () => {
  // proves D-683: whatever letter case a call writes, the kernel judges the name the folder holds
  it("judges a name that differs only in letter case as the file it opens", async () => {
    const same = oneName("Letters.txt", "LETTERS.TXT");
    mkdirSync(join(project, "Secret"));
    writeFileSync(join(project, "Secret", "Key.txt"), "secret");
    expect(await judged(join(project, "Secret", "Key.txt"))).toMatchObject({ ok: true, canonical: "/work/Secret/Key.txt" });
    const other = await judged(join(project, "SECRET", "KEY.TXT"));
    if (same) expect(other).toMatchObject({ ok: true, canonical: "/work/Secret/Key.txt", redirected: true });
    else expect(other).toMatchObject({ ok: true, canonical: "/work/SECRET/KEY.TXT" });
    expect(other).not.toHaveProperty("folding");
  });

  // proves D-683: a rule written in another letter case than the folder's is refused, never silently without effect
  it("refuses a rule whose letter case is not the folder's own", async () => {
    mkdirSync(join(project, "Secret"));
    // Where letter case tells two files apart, a rule names exactly the file it says: there is nothing to refuse.
    if (!oneName("Letters.txt", "LETTERS.TXT")) return;
    const { files } = platform();
    expect(await files.letterCaseRefusals([{ what: "source secrets", path: join(project, "Secret") }])).toEqual([]);
    expect((await files.letterCaseRefusals([{ what: "source secrets", path: join(project, "secret") }])).join()).toMatch(/source secrets is written .*secret and stored as .*Secret/);
    expect((await files.letterCaseRefusals([{ what: "source later", path: join(project, "later") }])).join()).toMatch(/does not exist/);
  });

  // proves 3A.2: a path longer than Windows' old limit of 260 letters is judged like any other
  it("judges a path of more than 300 letters", async () => {
    const parts = Array.from({ length: 12 }, (_, index) => `a-folder-with-a-long-name-${String(index)}`);
    mkdirSync(join(project, ...parts), { recursive: true });
    writeFileSync(join(project, ...parts, "file.txt"), "deep");
    const path = join(project, ...parts, "file.txt");
    expect(path.length).toBeGreaterThan(300);
    expect(await judged(path)).toMatchObject({ ok: true, canonical: `/work/${parts.join("/")}/file.txt` });
    expect(await judged(join(project, ...parts, "new.txt"))).toMatchObject({ ok: true, canonical: `/work/${parts.join("/")}/new.txt` });
    const listed = await new HostReadView(project).list("/work", false);
    expect(listed.ok && listed.snapshot.manifest.at(-1)?.path).toBe(`${parts.join("/")}/file.txt`);
  });

  // proves D-173, D-683: a name Windows reads as a device, a stream or another file is refused there, before it is opened;
  // where it is an ordinary name, it is that file
  it.each(["CON", "nul.txt", "COM1", "lpt9.log", "note.txt.", "note.txt ", "note.txt:hidden", "what?.txt"])("opens no other file for the name %j", async (name) => {
    writeFileSync(join(project, "note.txt"), "note");
    const path = `${project}${project.includes("\\") ? "\\" : "/"}${name}`;
    const found = await judged(path);
    if (project.includes("\\")) expect(found).toBeNull();
    else expect(found).toMatchObject({ ok: true, canonical: `/work/${name}` });
    // The same name reached with the namespace's own spelling, as a command's relative word is.
    const relative = (await new HostPathResolver(project).resolve([`/work/${name}`])).get(`/work/${name}`);
    if (project.includes("\\")) expect(relative).toMatchObject({ ok: false });
    else expect(relative).toMatchObject({ ok: true, canonical: `/work/${name}` });
  });

  // proves D-157, D-168: a link to a folder (on Windows a junction, which anyone may make) leads the kernel to where it
  // leads the system, and a second name of a file is known as one
  it("follows a link or a junction to where the system goes, and knows a hard link", async () => {
    symlinkSync(outside, join(project, "way-out"), "junction");
    expect(await judged(join(project, "way-out", "private.txt"))).toMatchObject({ ok: false });
    expect(await judged(join(project, "way-out", "new.txt"))).toMatchObject({ ok: false });
    mkdirSync(join(project, "real"));
    writeFileSync(join(project, "real", "file.txt"), "x");
    symlinkSync(join(project, "real"), join(project, "way-in"), "junction");
    expect(await judged(join(project, "way-in", "file.txt"))).toMatchObject({ ok: true, canonical: "/work/real/file.txt", redirected: true });
    linkSync(join(project, "real", "file.txt"), join(project, "second.txt"));
    expect(await judged(join(project, "second.txt"))).toMatchObject({ ok: true, hardLinked: true });
  });

  // proves 3A.2: Persian names, with the joiner and the marks they are written with, are judged as they are stored
  it.each(["پروژه", "یادداشت\u200cها.txt", "گزارشِ نهایی.md"])("judges the Persian name %s", async (name) => {
    writeFileSync(join(project, name), "متن");
    expect(await judged(join(project, name))).toMatchObject({ ok: true, canonical: `/work/${name}` });
    expect(await judged(join(project, `${name}-تازه`))).toMatchObject({ ok: true, canonical: `/work/${name}-تازه` });
    const listed = await new HostReadView(project).list("/work", false);
    expect(listed.ok && listed.snapshot.manifest.map(({ path }) => path)).toEqual(["", name]);
  });

  // proves D-173: a path that does not say its drive or its root is in no workspace
  it("maps nothing that is not a whole path of this system", () => {
    const map = new PathMap([project]);
    for (const path of ["note.txt", "./note.txt", "//server/share/note.txt", "\\\\server\\share\\note.txt", "C:note.txt", "\\\\?\\C:\\note.txt", ""]) expect(map.toWork(path), path).toBeNull();
    expect(map.toWork(project)).toBe("/work");
    expect(map.toWork(join(base, "project-two", "note.txt"))).toBeNull();
  });
});
