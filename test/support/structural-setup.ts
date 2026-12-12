import type { TestProject } from "vitest/node";
import { type Finding, findClockWaits } from "./clock-waits.js";
import { repositorySources, testSources } from "./source-tree.js";

declare module "vitest" {
  export interface ProvidedContext {
    /** D-465's clock-wait findings over every test source, from the run's one parse of the tree (D-468 item 5). */
    clockWaits: Finding[];
    /** Every source under `packages/` and `test/`, read once for the run (D-468 item 5): `[path, text]`. */
    sources: [string, string][];
  }
}

/**
 * Director ruling D-468 item 5: the tree of test sources is read and parsed once for the whole run, here, before any
 * test starts, and each structural check of that tree reads the result; no check's cost then grows with the tree under
 * its own time limit. The time the parse took is printed for the slow jobs' record, never compared with anything.
 */
export default function setup(project: TestProject): void {
  const started = performance.now();
  const sources = testSources();
  const clockWaits = [...sources].flatMap(([file, text]) => findClockWaits(file, text));
  project.provide("clockWaits", clockWaits);
  const repository = repositorySources();
  project.provide("sources", [...repository]);
  console.log(`structural-setup: ${String(repository.size)} source files read once, ${String(sources.size)} test sources parsed once, in ${(performance.now() - started).toFixed(0)} ms (D-468 item 5)`);
}
