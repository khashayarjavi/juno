import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseSource } from "../support/source-tree.js";

/**
 * Director ruling D-464 item 1 (D-460's note N1; D-413): which scan gets a content-scan worker is decided by one
 * function, `pump` (packages/enforcement/src/content-scan.ts). No other code hands a scan a worker. The source itself is
 * parsed, as D-342's, D-364's and D-462's tests read the source, so a second hand-out path fails the build wherever it is
 * written. A hand-out, in every form it can take in that file:
 *
 * 1. running a scan on a worker: a call of `run(scan, worker)`. Every reference to `run` is a call, written inside
 *    `pump`; `run` is never read as a value (an alias or a callback would be a second path).
 * 2. starting a worker for waiting scans: a call of `start()`, likewise only inside `pump`.
 * 3. taking a worker from the idle list: outside `pump`, the idle list is only ever given workers back (`idle.push`).
 * 4. choosing the order: outside `pump`, the queue is only ever joined at its back (`queue.push`), and only by
 *    `ContentScanner.scan`, so no scan is moved ahead of an older one.
 * 5. sending a scan's content to a thread: `postMessage` is called only inside `run`, and a worker thread is made only
 *    inside `start` (`new Worker`).
 * 6. reaching any of these from another file: none of `pump`, `run`, `start`, `idle` or `queue` is exported, and no other
 *    source in any package names `worker_threads`, so no other module can make a scan worker of its own.
 *
 * Every rule is shown to fail on a planted second path (below), so the test cannot pass vacuously.
 */

const packages = new URL("../../packages/", import.meta.url).pathname;
const SCANNER = "enforcement/src/content-scan.ts";

type Finding = { readonly rule: string; readonly line: number; readonly text: string };

/** The names a second hand-out path would have to reach; none may leave the file. */
const PRIVATE = ["pump", "run", "start", "idle", "queue"] as const;

