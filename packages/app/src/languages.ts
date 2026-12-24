import { readFileSync, readdirSync } from "node:fs";
import { z } from "zod";
import { parseJsonc } from "../../config/src/index.js";
import type { Language } from "./bridge.js";

/**
 * The app's languages (D-1005): each file of `words` is one, named by its code. Every word the app shows is in them; a
 * language is added by adding a file, and nothing else. English is the complete one: a word another file lacks is shown
 * in English, and the tests refuse a shipped file that lacks one.
 */
export const WORDS_FOLDER = new URL("../words/", import.meta.url);

const File = z.strictObject({ schema: z.literal(1), name: z.string().min(1), direction: z.enum(["ltr", "rtl"]), words: z.record(z.string().regex(/^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*$/), z.string().min(1)) });

export function readLanguage(code: string, text: string): Language {
  const read = parseJsonc(text);
  if (!read.ok) throw new Error(`the app's words in ${code} do not read: ${read.reason}`);
  const { name, direction, words } = File.parse(read.value);
  return { code, name, direction, words };
}

export function loadLanguages(folder: URL = WORDS_FOLDER): Language[] {
  return readdirSync(folder)
    .filter((file) => file.endsWith(".jsonc"))
    .sort()
    .map((file) => readLanguage(file.slice(0, -".jsonc".length), readFileSync(new URL(file, folder), "utf8")));
}
