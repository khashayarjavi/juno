import { afterEach, beforeAll } from "vitest";
import type { Runner } from "../../packages/runner/src/runner.js";

/**
 * Director ruling D-465 item 3: every test awaits or cancels every run it starts before it closes the runner, so no test
 * ends with a run still writing. Loaded before every test file by each vitest configuration `make verify` runs
 * (`setupFiles`; `test/evidence/no-clock-waits.test.ts` checks that every configuration loads it).
 *
 * Every call that starts work on a runner (an admission, a run, a resume, an Override, a steer, a restore, an
 * acceptance, the estate's recovery and each run it starts) is followed to its end. A test fails, naming the call:
 * - when it closes a runner while one of that runner's calls has not ended, unless the test is proving what a close
 *   does to a call in flight (D-458) and says so first with `closesMidRun`;
 * - when it ends with any call of any runner it made not ended, whatever the reason (a failed assertion included).
 *
 * The runner is loaded once the test file's own modules are (in `beforeAll`), so a test file that replaces a module
 * (`vi.mock`, as the power-loss tests replace `node:fs`) is never given an unreplaced copy through this file.
 */

type Call = { readonly runner: Runner; readonly what: string; settled: boolean };

const calls = new Set<Call>();
const violations: string[] = [];
const closingMidRun = new WeakSet<Runner>();

/**
 * D-458's tests only: this test closes `runner` while a call of its own is in flight, to prove what the close does to
 * it. The call must still end (refused) before the test ends.
 */
export function closesMidRun(runner: Runner): void {
  closingMidRun.add(runner);
}

/** A short name for a call, for the failure message: the method and its first argument's id where it has one. */
function nameOf(method: string, args: readonly unknown[]): string {
  const first = args[0];
  const id = typeof first === "string" ? first : typeof first === "object" && first !== null && "id" in first && typeof first.id === "string" ? first.id : null;
  return id === null ? `${method}()` : `${method}(${JSON.stringify(id)})`;
}

function follow(runner: Runner, what: string, result: unknown): void {
  if (!(result instanceof Promise)) return;
  const call: Call = { runner, what, settled: false };
  calls.add(call);
  const end = (): void => {
    call.settled = true;
  };
  result.then((value: unknown) => {
    end();
    // The estate's recovery starts runs of its own (§9.1): each is followed too.
    if (what.startsWith("recoverEstate") && typeof value === "object" && value !== null && "runs" in value && Array.isArray(value.runs)) {
      for (const run of value.runs as unknown[]) follow(runner, "a run the estate's recovery started", run);
    }
  }, end);
}

const STARTS = ["admit", "run", "resume", "override", "steer", "restoreCheckpoint", "accept", "recoverEstate"] as const;
const FOLLOWED = Symbol.for("juno.d465.followed");

function followEveryRunner(runnerClass: typeof Runner): void {
  const prototype = runnerClass.prototype as unknown as Record<string | symbol, unknown>;
  if (prototype[FOLLOWED] === true) return;
  prototype[FOLLOWED] = true;
  for (const method of STARTS) {
    const original = prototype[method];
    if (typeof original !== "function") throw new Error(`D-465: Runner.${method} is not a method; runs-settled.ts must follow every call that starts work`);
    // The very promise the runner answered is returned (a test may compare two calls' promises); it is only followed.
    prototype[method] = function (this: Runner, ...args: unknown[]): unknown {
      const result: unknown = original.apply(this, args);
      follow(this, nameOf(method, args), result);
      return result;
    };
  }
  const close = prototype["close"];
  if (typeof close !== "function") throw new Error("D-465: Runner.close is not a method");
  prototype["close"] = function (this: Runner, ...args: unknown[]): unknown {
    const open = [...calls].filter((call) => call.runner === this && !call.settled);
    if (open.length > 0 && !closingMidRun.has(this)) violations.push(`the test closed a runner while ${open.map((call) => call.what).join(", ")} had not ended (D-465 item 3: await or cancel every run before closing the runner)`);
    return close.apply(this, args);
  };
}

beforeAll(async () => {
  const { Runner: runnerClass } = await import("../../packages/runner/src/runner.js");
  followEveryRunner(runnerClass);
});

afterEach(() => {
  const open = [...calls].filter((call) => !call.settled);
  if (open.length > 0) violations.push(`the test ended while ${open.map((call) => call.what).join(", ")} had not ended (D-465 item 3: no test ends with a run still writing)`);
  calls.clear();
  const found = violations.splice(0);
  if (found.length > 0) throw new Error(found.join("; "));
});

/**
 * For the structural test's self-check only: takes what this guard has found and not yet reported, so the self-check can
 * see its own planted close mid-run caught without failing itself.
 */
export function takeViolations(): string[] {
  return violations.splice(0);
}
