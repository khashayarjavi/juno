import ts from "typescript";
import { parseSource } from "./source-tree.js";

// D-465's clock-wait check, shared by its test (test/evidence/no-clock-waits.test.ts) and by the run's one parse of the
// test tree (test/support/structural-setup.ts, D-468 item 5): the rules that find a wait on the clock in a test source.

export type Finding = { readonly file: string; readonly line: number; readonly rule: string; readonly text: string };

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
  const source = parseSource(file, text);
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
