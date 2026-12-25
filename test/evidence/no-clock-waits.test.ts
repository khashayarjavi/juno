import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, inject, it } from "vitest";
import { type Finding, findClockWaits } from "../support/clock-waits.js";
import { ROOT as root } from "../support/source-tree.js";
import { heldStep } from "../support/events.js";
import { takeViolations } from "../support/runs-settled.js";
import { harness, request, turn } from "../../packages/runner/test/helpers.js";

/**
 * Director ruling D-465, its structural half: no test may depend on how fast the machine is. A test waits for the event
 * it needs (`test/support/events.ts`: a held provider turn being asked, a journal entry, a count reached, a file
 * appearing, a clock the test fires by hand), never for a wall-clock interval. The test sources themselves are parsed, as
 * D-342's and D-364's tests read the source, so a new wall-clock wait fails the build wherever it is written:
 *
 * 1. `vi.waitFor` / `vi.waitUntil`, in any form: they poll on a clock with a time limit of their own. A test that needs
 *    to wait awaits an event source instead; none is "given an event source" by polling it.
 * 2. `setTimeout` / `setInterval` (bare, through `globalThis`, or imported from `node:timers` or `timers/promises`):
 *    a sleep or a polling interval. Code inside a string (a stand-in program a test runs) is not test code and is not
 *    read here.
 * 3. A loop whose condition reads the clock (`Date.now()`, `performance.now()`): a deadline.
 * 4. A loop that waits a turn of the event loop (`setImmediate`, `turnOfLoop`) between tries: a poll.
 *
 * Each exception is named below by file and by the text of its line or loop, with why it waits on nothing.
 *
 * Item 3 of the ruling (every run awaited or cancelled before the runner closes) is held at run time by
 * `test/support/runs-settled.ts`, which every vitest configuration loads; this file checks that each does, and that the
 * guard catches a planted close mid-run.
 */

/**
 * The only exceptions, each by file, rule and a piece of its text, with why it is no wait on the system under test.
 * Every entry must still match something (an exception for code that is gone fails too).
 */
const EXCEPTIONS: readonly { readonly file: string; readonly rule: string; readonly text: string; readonly why: string }[] = [
  ...["test/containers/stale-lock/driver.mjs", "test/containers/remedies-systemd/holder.mjs"].flatMap((file) => [
    { file, rule: "timer", text: "setInterval(() => undefined, 60_000)", why: "keeps a stand-in program alive until the test ends it; it waits for nothing" },
    { file, rule: "timers module", text: 'from "node:timers"', why: "imports the keep-alive interval above" },
  ]),
  { file: "test/acceptance/slice-2.test.ts", rule: "turn loop", text: "hookParks.push(parkHook(", why: "interleaves ten parks with the other modes' work, a turn apart; it counts parks, it polls nothing" },
  { file: "packages/enforcement/test/host-restore.test.ts", rule: "elapsed time", text: "process.hrtime.bigint() - ", why: "D-235's cost bound (operator ruling): the undo check's median on 200,000 entries under 5 ms, printed as the ruling's measurement; recorded as a residual in D-466 (0.012 ms at half a CPU in CI)" },
  { file: "packages/mediated/test/real-repository.test.ts", rule: "elapsed time", text: "process.hrtime.bigint() - started", why: "the director's 1.10 item 1: the real repository's admission time (and its fixture's write and removal) recorded on each CI shape (D-560), printed and never compared with a limit; the hang guards are sized from counted work (D-471)" },
  { file: "test/support/structural-setup.ts", rule: "elapsed time", text: "performance.now() - started", why: "the run's one parse of the test tree, timed and printed for the slow jobs' record (D-468 item 5), never compared with a limit" },
  { file: "packages/enforcement/test/queue.test.ts", rule: "elapsed time", text: "performance.now() - started", why: "measured and returned beside the step's counted work, never compared with a limit: D-322 is proven by the counts" },
  { file: "packages/mediated/test/queue-beside-hook.test.ts", rule: "elapsed time", text: "performance.now() - started", why: "D-323's latency, compared as that ruling says only with the same calls on the same machine with no step running, never with a fixed time" },
  { file: "test/containers/remedies-systemd.test.ts", rule: "turn loop", text: "while (!(await check())) await turnOfLoop();", why: "systemd's user manager gives this test no event for a unit's state: read again as each read returns, with no limit of its own (D-465)" },
  { file: "packages/platform/test/confinement.test.ts", rule: "turn loop", text: 'while (platform().liveness.held(folder, "alive.sign", mine.pipe) === true)', why: "Windows gives no event for the moment it closes what an ended program had open (D-720): asked again each turn, with no limit of its own (the test's own is the guard)" },
  { file: "packages/runner/test/own-download.test.ts", rule: "timer", text: "setTimeout(next, 80)", why: "the server's part, which is slow on purpose (D-755): it sends a byte, then another; the test waits for the download's own end" },
];

