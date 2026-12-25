import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { EffectiveParameters, ParameterRegistry } from "../../config/src/index.js";
import type { FixtureFile } from "../src/conformance.js";
import { EXTENSIONS_PARAMETERS, packageLimits } from "../src/index.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
export const DEFAULTS = EffectiveParameters.defaults(new ParameterRegistry(EXTENSIONS_PARAMETERS));
export const LIMITS = packageLimits(DEFAULTS);
/** Stands for the runner's own content rule, which packages/runner/test/extensions.test.ts proves is the one used. */
export const MARKED_SECRET = "a-planted-secret";
export const secret = (content: Buffer): Promise<boolean> => Promise.resolve(content.includes(MARKED_SECRET));

export function fixture(kind: string, version: "v1" | "v2"): FixtureFile[] {
  const folder = join(FIXTURES, kind, version);
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => ({ path: relative(folder, path).split(sep).join("/"), content: readFileSync(path) }));
}

export function writeFiles(folder: string, files: readonly FixtureFile[]): void {
  for (const { path, content } of files) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
}
/** No value a package brings is refused, where a test is not about them. */
export const values = (): string[] => [];
