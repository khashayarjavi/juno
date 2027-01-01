import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { textOf } from "../../../tools/licences.mjs";

const at = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("the one file of another maker's in the app (D-801)", () => {
  // proves NS-10 and CLAUDE.md §2 rule 13: it is the maker's own file, unchanged, at the version the list of outside
  // things names, and its licences' texts go with it
  it("is markdown-it's own, with its licences", () => {
    expect(createHash("sha256").update(at("vendor/markdown-it.js")).digest("hex")).toBe("cf7a9c84c43bdd2c078bdb268cbd8a2e858d6262527f107a67c7961c2c2019fc");
    expect(at("vendor/markdown-it.js").startsWith("/*! markdown-it 15.3.0 ")).toBe(true);
    const { things } = JSON.parse(at("../../docs/outside.json")) as { readonly things: readonly { readonly name: string; readonly version: string }[] };
    expect(things.find(({ name }) => name === "markdown-it")?.version).toBe("15.3.0");
    const passed = textOf({ name: "markdown-it", version: "15.3.0", licence: "MIT AND BSD-2-Clause", by: "" }, fileURLToPath(new URL("../vendor", import.meta.url)));
    for (const part of ["markdown-it", "entities", "linkify-it", "mdurl", "punycode.js", "uc.micro"]) expect(passed.text).toContain(`========== ${part} `);
  });
});
