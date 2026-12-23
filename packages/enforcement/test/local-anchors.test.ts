import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeOutbound } from "../../registry/src/index.js";
import { anchorFiles, installedAnchors, localAnchorsOf } from "../../journal/src/index.js";
import { type AnchoringConfig, SessionLayer, type SessionLimits, anchoringOf, anchoringState, startupCheck } from "../src/index.js";
import { CopiesByHand } from "./copying.js";
import { ordinaryHost } from "./layer.js";

/**
 * P3A-R7 (D-699): every anchor is kept on this machine first and copied to the operator's public repository in the
 * background. With the real git, the real `SessionLayer.open` and `anchoringOf`, and no clock: `CopiesByHand`.
 */
const LIMITS: SessionLimits = { rejection_limit: 3, ttl: 3_600_000, budget: { tokens: 1, currency: 1, wall_clock_ms: 3_600_000, turns: 10 }, metered: ["turns", "wall_clock_ms"], clock: "from_admission" };
const GIT = "/usr/bin/git";
async function git(args: readonly string[]): Promise<string> {
  const result = await executeOutbound({ file: GIT, args });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString("utf8"));
  return result.stdout.toString("utf8");
}

let dir: string;
let remote: string;
let journal: string;
let config: AnchoringConfig;
let copies: CopiesByHand;
let said: string[];

const writePin = (pin: unknown): void => {
  writeFileSync(config.pin, JSON.stringify(pin), { mode: 0o644 });
  chmodSync(config.pin, 0o644);
};
const journals = (): unknown[] => [{ path: journal, recovery_epoch: "2020-01-01T00:00:00Z" }];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "juno-local-anchors-"));
  remote = join(dir, "public.git");
  await git(["init", "--bare", "--quiet", "--initial-branch=main", remote]);
  for (const folder of ["work", "root-owned"]) mkdirSync(join(dir, folder), { mode: 0o755 });
  mkdirSync(join(dir, "state"), { mode: 0o700 });
  journal = join(dir, "state", "journal");
  config = { journalKeyDir: join(dir, "state", "journal-key"), anchorClone: join(dir, "state", "juno-anchors"), intervalMs: 60_000, pin: join(dir, "root-owned", "anchors.json") };
  writePin({ url: remote, branch: "main", host_key_fingerprint: null, known_hosts: null, push_key: null, git: GIT, journals: journals() });
  copies = new CopiesByHand();
  said = [];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const open = (): Promise<SessionLayer> =>
  SessionLayer.open({ service: "hook", journal, workspaces: [join(dir, "work")], state: anchoringState(config), anchor: null }, { host: ordinaryHost(), notice: (line) => said.push(line), anchoring: (root, pin) => copies.of(anchoringOf(config, root, pin)) });
