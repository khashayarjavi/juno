import { expect, it } from "vitest";
import { runConformance } from "../../packages/engine/src/index.js";
import { openSubject } from "../../packages/open/test/open-conformance.js";

// Engine `open` against the real OpenCode program (Phase 0 Increment 0.5; D-502; docs/evidence/phase-0-open.md): the
// whole Engine conformance suite, with the real `opencode serve` loading JUNO's governor plugin and talking to the
// scripted model on the loopback address. No provider, no key, no network beyond this machine. Not part of CI (CI does
// not install the OpenCode program; it runs the same suite on the scripted fake OpenCode). `JUNO_OPENCODE_PROGRAM`: the
// absolute path of the `opencode` program (OpenCode 2.5.1 was proven).

it("passes the Engine conformance suite on the real OpenCode program", async () => {
  if (process.env["CI"] !== undefined || process.env["GITHUB_ACTIONS"] !== undefined) throw new Error("the open proof never runs in CI (D-002)");
  const program = process.env["JUNO_OPENCODE_PROGRAM"];
  if (program === undefined) throw new Error("set JUNO_OPENCODE_PROGRAM to the absolute path of the opencode program");
  const report = await runConformance(openSubject({ program }));
  for (const result of report.results) process.stdout.write(`${result.passed ? "PASS" : "FAIL"} ${result.property}: ${result.detail}\n`);
  expect(report.results.filter((result) => !result.passed)).toEqual([]);
});
