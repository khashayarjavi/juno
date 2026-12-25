import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { inflateSync } from "node:zlib";
import { PackageRefusal } from "./refusal.js";

/**
 * What a git server sends, read by JUNO itself (Phase 3A Increment 3A.10; D-759): a pack of objects, in git's own format
 * (https://git-scm.com/docs/pack-format). An object's name is the sum of its content, and JUNO makes each name from what
 * it was sent: what is found under a name is that very thing, whoever sent it. Nothing is written to the disk.
 */

const KINDS = { 1: "commit", 2: "tree", 3: "blob", 4: "tag" } as const;
type Kind = (typeof KINDS)[keyof typeof KINDS];
const BY_PLACE = 6;
const BY_NAME = 7;

export type GitObject = { readonly kind: Kind; readonly bytes: Buffer };
/** One entry of the pack: whole, or what it changes in another (`base`: its place in the pack, or its name). */
type Entry = { readonly at: number; readonly size: number; readonly whole: Kind | null; readonly base: number | string | null };

export type PackBounds = { readonly algorithm: "sha1" | "sha256"; /** The most bytes of one object. */ readonly bytes: number; readonly objects: number };

/** Lets JUNO do its other work, and ends here when the time is over. */
export async function breathe(signal: AbortSignal): Promise<void> {
  await setImmediate();
  signal.throwIfAborted();
}
/** So many small steps are done in a moment nobody notices; then others have their turn. */
export const STEPS = 16_384;

/** Nothing in a pack is this large: a number that goes on beyond it was not written by git. */
const LARGEST = 2 ** 45;

const broken = (): PackageRefusal => new PackageRefusal("the project's files did not arrive as git writes them");

export class GitPack {
  readonly #pack: Buffer;
  readonly #bounds: PackBounds;
  readonly #entries = new Map<number, Entry>();
  readonly #named = new Map<string, { readonly at: number; readonly kind: Kind; readonly size: number }>();
  /** Objects read lately, for the ones that build on them: never more than one object's bound in all. */
  readonly #kept = new Map<number, GitObject>();
  #keptBytes = 0;

  private constructor(pack: Buffer, bounds: PackBounds) {
    this.#pack = pack;
    this.#bounds = bounds;
  }

  static async read(bytes: Buffer, bounds: PackBounds, signal: AbortSignal): Promise<GitPack> {
    const pack = new GitPack(bytes, bounds);
    await pack.#index(signal);
    return pack;
  }

  /** The object of this name; null: it was not sent. `signal` ends the reading. */
  async object(name: string, signal: AbortSignal): Promise<GitObject | null> {
    const found = this.#named.get(name);
    return found === undefined ? null : this.#read(found.at, signal);
  }

  /** What the object of this name is, and how large; null: it was not sent. */
  about(name: string): { readonly kind: Kind; readonly size: number } | null {
    return this.#named.get(name) ?? null;
  }

