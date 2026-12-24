import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { platform } from "../../platform/src/index.js";
import { HostingWorld } from "../../runner/test/index.js";

/**
 * Phase 1 Increment 1.8 (D-549, D-551): the service hosts engine open from the operator's engines file and providers
 * file, registering it only with a report its conformance suite made at the service's start (architecture §4.1).
 */

const PROGRAM = resolve("/opt/opencode/bin/opencode");
let world: HostingWorld;
beforeEach(() => {
  world = new HostingWorld();
});
afterEach(async () => {
  await world.close();
});

describe("Increment 1.8: the service registers engine open at its start (D-549)", () => {
  // proves D-549 and architecture §4.1: engine open, built on the service's kernel with the operator's providers, is
  // registered with a passing report its conformance suite made at this start
  it("registers OpenCode with a passing conformance report made at the start", async () => {
    const file = world.enginesFile({ open: { program: PROGRAM, providers: world.providersFile() } });
    expect(await world.serving(file, async (client) => {
      expect(await HostingWorld.registered(client)).toEqual(["open"]);
    }), world.said.join("")).toBe(0);
    expect(world.said.join("")).not.toMatch(/is not registered/);
  }, 60_000);

  // proves D-549 (fail closed per engine): an engine whose conformance suite fails at the start (here: the scratch
  // folder is not there; or, where the channel is a socket, too deep for one) is not registered and says why, and the
  // start does not hang on it
  it.each([["not there", "nowhere", /ENOENT/], ...(platform().accounts.separate ? [["too deep", "a-folder-deep-enough-that-a-socket-path-under-it-is-past-the-system-limit", /too deep for the governor's socket/] as const] : [])] as const)("does not register OpenCode when its conformance suite fails at the start: the folder is %s", async (_why, name, says) => {
    const deep = join(world.dir, "scratch", name);
    if (name !== "nowhere") mkdirSync(deep, { recursive: true });
    const file = world.enginesFile({ open: { program: PROGRAM, providers: world.providersFile() } }, { scratch: deep });
    expect(await world.serving(file, async (client) => {
      expect(await HostingWorld.registered(client)).toEqual([]);
    }), world.said.join("")).toBe(0);
    expect(world.said.join("")).toMatch(/engine open is not registered: /);
    expect(world.said.join("")).toMatch(says);
  }, 60_000);

  // proves D-551: a providers file that names a key file it cannot read refuses the engine, never starts it keyless
  it("does not register OpenCode when a provider's key cannot be read", async () => {
    const providers = world.providersFile();
    const file = world.enginesFile({ open: { program: PROGRAM, providers } });
    rmSync(join(world.dir, "state", "providers", "keys", "groq.key"));
    expect(await world.serving(file, async (client) => {
      expect(await HostingWorld.registered(client)).toEqual([]);
    }), world.said.join("")).toBe(0);
    expect(world.said.join("")).toMatch(/engine open is not registered: .*groq\.key/);
  }, 60_000);
});
