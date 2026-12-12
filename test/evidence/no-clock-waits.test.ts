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
const TIMER_NAME = /^(setTimeout|setInterval)$/;
const TIMERS_MODULE = /^["'`](node:)?timers(\/promises)?["'`]$/;
const CLOCK_SOURCE = String.raw`Date\.now|performance\.now|process\.hrtime(\.bigint)?|new Date\(\)\.(getTime|valueOf)`;
const CLOCK = new RegExp(`^(${CLOCK_SOURCE})$`);
const LOOP_TURN = /^(setImmediate|turnOfLoop)$/;
/**
 * D-464 (found by its 20 half-CPU watch runs: this check ran past vitest's 5 s limit in 9 of them): cheap tests before
 * each costly one, each implied by the costly test, so what is found is unchanged and only work that can find nothing is
 * skipped. A file whose text names none of the words any rule needs is not parsed. `WAIT_FOR` can only match a member
 * access named `waitFor` or `waitUntil`; the clock alias only one named `now`; `import(...)` and `require(...)` only that
 * keyword or that name; and a function can read the clock only in a file whose text names a clock source (every
 * `CLOCK_SOURCE` spelling contains one of these words). Every rule's limit and every planted case are unchanged.
 */
const WAIT_MEMBER = /^(waitFor|waitUntil)$/;
/** Every rule needs one of these words in the file's text (a source with none of them is not parsed at all). */
const ANY_RULE_TEXT = /waitFor|waitUntil|setTimeout|setInterval|timers|Date\.now|performance\.now|hrtime|getTime|valueOf|setImmediate|turnOfLoop/;
const CLOCK_TEXT = /Date\.now|performance\.now|hrtime|getTime|valueOf/;

/** A function vitest registers as a test or a hook (`it(...)`, `describe(...)`, `beforeEach(...)`): its own code, not the loop's. */
function registered(node: ts.Node, source: ts.SourceFile): boolean {
  return ts.isCallExpression(node.parent) && /^(it|test|describe|beforeEach|afterEach|beforeAll|afterAll)(\.\w+)*$/.test(node.parent.expression.getText(source));
}

/** Whether `node` calls (or names) a function matching `callee` anywhere under it, a function the loop runs (a promise's
 * executor, a callback) included, but not a test or hook it registers. */
function calls(node: ts.Node, callee: RegExp, source: ts.SourceFile): boolean {
  if (ts.isCallExpression(node) && callee.test(node.expression.getText(source))) return true;
  if (ts.isIdentifier(node) && callee.test(node.text) && !ts.isCallExpression(node.parent) && !ts.isPropertyAccessExpression(node.parent)) return true;
  return ts.forEachChild(node, (child) => (ts.isFunctionLike(child) && registered(child, source) ? undefined : calls(child, callee, source) || undefined)) ?? false;
}

/** The loop's own decisions to go on: its condition, and the condition of every `if` in its body (not in a test it registers). */
function decisions(loop: ts.IterationStatement, source: ts.SourceFile): ts.Expression[] {
  const out: ts.Expression[] = [];
  if ((ts.isWhileStatement(loop) || ts.isDoStatement(loop)) && loop.expression !== undefined) out.push(loop.expression);
  if (ts.isForStatement(loop) && loop.condition !== undefined) out.push(loop.condition);
  const walk = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && registered(node, source)) return;
    if (ts.isIfStatement(node) || ts.isConditionalExpression(node)) out.push(ts.isIfStatement(node) ? node.expression : node.condition);
    ts.forEachChild(node, walk);
  };
  walk(loop.statement);
  return out;
}

/** The names of the file's functions (declared, or a const bound to an arrow or function) that read the clock, directly
 * or through another such function, to a fixed point. */
function clockReaders(source: ts.SourceFile): string[] {
  const bodies = new Map<string, ts.Node>();
  const collect = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name !== undefined && node.body !== undefined) bodies.set(node.name.text, node.body);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) bodies.set(node.name.text, node.initializer.body);
    ts.forEachChild(node, collect);
  };
  collect(source);
  const readers = new Set<string>();
  for (let grew = true; grew; ) {
    grew = false;
    const pattern = new RegExp(`^(${[CLOCK_SOURCE, ...readers].join("|")})$`);
    for (const [name, body] of bodies) {
      if (!readers.has(name) && calls(body, pattern, source)) {
        readers.add(name);
        grew = true;
      }
    }
  }
  return [...readers];
}

/** The name a property access or an element access with a literal key names (`x.setTimeout`, `x["setTimeout"]`). */
function accessedName(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
  return undefined;
}