describe("D-465: no test waits on a clock", () => {
  // proves D-465 item 2: every wall-clock wait in every test source is gone, and a new one fails the build
  it("finds no vi.waitFor, timer, clock deadline or polling loop in any test source", () => {
    // The whole tree, parsed once for the run before any test (test/support/structural-setup.ts, D-468 item 5).
    const found: readonly Finding[] = inject("clockWaits");
    const unexplained = found.filter((finding) => !EXCEPTIONS.some((exception) => exception.file === finding.file && exception.rule === finding.rule && finding.text.includes(exception.text)));
    expect(unexplained.map((finding) => `${finding.file}:${String(finding.line)} ${finding.rule}: ${finding.text.split("\n")[0] ?? ""}`)).toEqual([]);
    // Every exception still names something real: an exception for code that is gone fails too.
    const unused = EXCEPTIONS.filter((exception) => !found.some((finding) => exception.file === finding.file && exception.rule === finding.rule && finding.text.includes(exception.text)));
    expect(unused).toEqual([]);
  });

  // proves the check itself: each kind of clock wait round 1 of D-465 found is planted and caught; code in a string is not
  it("catches every kind of clock wait it is planted with, and nothing in a string", () => {
    const planted = [
      "await vi.waitFor(() => expect(x).toBe(true));",
      "await vi.waitUntil(() => done);",
      "await vi.waitFor(() => expect(clock.fireOlderThan(300)).toBeGreaterThan(0), { timeout: 4_000, interval: 50 });",
      "await new Promise((resolve) => setTimeout(resolve, 50));",
      "const wait = (): Promise<void> => new Promise((resolve) => globalThis.setTimeout(resolve, 1));",
      "const sleep = setTimeout;",
      'import { setTimeout as sleep } from "node:timers/promises";',
      "const t = setInterval(() => check(), 50);",
      "while (answers.length < 3 && Date.now() < deadline) await next();",
      "for (const until = Date.now() + ms; !settled && Date.now() < until; ) await tick();",
      "for (let tries = 0; !existsSync(socket); tries += 1) await turnOfLoop();",
      "while (!ready) await new Promise((resolve) => setImmediate(resolve));",
      // Round 1 of PR #97's review: each of these got past the first version of this check.
      'const t = require("node:timers"); await new Promise((r) => t.setTimeout(r, 50));',
      'await new Promise((r) => globalThis["setTimeout"](r, 50));',
      "for (;;) { if (Date.now() - start > 50) break; await next(); }",
      "while (true) { if (performance.now() > deadline) break; await next(); }",
      'const { setTimeout: later } = await import("timers/promises");',
      "const wait = { sleep: setTimeout };",
      // Round 3 of PR #97's review: clock deadlines and elapsed times the second version missed.
      "while (new Date().getTime() < d) await next();",
      "const now = Date.now; while (now() < d) await next();",
      "const expired = () => Date.now() > d; while (!expired()) await next();",
      "function late(): boolean { return performance.now() > d; } for (;;) { if (late()) break; await next(); }",
      "const started = Date.now(); await work(); expect(Date.now() - started).toBeLessThan(5_000);",
      "const t0 = process.hrtime.bigint(); await work(); expect(Number(process.hrtime.bigint() - t0)).toBeLessThan(1e9);",
      "const at = { t: Date.now() }; expect(Date.now() - at.t).toBeLessThan(10);",
    ];
    // A date made from the clock is not a measurement of time passing.
    expect(findClockWaits("planted.ts", "const issued = new Date(Date.now() - ageMs).toISOString();")).toEqual([]);
    for (const line of planted) expect(findClockWaits("planted.ts", `async function f() { ${line} }`), line).not.toEqual([]);
    const inStrings = ["const program = `setInterval(() => { if (Date.now() > 1) process.exit(0); }, 5);`;", 'const code = "await new Promise((r) => setTimeout(r, 5));";'];
    for (const line of inStrings) expect(findClockWaits("planted.ts", line), line).toEqual([]);
    // A sleep added to the event sources every converted test waits through is caught, with no exception for that file
    // (round 1 of PR #97's review: an exception there once let it through).
    const events = readFileSync(join(root, "test/support/events.ts"), "utf8");
    expect(findClockWaits("test/support/events.ts", events)).toEqual([]);
    expect(findClockWaits("test/support/events.ts", `${events}\nexport const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));\n`)).toHaveLength(1);
    expect(EXCEPTIONS.some((exception) => exception.file === "test/support/events.ts")).toBe(false);
  });

  // proves D-465 item 3's guard is loaded by every vitest configuration (every suite `make verify` runs and every other)
  it("loads the run guard in every vitest configuration", () => {
    const configs = readdirSync(root).filter((name) => /^vitest(\..+)?\.config\.ts$/.test(name));
    expect(configs.length).toBeGreaterThanOrEqual(5);
    for (const config of configs) expect(readFileSync(join(root, config), "utf8"), config).toMatch(/setupFiles: \["test\/support\/runs-settled\.ts"\]/);
  });

  // proves D-465 item 3: a runner closed while a run it started is still in flight is caught, naming the run; the run is
  // then ended and awaited, so this check itself leaves nothing writing
  it("catches a runner closed while its run is in flight", async () => {
    const h = await harness();
    try {
      const held = heldStep();
      const { runner } = h.runner([held.step, turn([])]);
      expect((await runner.admit(request())).admitted).toBe(true);
      const running = runner.run("task-1").catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
      await held.asked;
      runner.close();
      expect(takeViolations()).toEqual([expect.stringMatching(/closed a runner while run\("task-1"\) had not ended/)]);
      held.answer(turn([]));
      expect(await running).toMatch(/closed/);
    } finally {
      h.cleanup();
    }
  });
});
