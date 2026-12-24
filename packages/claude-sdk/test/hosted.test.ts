import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostingWorld } from "../../runner/test/index.js";

/**
 * Phase 1 Increment 1.8 (D-549): the service hosts engine claude-sdk from the operator's engines file, the SDK loaded from
 * his own install (R1, D-506), registering it only with a report its conformance suite made at the service's start.
 */

let world: HostingWorld;
beforeEach(() => {
  world = new HostingWorld();
});
afterEach(async () => {
  await world.close();
});

describe("Increment 1.8: the service registers engine claude-sdk at its start (D-549)", () => {
  // proves D-549 and architecture §4.1: the engine is registered with a passing report made at this start
  it("registers Claude with a passing conformance report made at the start", async () => {
    const file = world.enginesFile({ "claude-sdk": { sdk: world.sdkModule(), program: resolve("/opt/claude-code/bin/claude"), home: join(world.dir, "claude-home") } });
    expect(await world.serving(file, async (client) => {
      expect(await HostingWorld.registered(client)).toEqual(["claude-sdk"]);
    }), world.said.join("")).toBe(0);
    expect(world.said.join("")).not.toMatch(/is not registered/);
  }, 60_000);

  // proves D-549 (fail closed per engine): without the operator's SDK the engine is not registered, says why, and the
  // service starts without it
  it("leaves Claude out, and says why, when the operator's SDK cannot be loaded", async () => {
    const file = world.enginesFile({ "claude-sdk": { sdk: join(world.dir, "sdk", "missing.mjs"), program: resolve("/opt/claude-code/bin/claude"), home: join(world.dir, "claude-home") } });
    expect(await world.serving(file, async (client) => {
      expect(await HostingWorld.registered(client)).toEqual([]);
    }), world.said.join("")).toBe(0);
    expect(world.said.join("")).toMatch(/engine claude-sdk is not registered: the Claude Agent SDK could not be loaded/);
  }, 60_000);
});
