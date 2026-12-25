import { join, parse, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { WorkFolders } from "../src/index.js";

/** Phase 3A Increment 3A.7 (P3A-R3): a project is worked on in the folder its owner keeps it in. */

const HOME = join(parse(resolve(".")).root, "home", "me");
const BASE = join(HOME, "JUNO");
const SHOP = join(HOME, "code", "shop");
const free = { refusals: () => [], taken: () => undefined };

describe("the map between this machine's folders and /work (P3A-R3, D-729)", () => {
  // proves P3A-R3: each project has a place of its own, both ways, beside those in JUNO's own folder
  it("gives a project outside JUNO's own folder a place of its own", () => {
    const folders = new WorkFolders(BASE, free);
    folders.place("shop", SHOP);
    folders.place("notes", join(BASE, "notes"));
    expect(folders.toWork(join(SHOP, "src", "a.ts"))).toBe("/work/~shop/src/a.ts");
    expect(folders.toHost("/work/~shop/src/a.ts")).toBe(join(SHOP, "src", "a.ts"));
    expect(folders.toWork(join(BASE, "notes", "a.md"))).toBe("/work/notes/a.md");
    expect(folders.toHost("/work/notes/a.md")).toBe(join(BASE, "notes", "a.md"));
    expect(folders.roots).toEqual([{ work: "/work", host: BASE }, { work: "/work/~shop", host: SHOP }]);
    expect(folders.within("/work/~shop/src")).toEqual({ host: SHOP, path: "/work/src" });
    expect(folders.toWork(join(HOME, "code"))).toBeNull();
    expect(folders.toWork(`${SHOP}-other`)).toBeNull();
  });

  // proves D-729: no grant for one project's place is a grant for another's
  it("never gives two projects one place", () => {
    const folders = new WorkFolders(BASE, free);
    folders.place("shop", SHOP);
    expect(folders.refusals("other", join(SHOP, "packages"))).toEqual([expect.stringMatching(/one inside the other/)]);
    expect(folders.refusals("other", join(HOME, "code"))).toEqual([expect.stringMatching(/one inside the other/)]);
    expect(folders.refusals("shop", join(HOME, "code", "second"))).toEqual(["another project is named shop"]);
    expect(folders.refusals("other", HOME)).toEqual([expect.stringMatching(/one inside the other/)]);
    expect(new WorkFolders(BASE, free).refusals("other", HOME)).toEqual([expect.stringMatching(/holds JUNO's own folder/)]);
    expect(folders.refusals("all", BASE)).toEqual([expect.stringMatching(/JUNO's own folder of projects/)]);
    expect(folders.refusals("other", join(BASE, "~shop"))).toEqual([expect.stringMatching(/begins with ~/)]);
    expect(folders.toWork(join(BASE, "~shop", "a.ts"))).toBeNull();
    // Asking again for what it has is no conflict: the service places it at each start.
    expect(folders.refusals("shop", SHOP)).toEqual([]);
  });

  // proves D-729: the service says why, and is told once
  it("asks the service about a folder outside its own", () => {
    const taken: string[] = [];
    const folders = new WorkFolders(BASE, { refusals: (host) => (host === SHOP ? [] : ["JUNO's state lies there"]), taken: (host) => taken.push(host) });
    expect(() => folders.place("state", join(HOME, "state"))).toThrow(/JUNO's state lies there/);
    folders.place("shop", SHOP);
    folders.place("shop", SHOP);
    expect(taken).toEqual([SHOP]);
  });

  // proves D-729: where JUNO has an account of its own, a project lives in its folder, as before
  it("takes no folder outside its own unless it may", () => {
    expect(new WorkFolders(BASE).refusals("shop", SHOP)).toEqual([expect.stringMatching(/outside the service's workspace/)]);
    expect(new WorkFolders(BASE).refusals("shop", join(BASE, "shop"))).toEqual([]);
  });
});
