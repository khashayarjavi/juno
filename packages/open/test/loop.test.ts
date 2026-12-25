import { afterEach, describe, expect, it } from "vitest";
import { EngineRegistry, runConformance } from "../../engine/src/index.js";
import { testLayers } from "./open-conformance.js";
import { loopSubject } from "../src/loop-conformance.js";

/** Phase 3A Increment 3A.9 (D-757): JUNO's own loop passes the Engine conformance suite on the real kernel, with a scripted provider. */
describe("3A.9: engine open passes the conformance suite", () => {
  it("passes every property, applies every parameter, and is registered", async () => {
    const report = await runConformance(loopSubject({ layers: testLayers }));
    expect(report.results.filter((result) => !result.passed)).toEqual([]);
    expect(new EngineRegistry().register(loopSubject({ layers: testLayers }).engine, report)).toEqual({ registered: true });
  }, 60_000);
});
