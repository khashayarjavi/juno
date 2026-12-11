import type { DataClass } from "../../contracts/src/index.js";

/**
 * D-456 (director ruling): THE content classifier, alone in its module so a worker thread can load it without the rest of
 * JUNO. It runs only in the worker `ContentScanner` (content-scan.ts) starts; no main-thread module imports or calls it,
 * not even as a fast path (the structural test in packages/enforcement/test/content-scan.test.ts). This module imports
 * nothing at run time, so the worker loads it quickly.
 */

/** One pattern of the operator's list (D-291), compiled. */
export type SecretPattern = { readonly id: string; readonly description: string; readonly regex: RegExp };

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
 * model turn, a steer, an objective, each constant); everything that holds the content afterwards copies that class.
 * `raised` is THE answer to "did the detector raise it", so whether a classification_contradiction is recorded, or a
 * floor raised, is read here and compared nowhere else (D-413; Increment 8 review round 3, N4).
 */
export function classifyContent(dataClass: DataClass, value: unknown, patterns: readonly SecretPattern[]): { readonly dataClass: DataClass; readonly hits: readonly string[]; readonly raised: boolean } {
  const hits = [...new Set(textsOf(value).flatMap((text) => detectSecrets(text, patterns)))];
  if (hits.length === 0 || dataClass.sensitivity === "secret") return { dataClass, hits, raised: false };
  return { dataClass: { sensitivity: "secret", integrity: dataClass.integrity }, hits, raised: true };
}

