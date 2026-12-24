import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { ENTRY_POINTS } from "../src/entry-points.js";
import { extensionsHosting, runExtensionsCommand } from "../src/extensions.js";

/**
 * Phase 2 Increment 2.1: the core's side of the optional extensions package (architecture §5.3): it is hosted when it is
 * there, and everything else works when it is not. The package itself is stood in for; its own tests are in it.
 */

type Module = NonNullable<Awaited<ReturnType<NonNullable<Parameters<typeof extensionsHosting>[0]>>>>;
type Host = Parameters<Module["hostExtensions"]>[0];
const HOST = { root: "/nowhere", keys: "/nowhere", journal: { record: () => 0, read: () => [] }, parameters: () => { throw new Error("not read here"); }, base: () => [], by: { level: "medium", how: "an account of its own", why: null, start: null } } as const;

describe("Increment 2.1: hosting the packages' part (architecture §5.3)", () => {
  // proves item 4 with D-413: a file of a package is judged by the project import's own content rule (D-596), so a key
  // in one is found; the key is put together here, so no file of JUNO's holds one
  it("gives it JUNO's own rule for a secret", async () => {
    let given: Host | undefined;
    const hosting = await extensionsHosting(() => Promise.resolve({ EXTENSIONS_PARAMETERS: [], runExtensionsCli: () => Promise.resolve(0), hostExtensions: (host) => { given = host; return {} as ReturnType<Module["hostExtensions"]>; } }));
    await hosting.extensions(HOST);
    const planted = ["AKIA", "Z7QK3M9XW2LP5RTB"].join("");
    expect(await given?.secret(Buffer.from(`aws_access_key_id = ${planted}\n`))).toBe(true);
    expect(await given?.secret(Buffer.from("Write short sentences.\n"))).toBe(false);
  });

  // proves architecture §5.3: with the package removed, the service runs without packages and adds no parameter
  it("hosts nothing when the package is not there", async () => {
    const hosting = await extensionsHosting(() => Promise.resolve(null));
    expect(hosting.parameters).toEqual([]);
    expect(await hosting.extensions(HOST)).toBeNull();
  });

  // proves item 3 ("the store belongs to juno-runner"): the command that fills its inbox is JUNO's own, and refuses to
  // run where there is no store of its account's
  it("has one command, which refuses without its store", async () => {
    expect(ENTRY_POINTS.filter((entry) => entry.implementation === runExtensionsCommand).map((entry) => entry.name)).toEqual([["extensions"]]);
    expect(await runExtensionsCommand(["bounds"], () => Promise.reject(new Error("not read before the store is checked")))).toBe(1);
  });
});