/** The top-level function declaration named `name`, if the file has exactly one. */
function topFunction(file: ts.SourceFile, name: string): ts.FunctionDeclaration | undefined {
  const found = file.statements.filter((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name);
  return found.length === 1 ? found[0] : undefined;
}

/** Whether `node` is written inside `container` (lexically: a closure written there is that function's code). */
function inside(node: ts.Node, container: ts.Node | undefined): boolean {
  if (container === undefined) return false;
  for (let at: ts.Node | undefined = node; at !== undefined; at = at.parent) if (at === container) return true;
  return false;
}

/** `ContentScanner.scan`, the one place a scan joins the queue. */
function scanMethod(file: ts.SourceFile): ts.MethodDeclaration | undefined {
  for (const statement of file.statements) {
    if (!ts.isClassDeclaration(statement) || statement.name?.text !== "ContentScanner") continue;
    for (const member of statement.members) if (ts.isMethodDeclaration(member) && ts.isIdentifier(member.name) && member.name.text === "scan") return member;
  }
  return undefined;
}

/** Whether a top-level statement exports anything (a modifier, an `export { … }` clause, `export default`, `export =`). */
function exportedNames(file: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  for (const statement of file.statements) {
    const exported = ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true;
    if (exported && (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name !== undefined) out.add(statement.name.text);
    if (exported && ts.isVariableStatement(statement)) for (const d of statement.declarationList.declarations) if (ts.isIdentifier(d.name)) out.add(d.name.text);
    if (ts.isExportDeclaration(statement) && statement.exportClause !== undefined && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) out.add((element.propertyName ?? element.name).text);
    }
    if (ts.isExportAssignment(statement) && ts.isIdentifier(statement.expression)) out.add(statement.expression.text);
  }
  return out;
}

/** Every way the scanner's source hands a scan a worker other than through `pump`, by the rules above. */
function handOutFindings(text: string): Finding[] {
  const file = parseSource(SCANNER, text, ts.ScriptKind.TS);
  const findings: Finding[] = [];
  const at = (rule: string, node: ts.Node): void => {
    findings.push({ rule, line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, text: node.getText(file).slice(0, 120) });
  };
  const pump = topFunction(file, "pump");
  const run = topFunction(file, "run");
  const start = topFunction(file, "start");
  const scan = scanMethod(file);
  for (const [name, node] of [["pump", pump], ["run", run], ["start", start], ["ContentScanner.scan", scan]] as const) {
    if (node === undefined) findings.push({ rule: `exactly one ${name} is declared`, line: 0, text: "" });
  }
  for (const name of exportedNames(file)) if ((PRIVATE as readonly string[]).includes(name)) findings.push({ rule: `${name} is not exported`, line: 0, text: name });

  /** The callee position: `name(...)` itself, not an argument, an alias or a property. */
  const isCallee = (id: ts.Identifier): boolean => ts.isCallExpression(id.parent) && id.parent.expression === id;
  /** `name.method(...)`: the identifier is the object of a call of that method. */
  const isMethodCall = (id: ts.Identifier, method: string): boolean => {
    const access = id.parent;
    return ts.isPropertyAccessExpression(access) && access.expression === id && access.name.text === method && ts.isCallExpression(access.parent) && access.parent.expression === access;
  };
  /** Whether `id` is the name in a declaration (the function's or variable's own name), not a use of it. */
  const isDeclarationName = (id: ts.Identifier): boolean => {
    const parent = id.parent;
    return (ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent) || ts.isParameter(parent)) && parent.name === id;
  };
  let pumpRuns = 0;
  let pumpStarts = 0;

  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && !isDeclarationName(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
      switch (node.text) {
        case "run":
        case "start":
          if (!isCallee(node)) at(`${node.text} is only ever called, never read as a value`, node);
          else if (!inside(node, pump)) at(`only pump calls ${node.text}`, node.parent);
          else if (node.text === "run") pumpRuns += 1;
          else pumpStarts += 1;
          break;
        case "idle":
          if (!inside(node, pump) && !isMethodCall(node, "push")) at("outside pump, a worker only ever goes back to the idle list", node.parent);
          break;
        case "queue":
          if (!inside(node, pump) && !(isMethodCall(node, "push") && inside(node, scan))) at("outside pump, only ContentScanner.scan joins the queue, at its back", node.parent);
          break;
      }
    }
    if (ts.isPropertyAccessExpression(node) && node.name.text === "postMessage" && !inside(node, run)) at("only run sends a scan to a worker", node);
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === "postMessage" && !inside(node, run)) at("only run sends a scan to a worker", node);
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Worker" && !inside(node, start)) at("only start makes a worker", node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  // Not vacuous: the one hand-out exists, so a renamed or emptied pump cannot pass.
  if (pumpRuns === 0) findings.push({ rule: "pump hands scans to workers (calls run)", line: 0, text: "" });
  if (pumpStarts === 0) findings.push({ rule: "pump starts workers (calls start)", line: 0, text: "" });
  return findings;
}

/** Every package source except the scanner that names `worker_threads` (an import, a require, or the module's name). */
function otherWorkerSources(): string[] {
  const out: string[] = [];
  const walk = (folder: string): void => {
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|mts|cts|js|mjs|cjs)$/.test(entry.name) && /worker_threads/.test(readFileSync(path, "utf8"))) out.push(path.slice(packages.length));
    }
  };
  for (const pkg of readdirSync(packages, { withFileTypes: true }).filter((entry) => entry.isDirectory())) walk(join(packages, pkg.name, "src"));
  return out.filter((path) => path !== SCANNER);
}

/** The scanner's source with `before` replaced by `after` (which must be found), for a planted second path. */
function planted(source: string, before: string, after: string): string {
  expect(source.includes(before), before).toBe(true);
  return source.replace(before, after);
}

