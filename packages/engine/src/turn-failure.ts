import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { parseJsonc } from "../../config/src/index.js";

/**
 * THE reading of a model turn that failed (D-413; Phase 2 Increment 2.9 item 5; D-663): which kind of failure it is, in
 * plain words, with the provider's own reason and what to do. Every engine whose provider answers with an error, or with
 * nothing, says so through this one function. The kinds and the words are data (`prompts/turn-failures.jsonc`).
 */

export const TURN_FAILURES_FILE = new URL("../prompts/turn-failures.jsonc", import.meta.url);

const File = z.strictObject({
  schema: z.literal(1),
  said_chars: z.int().min(40).max(4000),
  kinds: z.array(z.strictObject({ kind: z.string().min(1), codes: z.array(z.string().min(1)), says: z.array(z.string().min(1)), words: z.string().min(1) })),
  nothing: z.string().min(1),
  other: z.string().min(1),
});

function readFile(path: URL): z.output<typeof File> {
  const read = parseJsonc(readFileSync(path, "utf8"));
  if (!read.ok) throw new Error(`the words for failed turns ${fileURLToPath(path)} do not read: ${read.reason}`);
  return File.parse(read.value);
}
const FAILURES = readFile(TURN_FAILURES_FILE);

/** What went wrong in a turn: the provider's code (its HTTP status, or the program's word for it) and its message; null when the model answered with nothing. */
export type TurnError = { readonly code: string | number | null; readonly said: string };

/** The innermost `message` of a provider's error, which many wrap in JSON (Google in a list), else the text as it is. */
function innermost(said: string): string {
  const start = said.search(/[[{]/);
  if (start === -1) return said;
  let value: unknown;
  try {
    value = JSON.parse(said.slice(start));
  } catch {
    return said;
  }
  for (let deep = 0; deep < 8; deep += 1) {
    if (Array.isArray(value)) value = value[0];
    if (typeof value !== "object" || value === null) return said;
    const { error, message } = value as { error?: unknown; message?: unknown };
    if (typeof message === "string" && message !== "") return message;
    value = error;
  }
  return said;
}

function kindOf(code: TurnError["code"], message: string): z.output<typeof File>["kinds"][number] | undefined {
  const lower = `${message.toLowerCase()} `;
  return FAILURES.kinds.find(({ codes, says }) => codes.includes(code === null ? "" : String(code)) || says.some((words) => lower.includes(words)));
}

/** THE kind of a turn's failure (D-413), or null where none fits: what an engine that asks again by itself decides by. */
export function failureKind(error: TurnError): string | null {
  return kindOf(error.code, innermost(error.said).replace(/\s+/g, " ").trim())?.kind ?? null;
}

/** THE text without `secrets` (D-413): values that are never shown, whatever a provider repeats of what it was sent (its key). */
export const withoutSecrets = (text: string, secrets: readonly string[]): string => secrets.filter((secret) => secret !== "").reduce((left, secret) => left.replaceAll(secret, "(the key)"), text);

/** `secrets`: as `withoutSecrets` takes them. */
export function turnFailure(model: string, error: TurnError | null, secrets: readonly string[] = []): string {
  const say = (words: string, said: string): string => words.replace(/\{(model|said)\}/g, (_, name: string) => (name === "model" ? model : said));
  if (error === null) return say(FAILURES.nothing, "");
  const whole = withoutSecrets(innermost(error.said), secrets).replace(/\s+/g, " ").trim();
  const kind = kindOf(error.code, whole);
  const cut = [...whole];
  const said = (cut.length > FAILURES.said_chars ? `${cut.slice(0, FAILURES.said_chars).join("")}...` : whole).replace(/\.$/, "");
  return say(kind?.words ?? FAILURES.other, `"${said}"`);
}