const admit = (layer: SessionLayer, id: string): void => {
  layer.admit(id, LIMITS, { dataClass: { sensitivity: "internal", integrity: "operator" }, actor: "test", payload: { admitted_at: new Date().toISOString(), task: { grants: ["g"] } } });
};
const published = async (): Promise<string[]> => (await git(["--git-dir", remote, "ls-tree", "-r", "--name-only", "main"])).split("\n").filter((line) => /^[0-9a-f]{64}\//.test(line)).sort();
const kept = (): string[] => anchorFiles(localAnchorsOf(config.anchorClone));

describe("P3A-R7: anchors are kept on this machine, and copied in the background (D-699)", () => {
  // proves P3A-R7: with the public repository unreachable from the first start on, a session is admitted and anchored,
  // JUNO says it once, tries later and later up to the registered longest wait, and copies everything once it answers
  it("works on while the public repository cannot be reached, says so once, and copies everything later", async () => {
    renameSync(remote, `${remote}.away`);
    const layer = await open();
    admit(layer, "session-1");
    expect(await layer.anchorPending()).toEqual([]);
    const waits: (number | null)[] = [];
    for (let tries = 0; tries < 7; tries += 1) waits.push(await copies.next());
    expect(waits).toEqual([0, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000]);
    expect(said.filter((line) => line.includes("could not be copied to your public repository"))).toHaveLength(1);
    expect(layer.session("session-1")?.stopped ?? null).toBeNull();
    admit(layer, "session-2");
    expect(await layer.anchorPending()).toEqual([]);
    expect(installedAnchors(config.anchorClone).uncopied).toBe(kept().length);

    renameSync(`${remote}.away`, remote);
    await copies.next();
    expect(await published()).toEqual(kept());
    expect(installedAnchors(config.anchorClone)).toMatchObject({ clone: true, uncopied: 0, since: null });
    expect(said.filter((line) => line.includes("answers again"))).toHaveLength(1);

    // Lost again: said again, and the copy made on this machine shows what the repository lacks.
    renameSync(remote, `${remote}.away`);
    admit(layer, "session-3");
    expect(await layer.anchorPending()).toEqual([]);
    await copies.next();
    expect(said.filter((line) => line.includes("could not be copied to your public repository"))).toHaveLength(2);
    expect(installedAnchors(config.anchorClone).uncopied).toBeGreaterThan(0);
    expect(await layer.close()).toEqual([]);

    // The next start needs no network either, and its first copy brings what was missing.
    const again = await open();
    renameSync(`${remote}.away`, remote);
    await copies.next();
    expect(await published()).toEqual(kept());
    expect(await again.close()).toEqual([]);
  }, 60_000);

  // proves P3A-R7: while the public repository takes a connection and never answers, sessions are admitted and anchored,
  // and a stop ends the copy after its registered time instead of waiting for it
  it("works and stops while the public repository never answers", async () => {
    const program = join(dir, "root-owned", "git");
    const held = join(dir, "held");
    await executeOutbound({ file: "/usr/bin/mkfifo", args: [held] });
    // Everything that reaches the repository opens a pipe nobody writes to, and so never ends by itself.
    writeFileSync(program, `#!/bin/sh\ncase " $* " in *" ls-remote "*|*" fetch "*|*" pull "*|*" push "*) exec /bin/cat '${held}';; esac\nexec ${GIT} "$@"\n`, { mode: 0o755 });
    chmodSync(program, 0o755);
    writePin({ url: remote, branch: "main", host_key_fingerprint: null, known_hosts: null, push_key: null, git: program, journals: journals() });
    const layer = await open();
    const first = copies.next();
    admit(layer, "session-1");
    expect(await layer.anchorPending()).toEqual([]);
    expect(layer.session("session-1")?.stopped ?? null).toBeNull();
    const closed = layer.close();
    await copies.due();
    expect(await copies.next()).toBe(10_000);
    expect(await closed).toEqual([]);
    await first;
    expect(kept().length).toBeGreaterThan(1);
  }, 60_000);

  // proves P3A-R7: an installation from before moves over at its first start, with no step and no network: its old
  // anchors, all in its clone, are kept on this machine from then on, and still decide whether the journal is whole
  it("moves an older installation over with no step, and its old anchors still verify", async () => {
    const before = await open();
    admit(before, "session-old");
    expect(await before.anchorPending()).toEqual([]);
    await copies.next();
    expect(await before.close()).toEqual([]);
    const old = await published();
    // An older installation has the clone and no folder of its own.
    rmSync(localAnchorsOf(config.anchorClone), { recursive: true, force: true });
    renameSync(remote, `${remote}.away`);
    const layer = await open();
    expect(kept()).toEqual(expect.arrayContaining(old));
    expect(await layer.close()).toEqual([]);
    rmSync(journal, { recursive: true, force: true });
    await expect(open()).rejects.toThrow(/disagrees with its anchors/);
  }, 60_000);

  // proves P3A-R7: the public repository is an option: a pin whose url is null names none, and nothing runs git
  it("needs no public repository at all", async () => {
    writePin({ url: null, journals: journals() });
    const layer = await open();
    admit(layer, "session-1");
    expect(await layer.anchorPending()).toEqual([]);
    expect(await copies.next()).toBeNull();
    expect(await layer.close()).toEqual([]);
    expect(existsSync(config.anchorClone)).toBe(false);
    expect(await (await open()).close()).toEqual([]);
    // A pin that names none may not say half of one.
    writePin({ url: null, branch: "main", journals: journals() });
    const refused = startupCheck({ service: "hook", journal, workspaces: [join(dir, "work")], state: anchoringState(config), anchor: null }, ordinaryHost());
    expect(refused.ok ? "" : refused.refusals.join("\n")).toMatch(/cannot be used/);
  }, 60_000);

  /** One ordinary commit in the public repository, by somebody who may push to it. */
  const pushed = async (change: (folder: string) => Promise<void> | void, add = true): Promise<void> => {
    const other = join(dir, "other");
    rmSync(other, { recursive: true, force: true });
    await git(["clone", "--quiet", "--branch", "main", remote, other]);
    await change(other);
    if (add) await git(["-C", other, "add", "--all"]);
    await git(["-C", other, "-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "--quiet", "-m", "a change"]);
    await git(["-C", other, "push", "--quiet", remote, "HEAD:main"]);
  };
  /** The sessions are stopped by a contradiction that is said as one, never as an outage. */
  const stopped = async (layer: SessionLayer): Promise<void> => {
    expect(said.filter((line) => line.includes("could not be copied"))).toEqual([]);
    expect(said.filter((line) => line.includes("do not agree"))).toHaveLength(1);
    expect(layer.session("session-1")?.stopped).toBe("anchor_disagrees");
    expect(await copies.next()).toBeNull();
    await layer.close();
  };

  // proves P3A-R7 with §3.4.1: a file that is no anchor, in the repository or on this machine, is no outage
  it.each(["the public repository", "this machine"])("stops every session when a file of %s is no anchor", async (where) => {
    const layer = await open();
    admit(layer, "session-1");
    expect(await layer.anchorPending()).toEqual([]);
    const [first = ""] = kept();
    if (where === "this machine") writeFileSync(join(localAnchorsOf(config.anchorClone), first), "not json");
    else {
      await git(["--git-dir", remote, "-c", "user.name=t", "-c", "user.email=t@localhost", "update-ref", "refs/heads/main", (await git(["--git-dir", remote, "-c", "user.name=t", "-c", "user.email=t@localhost", "commit-tree", "-m", "empty", (await git(["--git-dir", remote, "hash-object", "-w", "-t", "tree", "/dev/null"])).trim()])).trim()]);
      await pushed((other) => {
        mkdirSync(join(other, first.slice(0, 64)));
        writeFileSync(join(other, first.slice(0, 64), "000000009999.json"), "not json");
      });
    }
    await copies.next();
    await stopped(layer);
  }, 60_000);

  // proves P3A-R7 with §3.4.1: nothing else a commit adds can keep JUNO from reading the anchors, and so hide that the
  // journal was cut back: a name no file system takes, and a path too deep to write out
  it("finds a journal that was removed, whatever else the repository holds", async () => {
    const before = await open();
    admit(before, "session-1");
    expect(await before.anchorPending()).toEqual([]);
    await copies.next();
    expect(await before.close()).toEqual([]);
    const blob = (await git(["--git-dir", remote, "hash-object", "-w", "/dev/null"])).trim();
    const names = ["n".repeat(300), `${"deep/".repeat(1000)}file`];
    await pushed(async (other) => {
      for (const path of names) await git(["-C", other, "update-index", "--add", "--cacheinfo", `100644,${blob},${path}`]);
    }, false);
    expect((await git(["--git-dir", remote, "ls-tree", "-r", "--name-only", "main"])).split("\n")).toEqual(expect.arrayContaining(names));
    rmSync(journal, { recursive: true, force: true });
    rmSync(config.anchorClone, { recursive: true, force: true });
    rmSync(localAnchorsOf(config.anchorClone), { recursive: true, force: true });
    said = [];
    const layer = await open();
    admit(layer, "session-1");
    await copies.next();
    await stopped(layer);
  }, 60_000);

  // proves P3A-R7 with §3.4.1: something else at the path of the next anchor, or an anchor changed there while JUNO
  // runs, is found at the next copy
  it.each(["a link at the next anchor's path", "a changed anchor"])("stops every session at the next copy: %s", async (what) => {
    const layer = await open();
    admit(layer, "session-1");
    expect(await layer.anchorPending()).toEqual([]);
    await copies.next();
    const old = kept();
    admit(layer, "session-2");
    expect(await layer.anchorPending()).toEqual([]);
    const next = kept().find((path) => !old.includes(path)) ?? "";
    expect(next).not.toBe("");
    await pushed((other) => {
      const path = join(other, what === "a changed anchor" ? (old[0] ?? "") : next);
      mkdirSync(dirname(path), { recursive: true });
      if (what === "a changed anchor") writeFileSync(path, "{}");
      else symlinkSync("/nonexistent", path);
    });
    await copies.next();
    await stopped(layer);
  }, 60_000);

  // proves P3A-R7 with §3.4.1: an anchor file changed on this machine refuses the next start
  it("refuses a start whose anchors on this machine were changed", async () => {
    const layer = await open();
    admit(layer, "session-1");
    expect(await layer.close()).toEqual([]);
    const folder = localAnchorsOf(config.anchorClone);
    const [first = ""] = kept();
    writeFileSync(join(folder, first), JSON.stringify({ forged: true }));
    await expect(open()).rejects.toThrow(/disagrees with its anchors/);
  }, 60_000);
});
