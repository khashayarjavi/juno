import { readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";

/** D-791: only the scratch journals of `scratchLayers` are not flushed to disk. Nothing else may ask for that. */

const root = join(import.meta.dirname, "..", "..", "packages");
const sources = readdirSync(root).flatMap((name) => {
  const folder = join(root, name, "src");
  try {
    return readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts")).map((file) => join(folder, file));
  } catch {
    return [];
  }
});

describe("which journal is not flushed (D-791)", () => {
  it("is asked for in one place", () => {
    const asking = sources.filter((file) => /thrownAway:\s*true/.test(readFileSync(file, "utf8"))).map((file) => file.slice(root.length + 1).split(sep).join("/"));
    expect(asking).toEqual(["mediated/src/hook-serve.ts"]);
    expect(readFileSync(join(root, "mediated/src/hook-serve.ts"), "utf8").match(/thrownAway:\s*true/g)).toHaveLength(1);
  });
});
