import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { DataClass } from "../../contracts/src/index.js";

/**
 * C2: secret detection at context assembly (spec §1.4, v0.6; Slice 2 Increment 8; D-095, D-291, D-450). Content entering
 * an assembled context passes a detector; a hit raises that entry's sensitivity to `secret`, recorded as a
 * `classification_contradiction`. "Inspection may only raise sensitivity. It never lowers sensitivity and never confers
 * integrity" (§1.4): `inspect` answers the class unchanged, or the same integrity at `secret`. A miss is an accepted
 * residual (§16): the content keeps the class its source gave it.
 *
 * The patterns are a fixed, operator-authored list kept as data beside the registry (D-291), each with its own test.
 */

/** The operator's pattern list: `packages/registry/secrets/patterns.json`. */
export const SECRET_PATTERNS_FILE = fileURLToPath(new URL("../../registry/secrets/patterns.json", import.meta.url));

const PatternFile = z.strictObject({
  comment: z.string().optional(),
  patterns: z.array(z.strictObject({ id: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/), description: z.string().min(1), pattern: z.string().min(1).max(1024) })).min(1),
});

export type SecretPattern = { readonly id: string; readonly description: string; readonly regex: RegExp };

export class SecretPatternError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretPatternError";
  }
}

/**
 * Reads and checks the operator's list (fail-closed: a list that cannot be read, a pattern that does not compile, a
 * repeated id, or a pattern that matches the empty text, which would match everything, refuses the whole list).
 */
export function loadSecretPatterns(file: string = SECRET_PATTERNS_FILE): readonly SecretPattern[] {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch (error: unknown) {
    throw new SecretPatternError(`the secret pattern list ${file} cannot be read: ${error instanceof Error ? error.message : String(error)} (D-291)`);
  }
  const parsed = PatternFile.safeParse(json);
  if (!parsed.success) throw new SecretPatternError(`the secret pattern list ${file} is not a pattern list: ${parsed.error.message} (D-291)`);
  const seen = new Set<string>();
  return parsed.data.patterns.map(({ id, description, pattern }) => {
    if (seen.has(id)) throw new SecretPatternError(`the secret pattern ${id} is listed twice (D-291)`);
    seen.add(id);
    let regex: RegExp;
    try {
      regex = new RegExp(pattern, "u");
    } catch (error: unknown) {
      throw new SecretPatternError(`the secret pattern ${id} does not compile: ${error instanceof Error ? error.message : String(error)} (D-291)`);
    }
    if (regex.test("")) throw new SecretPatternError(`the secret pattern ${id} matches empty text, so it would match everything (D-291)`);
    return { id, description, regex };
  });
}

/** The ids of every pattern `text` matches, in the list's order. */
export function detectSecrets(text: string, patterns: readonly SecretPattern[]): string[] {
  return patterns.filter((pattern) => pattern.regex.test(text)).map((pattern) => pattern.id);
}

/**
 * §1.4: inspects one entry's content. A hit answers the class at `secret`, with the integrity it had; no hit, or one
 * already `secret`, answers it unchanged. Never lower, never more trusted.
 */
export function inspectForSecrets(dataClass: DataClass, text: string, patterns: readonly SecretPattern[]): { readonly dataClass: DataClass; readonly hits: readonly string[] } {
  const hits = detectSecrets(text, patterns);
  if (hits.length === 0 || dataClass.sensitivity === "secret") return { dataClass, hits };
  return { dataClass: { sensitivity: "secret", integrity: dataClass.integrity }, hits };
}
