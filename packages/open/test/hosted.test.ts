import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostingWorld } from "../../runner/test/index.js";

/**
 * Phase 1 Increment 1.8 (D-549, D-551): the service hosts engine open from the operator's engines file and providers
 * file, registering it only with a report its conformance suite made at the service's start (architecture §4.1).
 */

let world: HostingWorld;
beforeEach(() => {
  world = new HostingWorld();
});
afterEach(async () => {
  await world.close();
});

/**
 * Hang guard (D-471): one service start, with the engine's whole conformance suite, whose nine properties each flush a
 * journal of their own to the disk. Measured on Windows 11 ARM64 (run 51744105945), the slowest machine there is, beside
 * the engine's other files: 36.2 s; 3 times that is 109 s, rounded up to 110 s.
 */
const ONE_START = 110_000;

describe("Increment 1.8: the service registers engine open at its start (D-549)", () => {
  // proves D-549 and architecture §4.1: engine open, built on the service's kernel with the operator's providers, is
  // registered with a passing report its conformance suite made at this start
  it("registers it with a passing conformance report made at the start", async () => {
    const file = world.enginesFile({ open: { providers: world.providersFile() } });
    expect(await world.serving(file, async (client) => {
      expect(await HostingWorld.registered(client)).toEqual(["open"]);
    }), world.said.join("")).toBe(0);
    expect(world.said.join("")).not.toMatch(/is not registered/);
  }, ONE_START);

  // proves D-549 (fail closed per engine): an engine whose conformance suite fails at the start (here: the scratch folder
  // is not there) is not registered and says why, and the start does not hang on it
  it("does not register it when its conformance suite fails at the start", async () => {
    const file = world.enginesFile({ open: { providers: world.providersFile() } }, { scratch: join(world.dir, "scratch", "nowhere") });
    expect(await world.serving(file, async (client) => {
      expect(await HostingWorld.registered(client)).toEqual([]);
    }), world.said.join("")).toBe(0);
    expect(world.said.join("")).toMatch(/engine open is not registered: .*ENOENT/);
  }, ONE_START);

  // proves D-757: an engines file from before 3A.9 names another harness's program; it still reads, and nothing is started from it
  it("takes an engines file that still names a program", async () => {
    const file = world.enginesFile({ open: { program: join(world.dir, "nothing-is-here"), providers: world.providersFile() } });
    expect(await world.serving(file, async (client) => {
      expect(await HostingWorld.registered(client)).toEqual(["open"]);
    }), world.said.join("")).toBe(0);
  }, ONE_START);

  // proves D-551: a providers file that names a key file it cannot read refuses the engine, never starts it keyless
  it("does not register it when a provider's key cannot be read", async () => {
    const providers = world.providersFile();
    const file = world.enginesFile({ open: { providers } });
    rmSync(join(world.dir, "state", "providers", "keys", "groq.key"));
    expect(await world.serving(file, async (client) => {
      expect(await HostingWorld.registered(client)).toEqual([]);
    }), world.said.join("")).toBe(0);
    expect(world.said.join("")).toMatch(/engine open is not registered: .*groq\.key/);
  }, ONE_START);
});
