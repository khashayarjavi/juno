import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freeRoom, roomRefusal } from "../src/index.js";

let dir: string;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-room-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("D-750: the room a drive has", () => {
  // proves D-750: asked of the system itself, on every system, for a folder that is not there yet too
  it("asks the system how much is free where a folder is or will be", () => {
    expect(freeRoom(dir)).toBeGreaterThan(0);
    expect(freeRoom(join(dir, "not", "there", "yet"))).toBeGreaterThan(0);
  });

  // proves D-750: what comes on one drive is counted together, and the sentence says how much and where
  it("counts what comes on one drive together, and says how much is needed and where", () => {
    const [a, b] = [join(dir, "a"), join(dir, "b")];
    const needs = [{ path: a, bytes: 600e6 }, { path: b, bytes: 600e6 }];
    expect(roomRefusal(needs, () => 1.2e9)).toBeNull();
    expect(roomRefusal(needs, () => 700e6)).toBe(`There is not enough free space: 1.2 GB must be free on the drive that holds ${a} and ${b}, and 700 MB is`);
  });
});
