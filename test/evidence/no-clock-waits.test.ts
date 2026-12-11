import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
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

const root = new URL("../../", import.meta.url).pathname;

/** Every test source: everything under `test/` and every package's `test/` folder. */
function testSources(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (folder: string): void => {
    let entries;
    try {
      entries = readdirSync(join(root, folder), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|mts|cts|js|mjs|cjs)$/.test(entry.name)) out.set(path, readFileSync(join(root, path), "utf8"));
    }
  };
  walk("test");
  for (const pkg of readdirSync(join(root, "packages"), { withFileTypes: true }).filter((entry) => entry.isDirectory())) walk(`packages/${pkg.name}/test`);
  return out;
}

type Finding = { readonly file: string; readonly line: number; readonly rule: string; readonly text: string };

const WAIT_FOR = /^(vi|vitest)\.(waitFor|waitUntil)$/;
const TIMER = /^(globalThis\.|timers\.)?(setTimeout|setInterval)$/;
const TIMERS_MODULE = /^["'](node:)?timers(\/promises)?["']$/;
const CLOCK = /\bDate\.now\(\)|\bperformance\.now\(\)/;
const LOOP_TURN = /\bsetImmediate\b|\bturnOfLoop\(/;

/** The rules above, over one source; code in strings and template literals is never parsed as code. */
export function findClockWaits(file: string, text: string): Finding[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: Finding[] = [];
  const add = (node: ts.Node, rule: string): void => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    found.push({ file, line, rule, text: node.getText(source) });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(source);
      if (WAIT_FOR.test(callee)) add(node, "vi.waitFor");
      if (TIMER.test(callee)) add(node, "timer");
    }
    // A timer passed along without being called (`const sleep = setTimeout`, `{ wait: setTimeout }`).
    if (ts.isIdentifier(node) && /^(setTimeout|setInterval)$/.test(node.text) && !(ts.isCallExpression(node.parent) && node.parent.expression === node) && !ts.isPropertyAccessExpression(node.parent) && !ts.isImportSpecifier(node.parent)) add(node, "timer");
    if (ts.isImportDeclaration(node) && TIMERS_MODULE.test(node.moduleSpecifier.getText(source))) add(node, "timers module");
    if (ts.isCallExpression(node) && node.expression.getText(source) === "import" && node.arguments[0] !== undefined && TIMERS_MODULE.test(node.arguments[0].getText(source))) add(node, "timers module");
    if (ts.isWhileStatement(node) || ts.isDoStatement(node)) {
      if (CLOCK.test(node.expression.getText(source))) add(node, "clock loop");
      if (LOOP_TURN.test(node.statement.getText(source)) || LOOP_TURN.test(node.expression.getText(source))) add(node, "turn loop");
    }
    if (ts.isForStatement(node)) {
      if (node.condition !== undefined && CLOCK.test(node.condition.getText(source))) add(node, "clock loop");
      if (LOOP_TURN.test(node.statement.getText(source))) add(node, "turn loop");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * The only exceptions, each by file, rule and a piece of its text, with why it is no wait on the system under test.
 * Every entry must still match something (an exception for code that is gone fails too).
 */
const EXCEPTIONS: readonly { readonly file: string; readonly rule: string; readonly text: string; readonly why: string }[] = [
  ...["test/containers/stale-lock/driver.mjs", "test/containers/remedies-systemd/holder.mjs"].flatMap((file) => [
    { file, rule: "timer", text: "setInterval(() => undefined, 60_000)", why: "keeps a stand-in program alive until the test ends it; it waits for nothing" },
    { file, rule: "timers module", text: 'from "node:timers"', why: "imports the keep-alive interval above" },
  ]),
  { file: "test/containers/sealed-copy.test.ts", rule: "clock loop", text: "while (Date.now() < until - 500)", why: "a race run for a fixed span by design (D-227's fuzz): it waits on nothing; a slower machine runs fewer rounds and never fails for it" },
  { file: "packages/enforcement/test/host-restore.test.ts", rule: "clock loop", text: "while (Date.now() < until - 200)", why: "a race run for a fixed span by design (D-227's fuzz): it waits on nothing; a slower machine runs fewer rounds and never fails for it" },
  { file: "test/acceptance/slice-2.test.ts", rule: "turn loop", text: "hookParks.push(parkHook(", why: "interleaves ten parks with the other modes' work, a turn apart; it counts parks, it polls nothing" },
  { file: "test/containers/remedies-systemd.test.ts", rule: "turn loop", text: "while (!(await check())) await turnOfLoop();", why: "systemd's user manager gives this test no event for a unit's state: read again as each read returns, with no limit of its own (D-465)" },
  { file: "test/support/events.ts", rule: "timer", text: "setTimeout", why: "never: listed only so a timer added to the event sources fails here" },
];

describe("D-465: no test waits on a clock", () => {
  // proves D-465 item 2: every wall-clock wait in every test source is gone, and a new one fails the build
  it("finds no vi.waitFor, timer, clock deadline or polling loop in any test source", () => {
    const found = [...testSources()].flatMap(([file, text]) => findClockWaits(file, text));
    const unexplained = found.filter((finding) => !EXCEPTIONS.some((exception) => exception.file === finding.file && exception.rule === finding.rule && finding.text.includes(exception.text)));
    expect(unexplained.map((finding) => `${finding.file}:${String(finding.line)} ${finding.rule}: ${finding.text.split("\n")[0] ?? ""}`)).toEqual([]);
    // Every exception still names something real (the events module's entry is the one kept for a regression).
    const used = EXCEPTIONS.filter((exception) => exception.file !== "test/support/events.ts" && found.some((finding) => exception.file === finding.file && exception.rule === finding.rule && finding.text.includes(exception.text)));
    expect(used.length).toBe(EXCEPTIONS.filter((exception) => exception.file !== "test/support/events.ts").length);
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
    ];
    for (const line of planted) expect(findClockWaits("planted.ts", `async function f() { ${line} }`), line).not.toEqual([]);
    const inStrings = ["const program = `setInterval(() => { if (Date.now() > 1) process.exit(0); }, 5);`;", 'const code = "await new Promise((r) => setTimeout(r, 5));";'];
    for (const line of inStrings) expect(findClockWaits("planted.ts", line), line).toEqual([]);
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
