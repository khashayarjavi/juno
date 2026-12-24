import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostingWorld } from "../../runner/test/index.js";
import type { ServiceClient } from "../../service/src/index.js";

/** Phase 2 Increment 2.1: the packages in the real `juno hook serve`, loaded by name as on the operator's machine. */

let world: HostingWorld;

beforeEach(() => {
  world = new HostingWorld();
});

afterEach(async () => {
  await world.close();
});

async function listed(client: ServiceClient): Promise<unknown> {
  return ((await client.request("extensions.list"))["result"] ?? null) as unknown;
}

describe("Increment 2.1: juno hook serve --extensions", () => {
  // proves item 3: the service opens the store it is given, and serves its packages
  it("serves the packages of the store it is given", async () => {
    const store = join(world.dir, "store");
    mkdirSync(store, { mode: 0o755 });
    let answer: unknown;
    const code = await world.serving(world.enginesFile({}), async (client) => void (answer = await listed(client)), undefined, ["--extensions", store]);
    expect(world.said.join("")).not.toMatch(/packages are off|cannot be installed/);
    expect(code).toBe(0);
    expect(answer).toEqual({ available: true, packages: [] });
  });

  // proves item 3 fails closed for packages alone: with a store that cannot be used the service still runs, says why, and
  // offers no package
  it("runs without packages when the store cannot be used, and says so", async () => {
    const store = join(world.dir, "store");
    mkdirSync(store, { mode: 0o755 });
    writeFileSync(join(store, "kept"), "in the way");
    let answer: unknown;
    const code = await world.serving(world.enginesFile({}), async (client) => void (answer = await listed(client)), undefined, ["--extensions", store]);
    expect(code).toBe(0);
    expect(world.said.join("")).toMatch(/packages are off until the next start/);
    expect(answer).toEqual({ available: false, packages: [] });
  });
});
