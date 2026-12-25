import { describe, expect, it } from "vitest";
import { packageSources } from "../../../test/support/shared-sources.js";

/**
 * Phase 1 Increment 1.2 item 3 (D-413, D-516): one fact, one function across the API. A session's state, whether it can
 * continue, whether it holds a run and what a park offers are each decided by one function in `records.ts`; every
 * other source (the manager, the server, and every surface after them) asks it, and never reads a session's state
 * itself. Shown holding on the tree, and failing on planted sources that break it.
 */

const DECIDERS = ["sessionView", "continuation", "wants", "holdsRun", "parkOffer", "projectsOf", "sessionsOf", "projectAt"] as const;
const HOME = "packages/service/src/records.ts";
/** Increment 1.5 (D-534): what a note shows, and a proposed change's diff, are decided once, in view.ts. */
const VIEW_DECIDERS = ["entryView", "toolDiff", "screenLines"] as const;
const VIEW_HOME = "packages/service/src/view.ts";
const STATES = ["ready", "running", "parked", "ended", "stopped", "failed", "refused", "interrupted", "damaged"];

/** Every place a source decides one of these facts other than through its one function. */
function secondComputations(sources: readonly (readonly [string, string])[]): string[] {
  const findings: string[] = [];
  for (const name of DECIDERS) {
    const homes = sources.filter(([, text]) => new RegExp(`\\bfunction\\s+${name}\\b`).test(text)).map(([path]) => path);
    if (homes.length !== 1 || homes[0] !== HOME) findings.push(`${name} is defined in ${homes.join(", ") || "no file"}, not once in ${HOME}`);
  }
  for (const name of VIEW_DECIDERS) {
    const homes = sources.filter(([, text]) => new RegExp(`\\bfunction\\s+${name}\\b`).test(text)).map(([path]) => path);
    if (homes.length !== 1 || homes[0] !== VIEW_HOME) findings.push(`${name} is defined in ${homes.join(", ") || "no file"}, not once in ${VIEW_HOME}`);
  }
  for (const [path, text] of sources) {
    // The session manager, the API server and (from Increment 1.5) the surfaces: none reads a session's state itself.
    if (!/^packages\/(service|tui|cli)\/src\//.test(path) || path === HOME) continue;
    for (const match of text.matchAll(/\.state\s*(===|!==)|\bstate\s*(===|!==)/g)) findings.push(`${path}: compares a state (${match[0]}) instead of asking ${HOME}`);
    for (const state of STATES) if (new RegExp(`(===|!==|case)\\s*"${state}"`).test(text)) findings.push(`${path}: tests for the state "${state}" instead of asking ${HOME}`);
  }
  return findings;
}

describe("Increment 1.2 item 3: one fact, one function across the API (D-413)", () => {
  // proves item 3: on the real tree, each fact has its one function and nothing else in the service decides it
  it("decides each session fact once, in records.ts", () => {
    expect(secondComputations(packageSources())).toEqual([]);
  });

  // proves item 3 fails when broken: a second definition, a state compared in the manager, a surface testing "parked"
  it("fails on a second definition and on a state read outside records.ts", () => {
    const real = packageSources().filter(([path]) => path === HOME || path === VIEW_HOME);
    expect(secondComputations([...real, ["packages/service/src/other.ts", "export function parkOffer() {}"]]).join("\n")).toMatch(/parkOffer is defined in .*other\.ts/);
    expect(secondComputations([...real, ["packages/service/src/manager.ts", "if (view.state === x) {}"]]).join("\n")).toMatch(/manager\.ts: compares a state/);
    expect(secondComputations([...real, ["packages/tui/src/app.ts", 'switch (s) { case "parked": break; }']]).join("\n")).toMatch(/tui\/src\/app\.ts: tests for the state "parked"/);
    expect(secondComputations([...real, ["packages/tui/src/render.ts", "export function toolDiff() {}"]]).join("\n")).toMatch(/toolDiff is defined in .*render\.ts/);
  });
});
