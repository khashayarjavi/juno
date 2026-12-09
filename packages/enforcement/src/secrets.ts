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
 * D-450 (review round 1, F2): the texts a content value holds, each as it is (never its JSON spelling, whose escapes would
 * hide a key after a newline or a tab): every string leaf and every key, at any depth; and a field named `..._base64`
 * decoded to text as well, so output kept in base64 is read too.
 */
export function textsOf(value: unknown): string[] {
  const texts: string[] = [];
  const walk = (item: unknown, key: string | null): void => {
    if (typeof item === "string") {
      texts.push(item);
      if (key !== null && key.endsWith("_base64")) texts.push(Buffer.from(item, "base64").toString("latin1"));
      return;
    }
    if (Array.isArray(item)) {
      for (const element of item) walk(element, null);
      return;
    }
    if (typeof item === "object" && item !== null) {
      for (const [name, element] of Object.entries(item as Record<string, unknown>)) {
        texts.push(name);
        walk(element, name);
      }
    }
  };
  walk(value, null);
  return texts;
}

/**
 * THE class of a piece of content (§1.4, D-413, D-450 review round 1 F1): its declared class, raised to `secret` when any
 * text it holds (`textsOf`) matches a pattern. Called once, where the content first gets its class (a tool result, a
 * model turn, a steer, an objective); everything that holds the content afterwards copies that class.
 */
export function classifyContent(dataClass: DataClass, value: unknown, patterns: readonly SecretPattern[]): { readonly dataClass: DataClass; readonly hits: readonly string[] } {
  const hits = [...new Set(textsOf(value).flatMap((text) => detectSecrets(text, patterns)))];
  if (hits.length === 0 || dataClass.sensitivity === "secret") return { dataClass, hits };
  return { dataClass: { sensitivity: "secret", integrity: dataClass.integrity }, hits };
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