describe("D-464 item 1: only pump hands a scan a worker (D-460 N1, D-413)", () => {
  const source = readFileSync(join(packages, SCANNER), "utf8");

  // proves D-464 item 1: the scanner as built has one hand-out, pump
  it("finds no hand-out of a worker outside pump in the scanner", () => {
    expect(handOutFindings(source)).toEqual([]);
  });

  // proves D-464 item 1, rule 6: no other module can make a scan worker of its own
  it("finds no other source that makes worker threads", () => {
    expect(otherWorkerSources()).toEqual([]);
  });

  // proves the test fails when a second hand-out path is added (D-464 item 1), in every form the rules name
  it("fails on every planted second hand-out path", () => {
    const scanJoin = "      queue.push(pending);\n      pump();";
    // Each: what is planted, the rule that must catch it, the text replaced, its replacement.
    const cases: ReadonlyArray<readonly [string, string, string, string]> = [
      // Residual note D's race: a newly asked scan takes an idle worker itself, ahead of older waiting scans.
      ["a new scan takes an idle worker itself", "only pump calls run", scanJoin, "      const free = idle.pop();\n      if (free !== undefined) run(pending, free);\n      else {\n        queue.push(pending);\n        pump();\n      }"],
      ["a second function hands out workers", "only pump calls run", "/** Runs `pending` on `worker`", "function quick(pending: Pending): void {\n  const worker = idle.pop();\n  if (worker !== undefined) run(pending, worker);\n}\n\n/** Runs `pending` on `worker`"],
      ["run read as a value (an alias)", "run is only ever called, never read as a value", "/** Runs `pending` on `worker`", "const handOut = (p: Pending, w: Worker): void => run(p, w);\nconst alias = run;\n\n/** Runs `pending` on `worker`"],
      ["run passed along as a callback", "run is only ever called, never read as a value", scanJoin, "      queue.push(pending);\n      [pending].forEach((p) => idle.length > 0 && [idle[0]!].forEach((w) => run.call(null, p, w)));\n      pump();"],
      ["a scan sent to a worker outside run", "only run sends a scan to a worker", "/** Runs `pending` on `worker`", "function direct(pending: Pending, worker: Worker): void {\n  worker.postMessage({ dataClass: pending.declared, value: pending.value, patterns: pending.patterns });\n}\n\n/** Runs `pending` on `worker`"],
      ["a scan sent by an indexed postMessage", "only run sends a scan to a worker", "/** Runs `pending` on `worker`", "function direct(pending: Pending, worker: Worker): void {\n  worker[\"postMessage\"]({ value: pending.value });\n}\n\n/** Runs `pending` on `worker`"],
      ["a worker made outside start", "only start makes a worker", "/** Runs `pending` on `worker`", "function fresh(): Worker {\n  return new Worker(WORKER_SOURCE, { eval: true, workerData: { classifier: CLASSIFIER } });\n}\n\n/** Runs `pending` on `worker`"],
      ["a worker started outside pump", "only pump calls start", scanJoin, "      queue.push(pending);\n      void start().then((w) => idle.push(w));\n      pump();"],
      ["a worker taken from the idle list outside pump", "outside pump, a worker only ever goes back to the idle list", scanJoin, "      const spare = idle.splice(0, 1);\n      queue.push(pending);\n      pump();"],
      ["a new scan jumps the queue", "outside pump, only ContentScanner.scan joins the queue, at its back", scanJoin, "      queue.unshift(pending);\n      pump();"],
      ["the queue joined outside scan", "outside pump, only ContentScanner.scan joins the queue, at its back", "/** Runs `pending` on `worker`", "function enqueue(pending: Pending): void {\n  queue.push(pending);\n}\n\n/** Runs `pending` on `worker`"],
      ["run exported", "run is not exported", "function run(pending: Pending, worker: Worker): void {", "export function run(pending: Pending, worker: Worker): void {"],
      ["the idle list exported by a clause", "idle is not exported", "const idle: Worker[] = [];", "const idle: Worker[] = [];\nexport { idle as scanWorkers };"],
      ["pump renamed away", "exactly one pump is declared", "function pump(): void {", "function pumpAll(): void {"],
    ];
    for (const [name, rule, before, after] of cases) expect(handOutFindings(planted(source, before, after)).map((finding) => finding.rule), name).toContain(rule);
  });

  // proves rule 6 catches a second module that makes worker threads, by its text
  it("recognises another source naming worker_threads", () => {
    for (const text of ['import { Worker } from "node:worker_threads";', "const { Worker } = require('worker_threads');", 'await import("node:worker_threads")']) expect(/worker_threads/.test(text), text).toBe(true);
  });
});
