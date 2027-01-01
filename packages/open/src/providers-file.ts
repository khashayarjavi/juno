import { HostAddress } from "../../contracts/src/index.js";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { parseJsonc } from "../../config/src/index.js";

/**
 * The operator's providers file (D-551), the service's own (readable by its account alone): each provider, its key named `{env:NAME}`, and where each named key is kept (a file of the service's).
 */

/** One key of a provider he has more than one of (D-799): its number, and the name he gave it. */
export const KeptKey = z.strictObject({ id: z.int().min(1).max(999999), name: z.string().min(1).max(40) });
export type KeptKey = z.infer<typeof KeptKey>;

/** One provider: how it is asked, its address and its key's name (`settings`), and its models. An entry JUNO wrote before 3A.9 also names a `package`, which says nothing any more. */
export const OpenProvider = z.object({ name: z.string().optional(), package: z.string().optional(), /** How it is asked: openai (the form most speak), anthropic or gemini. */ form: z.string().optional(), /** One he added himself (D-777). */ custom: z.boolean().optional(), /** His keys, where he has named them or has more than one; which one is asked with is `settings.apiKey` alone (D-799). */ keyring: z.array(KeptKey).optional(), settings: z.record(z.string(), z.unknown()).optional(), models: z.record(z.string(), z.unknown()) });
export type OpenProvider = z.infer<typeof OpenProvider>;

const KEY_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
export const OpenProvidersFile = z.strictObject({
  schema: z.literal(1),
  providers: z.record(z.string(), OpenProvider),
  keys: z.record(z.string().regex(KEY_NAME), HostAddress).default({}),
});
export type OpenProvidersFile = z.output<typeof OpenProvidersFile>;

/** Reads the operator's providers file (fail closed: a file that does not read names its field). */
export function readOpenProviders(path: string): OpenProvidersFile {
  const read = parseJsonc(readFileSync(path, "utf8"));
  if (!read.ok) throw new Error(`the providers file ${path} does not read: ${read.reason}`);
  const parsed = OpenProvidersFile.safeParse(read.value);
  if (!parsed.success) throw new Error(`the providers file ${path} is refused: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "(top)"}: ${issue.message}`).join("; ")}`);
  return parsed.data;
}

/** Each named key, read from its file (its first line); a key file that cannot be read refuses the engine. */
export function providerKeys(file: OpenProvidersFile): Readonly<Record<string, string>> {
  const keys: Record<string, string> = {};
  for (const [name, path] of Object.entries(file.keys)) {
    const key = readFileSync(path, "utf8").split("\n")[0]?.trim() ?? "";
    if (key.length === 0) throw new Error(`the key ${name} (in ${path}) is empty`);
    keys[name] = key;
  }
  return keys;
}