  #byte(at: number): number {
    const byte = this.#pack[at];
    if (byte === undefined) throw broken();
    return byte;
  }

  #inflated(at: number, size: number): { readonly bytes: Buffer; readonly read: number } {
    if (size > this.#bounds.bytes) throw new PackageRefusal(`it holds a file larger than ${String(this.#bounds.bytes)} bytes (the parameter extensions.max_source_bytes)`);
    try {
      const { buffer, engine } = inflateSync(this.#pack.subarray(at), { maxOutputLength: Math.max(1, size), info: true }) as unknown as { readonly buffer: Buffer; readonly engine: { readonly bytesWritten: number } };
      if (buffer.length === size) return { bytes: buffer, read: engine.bytesWritten };
    } catch {
      // Said below: what does not unpack is not git's.
    }
    throw broken();
  }

  /** The head of the entry at `at`: what it is, how large, and where its content begins. */
  #head(at: number): Entry {
    const start = at;
    let byte = this.#byte(at++);
    const type = (byte >> 4) & 7;
    let size = byte & 15;
    for (let scale = 16; byte >= 128; scale *= 128) {
      if (scale > LARGEST) throw broken();
      byte = this.#byte(at++);
      size += (byte & 127) * scale;
    }
    if (type === BY_NAME) {
      const length = this.#bounds.algorithm === "sha1" ? 20 : 32;
      return { at: at + length, size, whole: null, base: this.#pack.toString("hex", at, at + length) };
    }
    if (type === BY_PLACE) {
      byte = this.#byte(at++);
      let back = byte & 127;
      while (byte >= 128) {
        if (back > LARGEST) throw broken();
        byte = this.#byte(at++);
        back = (back + 1) * 128 + (byte & 127);
      }
      return { at, size, whole: null, base: start - back };
    }
    const whole = KINDS[type as keyof typeof KINDS] as Kind | undefined;
    if (whole === undefined) throw broken();
    return { at, size, whole, base: null };
  }

  /** Finds every object, and makes its name from its content. */
  async #index(signal: AbortSignal): Promise<void> {
    if (this.#pack.toString("latin1", 0, 4) !== "PACK" || this.#pack.length < 12 || this.#pack.readUInt32BE(4) !== 2) throw broken();
    const count = this.#pack.readUInt32BE(8);
    if (count > this.#bounds.objects) throw new PackageRefusal(`it holds ${String(count)} files and folders, more than JUNO looks through (the parameter extensions.max_source_files)`);
    let waiting: number[] = [];
    for (let at = 12, seen = 0; seen < count; seen += 1) {
      await breathe(signal);
      const entry = this.#head(at);
      if (typeof entry.base === "number" && !this.#entries.has(entry.base)) throw broken();
      this.#entries.set(at, entry);
      const { bytes, read } = this.#inflated(entry.at, entry.size);
      if (entry.whole === null) waiting.push(at);
      else this.#name(at, { kind: entry.whole, bytes });
      at = entry.at + read;
    }
    while (waiting.length > 0) {
      const later: number[] = [];
      for (const at of waiting) {
        const base = this.#entries.get(at)?.base;
        if (typeof base === "string" && !this.#named.has(base)) later.push(at);
        else this.#name(at, await this.#read(at, signal));
      }
      // One that builds on what was never sent.
      if (later.length === waiting.length) throw broken();
      waiting = later;
    }
  }

  #name(at: number, { kind, bytes }: GitObject): void {
    this.#named.set(createHash(this.#bounds.algorithm).update(`${kind} ${String(bytes.length)}\0`).update(bytes).digest("hex"), { at, kind, size: bytes.length });
  }

  async #read(at: number, signal: AbortSignal): Promise<GitObject> {
    const changes: Entry[] = [];
    let place = at;
    let found = this.#kept.get(place);
    while (found === undefined) {
      await breathe(signal);
      const entry = this.#entries.get(place);
      if (entry === undefined || changes.length > this.#entries.size) throw broken();
      if (entry.whole !== null) found = { kind: entry.whole, bytes: this.#inflated(entry.at, entry.size).bytes };
      else {
        changes.push(entry);
        place = typeof entry.base === "string" ? (this.#named.get(entry.base)?.at ?? -1) : Number(entry.base);
        found = this.#kept.get(place);
      }
    }
    for (const entry of changes.reverse()) {
      await breathe(signal);
      found = { kind: found.kind, bytes: await this.#changed(found.bytes, this.#inflated(entry.at, entry.size).bytes, signal) };
    }
    this.#keep(at, found);
    return found;
  }

  #keep(at: number, object: GitObject): void {
    if (this.#kept.has(at) || object.bytes.length > this.#bounds.bytes) return;
    this.#kept.set(at, object);
    this.#keptBytes += object.bytes.length;
    for (const [oldest, { bytes }] of this.#kept) {
      if (this.#keptBytes <= this.#bounds.bytes) return;
      this.#kept.delete(oldest);
      this.#keptBytes -= bytes.length;
    }
  }

  /** `base` with the changes one entry names: pieces of it copied, and new bytes between them. */
  async #changed(base: Buffer, change: Buffer, signal: AbortSignal): Promise<Buffer> {
    let at = 0;
    const next = (): number => {
      const byte = change[at++];
      if (byte === undefined) throw broken();
      return byte;
    };
    const size = (): number => {
      let [byte, value, scale] = [next(), 0, 1];
      for (; ; byte = next(), scale *= 128) {
        if (scale > LARGEST) throw broken();
        value += (byte & 127) * scale;
        if (byte < 128) return value;
      }
    };
    if (size() !== base.length) throw broken();
    const whole = size();
    if (whole > this.#bounds.bytes) throw new PackageRefusal(`it holds a file larger than ${String(this.#bounds.bytes)} bytes (the parameter extensions.max_source_bytes)`);
    const made = Buffer.alloc(whole);
    let to = 0;
    for (let steps = 1; at < change.length; steps += 1) {
      if (steps % STEPS === 0) await breathe(signal);
      const order = next();
      const piece = (): Buffer => {
        if (order < 128) return change.subarray(at, (at += order));
        let [from, length] = [0, 0];
        for (let bit = 0; bit < 4; bit += 1) if ((order & (1 << bit)) !== 0) from += next() * 2 ** (8 * bit);
        for (let bit = 0; bit < 3; bit += 1) if ((order & (16 << bit)) !== 0) length += next() * 2 ** (8 * bit);
        if (length === 0) length = 0x10000;
        if (from + length > base.length) throw broken();
        return base.subarray(from, from + length);
      };
      const bytes = piece();
      if (order === 0 || to + bytes.length > whole) throw broken();
      bytes.copy(made, to);
      to += bytes.length;
    }
    if (to !== whole) throw broken();
    return made;
  }
}
