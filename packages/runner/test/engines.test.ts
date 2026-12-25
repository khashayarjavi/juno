import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SERVICE_INTERNET_SENSITIVITY, SERVICE_RUN_MINUTES, SERVICE_RUN_TOOL_CALLS } from "../../service/src/index.js";
import { readEnginesFile } from "../src/engines.js";
import { HostingWorld } from "./engine-hosting.js";

/**
 * Phase 1 Increment 1.8 (D-549): the engines file, and the service's start without an engine package. Each engine's
 * own hosting (registered with a report its conformance suite made at the start) is proven in its package, so the proof
 * goes with it (R1): packages/open/test/hosted.test.ts, packages/claude-sdk/test/hosted.test.ts.
 */

let world: HostingWorld;
beforeEach(() => {
  world = new HostingWorld();
});
afterEach(async () => {
  await world.close();
});

describe("Increment 1.8: the service starts with the engines it can host (D-549)", () => {
  // proves R1 (architecture §5.3): with an engine's package removed from this copy of JUNO, the service says so and
  // starts without it; the service's run parameters are in its registry
  it("starts without an engine whose package this copy of JUNO does not have", async () => {
    const file = world.enginesFile({ "claude-sdk": { sdk: world.sdkModule(), program: "/opt/claude-code/bin/claude" } });
    expect(await world.serving(file, async (client) => {
      expect(await HostingWorld.registered(client)).toEqual([]);
      const effective = await client.request("parameters.effective", { scope: "service" });
      expect(Object.keys(effective["result"] as object)).toEqual(expect.arrayContaining([SERVICE_RUN_MINUTES.id, SERVICE_RUN_TOOL_CALLS.id, SERVICE_INTERNET_SENSITIVITY.id]));
    }, () => Promise.resolve(null)), world.said.join("")).toBe(0);
    expect(world.said.join("")).toMatch(/engine claude-sdk is not registered: its package is not part of this copy of JUNO/);
  }, 60_000);
});

describe("Increment 1.8: the engines file is read fail closed (D-549)", () => {
  // proves D-549: an engine JUNO does not host, a relative path and a missing field are refused with what is wrong
  it("refuses an unknown engine, a relative path and a missing exchange folder", () => {
    expect(() => readEnginesFile(world.enginesFile({ other: {} }))).toThrow(/names an engine JUNO does not host: "other"/);
    expect(() => readEnginesFile(world.enginesFile({}, { exchange: "relative" }))).toThrow(/exchange/);
    const path = join(world.dir, "etc", "bare.jsonc");
    writeFileSync(path, JSON.stringify({ schema: 1, engines: {} }));
    expect(() => readEnginesFile(path)).toThrow(/exchange/);
  });
});