/** The rules above, over one source; code in strings and template literals is never parsed as code. */
export function findClockWaits(file: string, text: string): Finding[] {
  if (!ANY_RULE_TEXT.test(text)) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: Finding[] = [];
  const add = (node: ts.Node, rule: string): void => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    found.push({ file, line, rule, text: node.getText(source) });
  };
  // The file's own functions that read the clock, however deep (`const expired = () => Date.now() > d`): a call to one
  // is a clock read too.
  const readers = CLOCK_TEXT.test(text) ? clockReaders(source) : [];
  const clock = readers.length === 0 ? CLOCK : new RegExp(`^(${CLOCK_SOURCE}|${readers.join("|")})$`);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && WAIT_MEMBER.test(node.expression.name.text) && WAIT_FOR.test(node.expression.getText(source))) add(node, "vi.waitFor");
    // The clock passed along without being called (`const now = Date.now`): every later read hides behind the alias.
    if ((ts.isPropertyAccessExpression(node) && node.name.text === "now" && /^(Date\.now|performance\.now)$/.test(node.getText(source))) && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) add(node, "clock alias");
    // Elapsed time: the clock now, less a time read earlier (`Date.now() - started`): a test that compares it with a
    // limit passes or fails on how fast the machine is. A moment in the past made from it (`new Date(Date.now() - age)`,
    // a grant's issue time) is a date, not a measurement.
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.MinusToken && calls(node.left, clock, source) && (ts.isIdentifier(node.right) || ts.isPropertyAccessExpression(node.right)) && !(ts.isNewExpression(node.parent) && node.parent.expression.getText(source) === "Date")) add(node, "elapsed time");
    // A timer, however it is reached: bare (called or passed along), or as a member of anything (`globalThis.setTimeout`,
    // `timers.setInterval`, `globalThis["setTimeout"]`), called or not. Import specifiers are caught by the module rule.
    const calledAs = (callee: ts.Node): ts.Node => (ts.isCallExpression(callee.parent) && callee.parent.expression === callee ? callee.parent : callee);
    if (ts.isIdentifier(node) && TIMER_NAME.test(node.text) && !ts.isImportSpecifier(node.parent) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) && !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)) add(calledAs(node), "timer");
    const member = accessedName(node);
    if (member !== undefined && TIMER_NAME.test(member)) add(calledAs(node), "timer");
    // The timers modules, by import, dynamic import or require.
    if (ts.isImportDeclaration(node) && TIMERS_MODULE.test(node.moduleSpecifier.getText(source))) add(node, "timers module");
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require")) && node.arguments[0] !== undefined && TIMERS_MODULE.test(node.arguments[0].getText(source))) add(node, "timers module");
    // A loop that decides whether to go on by the clock (its condition, or any `if` in its body: a deadline either way),
    // or waits a turn of the event loop between tries (a poll). A test or hook the loop registers is its own code, read
    // where it stands.
    if (ts.isIterationStatement(node, false)) {
      if (decisions(node, source).some((expression) => calls(expression, clock, source))) add(node, "clock loop");
      if (calls(node.statement, LOOP_TURN, source) || decisions(node, source).some((expression) => calls(expression, LOOP_TURN, source))) add(node, "turn loop");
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
  { file: "test/acceptance/slice-2.test.ts", rule: "turn loop", text: "hookParks.push(parkHook(", why: "interleaves ten parks with the other modes' work, a turn apart; it counts parks, it polls nothing" },
  { file: "packages/enforcement/test/host-restore.test.ts", rule: "elapsed time", text: "process.hrtime.bigint() - ", why: "D-235's cost bound (operator ruling): the undo check's median on 200,000 entries under 5 ms, printed as the ruling's measurement; recorded as a residual in D-466 (0.012 ms at half a CPU in CI)" },
  { file: "packages/enforcement/test/queue.test.ts", rule: "elapsed time", text: "performance.now() - started", why: "measured and returned beside the step's counted work, never compared with a limit: D-322 is proven by the counts" },
  { file: "packages/mediated/test/queue-beside-hook.test.ts", rule: "elapsed time", text: "performance.now() - started", why: "D-323's latency, compared as that ruling says only with the same calls on the same machine with no step running, never with a fixed time" },
  { file: "test/containers/remedies-systemd.test.ts", rule: "turn loop", text: "while (!(await check())) await turnOfLoop();", why: "systemd's user manager gives this test no event for a unit's state: read again as each read returns, with no limit of its own (D-465)" },
];

describe("D-465: no test waits on a clock", () => {
  // proves D-465 item 2: every wall-clock wait in every test source is gone, and a new one fails the build
  it("finds no vi.waitFor, timer, clock deadline or polling loop in any test source", () => {
    const found = [...testSources()].flatMap(([file, text]) => findClockWaits(file, text));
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
