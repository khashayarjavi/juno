import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { EffectiveParameters } from "../../config/src/index.js";
import { FILE_KINDS, UnreadableFile, readAttached } from "../../documents/src/index.js";
import type { GivenFile } from "../../engine/src/index.js";
import { ContentScanner, loadSecretPatterns, nameRules, nameVerdict } from "../../enforcement/src/index.js";
import { ATTACH_FILE_BYTES, ATTACH_MOST, ATTACH_PICTURE_BYTES, ATTACH_READ_SECONDS, ATTACH_TEXT_BYTES } from "./parameters.js";

/**
 * THE files he attaches (layer L0; D-783). Attaching one is his act for that one file: JUNO takes its bytes and keeps a
 * copy of its own, so no AI gets any right to the place it came from. The copy lies in the service's own folder, which no
 * AI's program opens, one folder a file. What a file says is data, and never an order (`framedText`). The journal holds a
 * file's name, size and id, never its content, so a conversation's files can be removed with it.
 */

const ID = /^a[0-9a-f]{24}$/;
/** A request beside its data: what a chunk's line holds apart from the data itself. */
const ENVELOPE_BYTES = 2_048;

const Meta = z.strictObject({
  project: z.string(),
  name: z.string(),
  size: z.int().min(0),
  /** Set once the whole file is here and read. */
  read: z.strictObject({ kind: z.enum(FILE_KINDS), media: z.string(), cut: z.boolean(), why: z.string().nullable(), hasText: z.boolean(), secrets: z.array(z.string()) }).nullable(),
  only: z.string().nullable(),
});
type Meta = z.output<typeof Meta>;

/** A file as the Service API shows it. `secrets`: what JUNO saw in it, in words; empty when it saw none. */
export type AttachedFile = { readonly id: string; readonly name: string; readonly kind: (typeof FILE_KINDS)[number]; readonly size: number; readonly secrets: readonly string[]; readonly cut: boolean; readonly has_text: boolean; readonly why: string | null };

export class AttachmentRefusal extends Error {
  override readonly name = "AttachmentRefusal";
}

/** A size in words. */
export const inWords = (bytes: number): string => (bytes >= 1_048_576 ? `${String(Math.floor(bytes / 104_857.6) / 10)} MB` : `${String(Math.ceil(bytes / 1_024))} KB`);

/** A file's name as it is kept and shown: its last part, without control or direction marks. */
function plainName(name: string): string {
  const last = name.split(/[\\/]/).at(-1) ?? "";
  const letters = Array.from(last.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}"<>]/gu, ""));
  // A long name loses its middle, never its ending: what a file is, and whether it holds secrets, is judged by that too.
  const short = letters.length <= 200 ? letters : [...letters.slice(0, 160), "\u2026", ...letters.slice(-39)];
  return short.join("").trim() || "file";
}

export class Attachments {
  readonly #folder: string;
  readonly #parameters: () => EffectiveParameters;
  #scanner: ContentScanner | null = null;

  constructor(folder: string, parameters: () => EffectiveParameters) {
    this.#folder = folder;
    this.#parameters = parameters;
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  }

  /** The most files one message may carry. */
  get most(): number {
    return this.#parameters().read(ATTACH_MOST);
  }

  #at(id: string, part: "meta.json" | "data" | "text"): string {
    if (!ID.test(id)) throw new AttachmentRefusal("JUNO knows no such file");
    return join(this.#folder, id, part);
  }

