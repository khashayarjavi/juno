import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { loadRegistryEntry } from "../../registry/src/index.js";
import { lockResources } from "../src/boundary.js";
import type { CanonicalPaths } from "../src/canonical.js";
import { MemoryLockTable, NO_LOCKS, type Resource, acquire, backoffMs, contends, release, starved, tryAcquire } from "../src/locks.js";

/** Slice 2 Increment 6 (§3.3, D-292, D-442): the lock table, the one place that decides contention and deadlock. */

const path = (value: string): Resource => ({ kind: "path", path: value });
const exact = (key: string): Resource => ({ kind: "exact", key });

describe("§3.3: locks key on resolved resources, and contention is containment", () => {
  // proves §3.3: grants on /repo/src and /repo reach the same files: a lock on a file under /repo/src and one on /repo
  // contend (a lock keyed on selectors would not); siblings and look-alike prefixes do not
  it("contends by containment for paths, by whole segments", () => {
    expect(contends(path("/repo/src/a.ts"), path("/repo"))).toBe(true);
    expect(contends(path("/repo"), path("/repo/src/a.ts"))).toBe(true);
    expect(contends(path("/repo/src/a.ts"), path("/repo/src/a.ts"))).toBe(true);
    expect(contends(path("/repo/src"), path("/repo/srcx"))).toBe(false);
    expect(contends(path("/repo/a"), path("/repo/b"))).toBe(false);
  });

  // proves §3.3: non-hierarchical resources contend on exact match only; a path never contends with an exact key
  it("contends by equality for hosts and record ids", () => {
    expect(contends(exact("api.example.com:443"), exact("api.example.com:443"))).toBe(true);
    expect(contends(exact("api.example.com:443"), exact("api.example.com:8443"))).toBe(false);
    expect(contends(exact("record-1"), path("/record-1"))).toBe(false);
  });

  // proves §3.3, D-442: a resource that cannot be resolved before the call contends with every lock (fail-closed)
  it("lets an unresolved resource contend with every lock", () => {
    const unresolved: Resource = { kind: "unresolved", capability: "shell.run" };
    for (const other of [path("/anything"), exact("host:1"), { kind: "unresolved" as const, capability: "fs.write" }]) {
      expect(contends(unresolved, other)).toBe(true);
      expect(contends(other, unresolved)).toBe(true);
    }
  });

  // proves §3.3, property test: contention is symmetric
  it("is symmetric", () => {
    const resource = fc.oneof(
      fc.array(fc.constantFrom("a", "b", "src", "repo"), { minLength: 1, maxLength: 4 }).map((parts) => path(`/${parts.join("/")}`)),
      fc.constantFrom("h:1", "h:2", "r1").map(exact),
      fc.constantFrom("x", "y").map((capability): Resource => ({ kind: "unresolved", capability })),
    );
    fc.assert(fc.property(resource, resource, (a, b) => contends(a, b) === contends(b, a)), { numRuns: 300 });
  });
});

describe("§3.3: acquisition, waits, deadlock and release", () => {
  // proves §3.3: a call acquires all its resources or none; a holder never contends with itself; once released, the
  // other holder acquires
  it("acquires all or none, and releases on completion", () => {
    let state = acquire(NO_LOCKS, "task-a", [path("/repo")]).state;
    const second = acquire(state, "task-b", [path("/other"), path("/repo/src/f")]);
    expect(second.result).toEqual({ ok: false, blockers: ["task-a"], deadlock: false });
    expect(second.state.held.filter((lock) => lock.holder === "task-b")).toEqual([]);
    expect(acquire(state, "task-a", [path("/repo/src/f")]).result).toEqual({ ok: true });
    state = release(second.state, "task-a");
    const third = acquire(state, "task-b", [path("/other"), path("/repo/src/f")]);
    expect(third.result).toEqual({ ok: true });
    expect(third.state.waits).toEqual({});
  });

  // proves §3.3 (`resource_deadlock`): two tasks each holding what the other wants: the second wait closes a cycle
  it("finds a two-task cycle when the second wait closes it", () => {
    let state = acquire(NO_LOCKS, "task-a", [path("/x")]).state;
    state = acquire(state, "task-b", [path("/y")]).state;
    const first = acquire(state, "task-a", [path("/y")]);
    expect(first.result).toEqual({ ok: false, blockers: ["task-b"], deadlock: false });
    const second = acquire(first.state, "task-b", [path("/x")]);
    expect(second.result).toEqual({ ok: false, blockers: ["task-a"], deadlock: true });
  });

  // proves §3.3, §6.4: a released holder (park, abort, TTL) holds nothing and waits on no one
  it("releases every lock and the wait", () => {
    let state = acquire(NO_LOCKS, "task-a", [path("/x"), exact("h:1")]).state;
    state = acquire(state, "task-b", [path("/x")]).state;
    state = release(release(state, "task-a"), "task-b");
    expect(state).toEqual({ held: [], waits: {} });
  });
});

describe("D-292, §3.3: starvation and backoff", () => {
  // proves D-292: blocked time threatens the TTL once the task has waited longer than it has left, and not before
  it("starves only once the task has waited longer than it has left", () => {
    expect(starved(0, 100, 49)).toBe(false);
    expect(starved(0, 100, 50)).toBe(false);
    expect(starved(0, 100, 51)).toBe(true);
  });

  // proves §3.3: bounded exponential backoff with jitter: between half and all of a ceiling that doubles, never above
  // the cap
  it("backs off exponentially, with jitter, within its bound", () => {
    expect(backoffMs(0, () => 0)).toBe(50);
    expect(backoffMs(0, () => 0.999)).toBeLessThanOrEqual(100);
    expect(backoffMs(3, () => 0)).toBe(400);
    for (let attempt = 0; attempt < 40; attempt += 1) expect(backoffMs(attempt, () => 0.999)).toBeLessThanOrEqual(10_000);
  });
});

