import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NO_LOCKS, type Resource, acquire, backoffMs, contends, release, starved } from "../src/locks.js";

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