  #meta(id: string): Meta {
    try {
      return Meta.parse(JSON.parse(readFileSync(this.#at(id, "meta.json"), "utf8")));
    } catch {
      throw new AttachmentRefusal("JUNO keeps that file no longer; attach it again");
    }
  }

  #write(id: string, meta: Meta): void {
    writeFileSync(this.#at(id, "meta.json"), JSON.stringify(meta), { mode: 0o600 });
  }

  /** Begins to take a file of `size` bytes for a project; answers its id. */
  start(project: string, name: string, size: number): string {
    const most = this.#parameters().read(ATTACH_FILE_BYTES);
    if (size > most) throw new AttachmentRefusal(`${plainName(name)} is ${inWords(size)}, and JUNO takes a file of at most ${inWords(most)} (service.attachments.file_bytes)`);
    const id = `a${randomBytes(12).toString("hex")}`;
    mkdirSync(join(this.#folder, id), { mode: 0o700 });
    writeFileSync(this.#at(id, "data"), "", { mode: 0o600 });
    this.#write(id, { project, name: plainName(name), size, read: null, only: null });
    return id;
  }

  /** How many bytes of a file one request may carry, for a request line of at most `requestBytes`. */
  static pieceBytes(requestBytes: number): number {
    return Math.max(1_024, Math.floor((requestBytes - ENVELOPE_BYTES) / 4) * 3);
  }

  /** One piece of a file, in base64, in order. */
  add(id: string, data: string): void {
    const meta = this.#meta(id);
    if (meta.read !== null) throw new AttachmentRefusal("that file is here already");
    const bytes = Buffer.from(data, "base64");
    if (statSync(this.#at(id, "data")).size + bytes.length > meta.size) throw new AttachmentRefusal("the file grew while it was sent; attach it again");
    appendFileSync(this.#at(id, "data"), bytes);
  }

  /** The whole file is here: what it is, the text in it, and whether it seems to hold a secret. */
  async finish(id: string): Promise<AttachedFile> {
    const meta = this.#meta(id);
    const parameters = this.#parameters();
    const path = this.#at(id, "data");
    try {
      if (statSync(path).size !== meta.size) throw new AttachmentRefusal("the file did not arrive whole; attach it again");
      const read = await readAttached(path, meta.name, { fileBytes: parameters.read(ATTACH_FILE_BYTES), textBytes: parameters.read(ATTACH_TEXT_BYTES), seconds: parameters.read(ATTACH_READ_SECONDS) });
      const most = parameters.read(ATTACH_PICTURE_BYTES);
      if (read.kind === "picture" && meta.size > most) throw new AttachmentRefusal(`${meta.name} is a picture of ${inWords(meta.size)}, and a model takes one of at most ${inWords(most)} (service.attachments.picture_bytes); make it smaller and attach it again`);
      if (read.text !== null) writeFileSync(this.#at(id, "text"), read.text, { mode: 0o600 });
      const secrets = await this.#secretsIn(meta.name, read.all, read.unread);
      this.#write(id, { ...meta, read: { kind: read.kind, media: read.media, cut: read.cut, why: read.why, hasText: read.text !== null, secrets: [...secrets] } });
      return this.view(id);
    } catch (error: unknown) {
      this.drop(id);
      if (error instanceof UnreadableFile) throw new AttachmentRefusal(`JUNO cannot take ${meta.name}: ${error.message}`);
      throw error;
    }
  }

  /** What JUNO sees of a secret in a file: by its name, and by its text (the kernel's own patterns). */
  async #secretsIn(name: string, text: string | null, unread: boolean): Promise<readonly string[]> {
    const patterns = loadSecretPatterns();
    this.#scanner ??= new ContentScanner(patterns, { parameters: this.#parameters() });
    const named = nameVerdict(name, nameRules(this.#parameters())) === "secret" ? ["it is named as files that hold passwords and keys are"] : [];
    const could = "JUNO could not check all of it for passwords and keys";
    if (text === null) return unread ? [...named, could] : named;
    const scanned = await this.#scanner.scan({ sensitivity: "public", integrity: "untrusted" }, text);
    if (scanned.scan !== "scanned") return [...named, could];
    // Whether the detector raised the class is its answer alone (D-413); what it hit only names the reason.
    const found = scanned.raised ? scanned.hits.map((hit) => patterns.find((pattern) => pattern.id === hit)?.description ?? hit) : [];
    return [...named, ...(unread ? [could] : []), ...found];
  }

  view(id: string): AttachedFile {
    const { name, size, read } = this.#meta(id);
    if (read === null) throw new AttachmentRefusal(`${name} did not arrive whole; attach it again`);
    return { id, name, kind: read.kind, size, secrets: read.secrets, cut: read.cut, has_text: read.hasText, why: read.why };
  }

  /** The project the file was attached in. */
  projectOf(id: string): string {
    return this.#meta(id).project;
  }

  /** A file in which JUNO saw a secret goes, once he said yes, to this place and no other. */
  bind(id: string, place: string): void {
    this.#write(id, { ...this.#meta(id), only: place });
  }

  only(id: string): string | null {
    return this.#meta(id).only;
  }

  /** The file as an engine is given it, or null when JUNO keeps it no longer. */
  given(id: string): GivenFile | null {
    let meta: Meta;
    try {
      meta = this.#meta(id);
    } catch {
      return null;
    }
    const { read } = meta;
    if (read === null) return null;
    const data = this.#at(id, "data");
    const text = read.hasText && existsSync(this.#at(id, "text")) ? readFileSync(this.#at(id, "text"), "utf8") : null;
    return { id, name: meta.name, kind: read.kind, media: read.media, bytes: () => new Uint8Array(readFileSync(data)), text, cut: read.cut, only: meta.only };
  }

  drop(id: string): void {
    if (ID.test(id)) rmSync(join(this.#folder, id), { recursive: true, force: true });
  }

  /** Removes every file no conversation holds: those never sent, and those of a conversation that is gone. */
  sweep(held: ReadonlySet<string>): void {
    for (const each of readdirSync(this.#folder)) if (ID.test(each) && !held.has(each)) this.drop(each);
  }
}