const SHELL_RUN = loadRegistryEntry(fileURLToPath(new URL("../../registry/definitions/shell.run.json", import.meta.url)));
const FILE_WRITE = loadRegistryEntry(fileURLToPath(new URL("../../registry/definitions/fs.file.write.json", import.meta.url)));
const resolved = (pairs: Record<string, string | null>): CanonicalPaths => new Map(Object.entries(pairs).map(([raw, canonical]) => [raw, canonical === null ? { ok: false as const, reason: "no such path" } : { ok: true as const, canonical }]));

describe("§3.3, D-445: the resources a call locks (`lockResources`, the one reading)", () => {
  // proves §3.3 ("`read` does not lock"; locks only for `write` and `irreversible`)
  it("locks nothing for a read or an external call", () => {
    expect(lockResources(SHELL_RUN, { program: "/usr/bin/cat", argv: ["a.txt"], cwd: "/work/p" }, resolved({ "/work/p": "/work/p", "/work/p/a.txt": "/work/p/a.txt" }))).toEqual([]);
    const external = { ...SHELL_RUN, capability: { ...SHELL_RUN.capability, side_effect: "external" as const } };
    expect(lockResources(external, { program: "/usr/bin/cat", argv: ["a.txt"], cwd: "/work/p" }, resolved({}))).toEqual([]);
  });

  // proves §3.3 ("absolute normalized paths with symlinks resolved"): a write locks the canonical form of every path it
  // names (its working folder and its operands), never a program's flag, and never the raw text it was written as
  it("locks the canonical path of each path a write names, and no flag", () => {
    const writer = { ...SHELL_RUN, capability: { ...SHELL_RUN.capability, side_effect: "write" as const } };
    expect(lockResources(writer, { program: "/usr/bin/cat", argv: ["-n", "a.txt"], cwd: "/work/link" }, resolved({ "/work/link": "/work/p/src", "/work/link/a.txt": "/work/p/src/a.txt" }))).toEqual([
      { kind: "path", path: "/work/p/src" },
      { kind: "path", path: "/work/p/src/a.txt" },
    ]);
    expect(lockResources(FILE_WRITE, { path: "/work/p/out.txt", content: "x" }, resolved({ "/work/p/out.txt": "/work/p/out.txt" }))).toEqual([{ kind: "path", path: "/work/p/out.txt" }]);
  });

  // proves §3.3 ("Resources that cannot be resolved to a canonical form before invocation are treated as contending with
  // everything", D-442): a path with no canonical form, a target that is no path, and a write naming no target at all
  // each lock an unresolved resource, which contends with every other lock
  it("locks an unresolved resource for anything it cannot resolve, contending with every lock", () => {
    const unresolved: Resource = { kind: "unresolved", capability: "fs.file.write" };
    expect(lockResources(FILE_WRITE, { path: "/work/p/gone/out.txt", content: "x" }, resolved({ "/work/p/gone/out.txt": null }))).toEqual([unresolved]);
    const record = { ...FILE_WRITE, capability: { ...FILE_WRITE.capability, interface: { ...FILE_WRITE.capability.interface, path: { type: { kind: "string" as const }, role: "data" as const, data_effect: "target" as const } } } };
    expect(lockResources(record, { path: "record-7", content: "x" }, resolved({}))).toEqual([unresolved]);
    const blind = { ...FILE_WRITE, capability: { ...FILE_WRITE.capability, interface: { content: FILE_WRITE.capability.interface["content"] as never } } };
    expect(lockResources(blind, { content: "x" }, resolved({}))).toEqual([unresolved]);
    for (const other of [path("/elsewhere"), exact("host:443"), unresolved]) expect(contends(unresolved, other)).toBe(true);
  });
});

describe("D-289, D-444: hook and gateway calls never wait; a memory table contends like the shared one", () => {
  // proves D-289 ("denied with its reason rather than held"): a try that cannot take its locks records no wait, so it can
  // close no cycle and holds nothing; one that can takes them all
  it("takes everything or nothing, recording no wait", () => {
    const held = acquire(NO_LOCKS, "runner/task-1", [path("/repo/src")]).state;
    const denied = tryAcquire(held, "hook/session-1", [path("/repo/src/a.ts")]);
    expect(denied.result).toEqual({ ok: false, blockers: ["runner/task-1"], deadlock: false });
    expect(denied.state).toBe(held);
    expect(tryAcquire(held, "hook/session-1", [path("/repo/docs")]).result).toEqual({ ok: true });
  });

  // proves D-444: a runner given no shared store keeps its table in memory, with the same rule
  it("keeps a table in memory that contends by the same rule", () => {
    const table = new MemoryLockTable("runner");
    expect(table.holder("task-1")).toBe("runner/task-1");
    expect(table.change((state) => ({ ...acquire(state, table.holder("task-1"), [path("/repo")]), value: null }))).toBeNull();
    expect(table.change((state) => { const next = acquire(state, table.holder("task-2"), [path("/repo/a")]); return { state: next.state, value: next.result }; })).toEqual({ ok: false, blockers: ["runner/task-1"], deadlock: false });
    table.change((state) => ({ state: release(state, "runner/task-1"), value: null }));
    expect(table.read().held).toEqual([]);
  });
});
