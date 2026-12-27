import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { excelText, UnreadableFile, wordText } from "./office.js";
import { readingOrder } from "./visual.js";
import { ZipRefusal } from "./zip.js";

/**
 * THE reading of a file he attaches (D-413, D-783): what it is, by what it holds and not by its name alone, and the text
 * in it. A picture and a PDF go to a model that takes them as they are; every other file goes as its text.
 */

export const FILE_KINDS = ["picture", "pdf", "text"] as const;
export type FileKind = (typeof FILE_KINDS)[number];

export type ReadFile = {
  readonly kind: FileKind;
  /** Its media type, as a provider is told it. */
  readonly media: string;
  /** The text in it, cut at `textBytes`; null for a picture, and for a PDF with no text that could be read. */
  readonly text: string | null;
  readonly cut: boolean;
  /** All the text that can leave with the file (a PDF that goes as it is carries more than `text`), to look for secrets in. */
  readonly all: string | null;
  /** Not all of it could be read, so nobody can say it holds no secret. */
  readonly unread: boolean;
  /** Why no text could be read from a PDF, for him; null otherwise. */
  readonly why: string | null;
};

export type ReadLimits = { readonly fileBytes: number; readonly textBytes: number; readonly seconds: number };

export { UnreadableFile };

/** How many times a document may unpack past the most a file may be. */
const UNPACKED = 10;
/** The most pages of one PDF whose text is read, and the most memory its reading may take (512 MB). */
const PDF_PAGES = 1_000;
const PDF_MEMORY = "--max-old-space-size=512";

const starts = (bytes: Buffer, ...values: readonly number[]): boolean => values.every((value, at) => bytes[at] === value);

/** The picture a file holds, or null. */
function pictureType(bytes: Buffer): string | null {
  if (starts(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(bytes, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (bytes.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  if (bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

/** The words of a file of text, in UTF-8 or marked UTF-16; null for anything else. */
function textOf(bytes: Buffer): string | null {
  const marked = starts(bytes, 0xff, 0xfe) ? "utf-16le" : starts(bytes, 0xfe, 0xff) ? "utf-16be" : "utf-8";
  try {
    const text = new TextDecoder(marked, { fatal: true }).decode(bytes);
    return text.includes("\u0000") ? null : text;
  } catch {
    return null;
  }
}

/** `text` in at most `bytes` of UTF-8, ended at a whole character. */
function atMost(text: string, bytes: number): { readonly text: string; readonly cut: boolean } {
  const all = Buffer.from(text, "utf8");
  if (all.length <= bytes) return { text, cut: false };
  let end = bytes;
  while (end > 0 && ((all[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return { text: all.subarray(0, end).toString("utf8"), cut: true };
}

/** A file that goes as its text: what is kept is all that can leave. */
function asText(text: string, textBytes: number): ReadFile {
  const kept = atMost(text, textBytes);
  return { kind: "text", media: "text/plain", ...kept, all: kept.text, unread: false, why: null };
}

type PdfAnswer = { readonly pages?: readonly string[]; readonly total?: number; readonly failed?: string; readonly name?: string };

const PDF_PROGRAM = fileURLToPath(new URL("./pdf-text.mjs", import.meta.url));
/** The most its answer may be, in bytes. */
const PDF_ANSWER_BYTES = 64 * 1024 * 1024;

function pdfText(file: string, seconds: number): Promise<{ readonly text: string | null; readonly cut: boolean; readonly why: string | null; readonly unread: boolean }> {
  const none = (why: string, unread = true) => ({ text: null, cut: false, why, unread });
  // Its environment holds nothing of the service's (on Windows node needs to know where Windows is).
  const env = process.env["SystemRoot"] === undefined ? {} : { SystemRoot: process.env["SystemRoot"] };
  return new Promise((resolve) => {
    execFile(process.execPath, [PDF_MEMORY, PDF_PROGRAM, file, String(PDF_PAGES)], { env, timeout: seconds * 1_000, maxBuffer: PDF_ANSWER_BYTES, windowsHide: true, encoding: "utf8" }, (error, stdout) => {
      if (error !== null) return resolve(none(error.killed === true ? `reading it took more than ${String(seconds)} seconds` : "it could not be read"));
      let answer: PdfAnswer;
      try {
        answer = JSON.parse(stdout) as PdfAnswer;
      } catch {
        return resolve(none("it could not be read"));
      }
      const { pages, total = 0, failed, name } = answer;
      if (pages === undefined) return resolve(none(name === "PasswordException" ? "it is locked with a password" : /Cannot find module|ERR_MODULE_NOT_FOUND/.test(failed ?? "") ? "this copy of JUNO has no part that reads PDFs" : "it is damaged, or not a PDF"));
      const text = pages.map((page) => page.split("\n").map(readingOrder).join("\n").trim()).join("\n\n").trim();
      resolve(text === "" ? none("it holds no text (it may be scanned pages)", total > pages.length) : { text, cut: total > pages.length, why: null, unread: total > pages.length });
    });
  });
}

const ending = (name: string): string => name.slice(name.lastIndexOf(".") + 1).toLowerCase();

/**
 * Reads the file at `path`, which he calls `name`. Throws `UnreadableFile`, with why in plain words, for a kind JUNO does
 * not take. The caller has judged the file's size.
 */
export async function readAttached(path: string, name: string, { fileBytes, textBytes, seconds }: ReadLimits): Promise<ReadFile> {
  const bytes = readFileSync(path);
  const picture = pictureType(bytes);
  if (picture !== null) return { kind: "picture", media: picture, text: null, all: null, unread: false, cut: false, why: null };
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-") {
    const read = await pdfText(path, seconds);
    const kept = read.text === null ? { text: null, cut: false } : atMost(read.text, textBytes);
    return { kind: "pdf", media: "application/pdf", text: kept.text, all: read.text, unread: read.unread, why: read.why, cut: kept.cut || read.cut };
  }
  const office = { docx: wordText, xlsx: excelText, docm: wordText, xlsm: excelText }[ending(name)];
  if (office !== undefined && starts(bytes, 0x50, 0x4b)) {
    try {
      return asText(await office(path, fileBytes, fileBytes * UNPACKED, textBytes), textBytes);
    } catch (error: unknown) {
      if (error instanceof ZipRefusal) throw new UnreadableFile(error.message);
      throw error;
    }
  }
  if (["doc", "xls"].includes(ending(name))) throw new UnreadableFile("it is in the old Office format; save it as .docx or .xlsx and attach that");
  const text = textOf(bytes);
  if (text === null) throw new UnreadableFile("it is not a kind JUNO reads (a picture: PNG, JPEG, GIF or WebP; a PDF; text or code; Word .docx; Excel .xlsx)");
  return asText(text, textBytes);
}
