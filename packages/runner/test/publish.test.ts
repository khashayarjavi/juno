import { describe, expect, it } from "vitest";
import { arrived, old, wanted } from "../../../tools/publish.mjs";

/** The publishing of JUNO's downloads (the director's order of 2026-12-25, D-747; D-761): what is put at the address, and what never is. */

const COMMIT = "a".repeat(40);
const KINDS = ["windows-x64", "windows-arm64", "macos-x64", "macos-arm64", "linux-x64", "linux-arm64"];
const archive = (kind: string, sum = "0123456789abcdef"): string => `juno-${kind}-${sum}.tar.gz`;
const whole = KINDS.map((kind) => `juno-whole-${kind}.${kind.startsWith("windows") ? "zip" : "sh"}`);
const list = { version: COMMIT, targets: Object.fromEntries(KINDS.map((kind) => [kind, { file: archive(kind), sha256: `sum of ${archive(kind)}` }])) };
const made = [...KINDS.map((kind) => archive(kind)), ...whole, "juno-setup.cmd", "juno-setup.sh", "juno.json"];
const sum = (name: string): string => `sum of ${name}`;

describe("what is published (D-761)", () => {
  // proves "it publishes only what the green jobs of that same commit built, with its sums": the test's certificate and its
  // key, or any other file, never goes along; the list and the scripts that name the archives go last
  it("is the downloads and nothing else, the list last", () => {
    const files = wanted([...made, "certificate", "key.pem", "notes.txt"], list, COMMIT, sum);
    expect([...files].sort()).toEqual([...made].sort());
    expect(files.slice(-3)).toEqual(["juno-setup.cmd", "juno-setup.sh", "juno.json"]);
  });

  it("is nothing where the downloads are another commit's, are not whole, or are not what their list says", () => {
    expect(() => wanted(made, { ...list, version: "b".repeat(40) }, COMMIT, sum)).toThrow(/were made from b+, not from a+/);
    expect(() => wanted(made, list, COMMIT, (name) => (name === archive("linux-x64") ? "another" : sum(name)))).toThrow(/linux-x64.* is not what the list says/);
    expect(() => wanted(made.filter((name) => name !== archive("macos-x64")), list, COMMIT, sum)).toThrow(/macos-x64/);
    expect(() => wanted(made.filter((name) => name !== "juno-whole-linux-x64.sh"), list, COMMIT, sum)).toThrow(/5 whole downloads, not 6/);
    expect(() => wanted(made.filter((name) => name !== "juno-setup.sh"), list, COMMIT, sum)).toThrow(/juno-setup\.sh is missing/);
  });

  // proves that a computer fetching the JUNO before is not cut off, and that the address does not fill up
  it("keeps the archives of the JUNO before, and takes older ones away", () => {
    const [now, before, older] = [archive("linux-x64"), archive("linux-x64", "1".repeat(16)), archive("linux-x64", "2".repeat(16))];
    expect(old([now, before, older, "juno.json", "SHA256SUMS", "his-own.txt"], [now, before])).toEqual([older]);
  });

  // proves that an upload cut off in the middle is put up again, though a file of that name is there
  it("puts an archive up again that did not arrive in full", () => {
    expect([undefined, { state: "starter", size: 0 }, { state: "uploaded", size: 7 }, { state: "uploaded", size: 8 }].map((asset) => arrived(asset, 8))).toEqual([false, false, false, true]);
  });
});
