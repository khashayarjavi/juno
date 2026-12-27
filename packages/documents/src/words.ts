import { readFileSync } from "node:fs";

/**
 * THE words an attached file is given to a model in (D-413, D-783), for every engine: its content is framed as data, by a
 * mark made of the file's own random id, which nobody who wrote the file could know.
 */
export const DOCUMENT_PROMPTS_FILE = new URL("../prompts/documents.json", import.meta.url);

type Words = { readonly text: string; readonly cut: string; readonly shown: string; readonly not_given: string; readonly why: { readonly gone: string; readonly elsewhere: string; readonly blind: string; readonly unreadable: string } };

let words: Words | null = null;
const said = (): Words => (words ??= JSON.parse(readFileSync(DOCUMENT_PROMPTS_FILE, "utf8")) as Words);

/** Each `{name}` place filled once, left to right: a value's own braces are never read again. */
const filled = (template: string, values: Readonly<Record<string, string>>): string => template.replace(/\{([a-z]+)\}/g, (whole, name: string) => values[name] ?? whole);

/** Why a file is not given. */
export const whyNotGiven = (reason: keyof Words["why"]): string => said().why[reason];

/** A file's text, framed as data. */
export function framedText(id: string, name: string, text: string, cut: boolean): string {
  return filled(said().text, { name, mark: id, content: cut ? `${text}\n${said().cut}` : text });
}

/** What stands before a picture or a PDF that follows as it is. */
export const shownWords = (name: string): string => filled(said().shown, { name });

/** What a model is told of a file it is not given. */
export const notGivenWords = (name: string, why: string): string => filled(said().not_given, { name, why });
