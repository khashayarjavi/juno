import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { crc32, inflateRawSync } from "node:zlib";

/** One entry of a zip file, before any of it is read. */
export type ZipEntry = { readonly path: string; readonly kind: "file" | "link" | "other"; readonly executable: boolean; readonly size: number };

export type OpenedZip = { readonly entries: readonly ZipEntry[]; read(entries: readonly ZipEntry[]): Promise<readonly Buffer[]>; close(): void };

/** Why a zip file is not taken. */
export class ZipRefusal extends Error {
  override readonly name = "ZipRefusal";
}

/**
 * A zip file read in place (plan item 2): its list, then the bytes of the entries asked for, each no longer than the
 * list says, so a small file cannot unpack into a huge one. Only what the list and each entry's own header agree on is
 * taken. JUNO adds no dependency for it: the format's plain and deflated entries are all a package needs.
 */

const END = 0x06054b50;
const ENTRY = 0x02014b50;
const LOCAL = 0x04034b50;
const END_BYTES = 22;
const ENTRY_BYTES = 46;
const LOCAL_BYTES = 30;
/** The end record may be followed by a comment of at most this many bytes (its length is a 16-bit number). */
const COMMENT_BYTES = 0xffff;
const TYPE = 0o170000;
const REGULAR = 0o100000;
const LINK = 0o120000;
const FOLDER = 0o040000;

type Listed = ZipEntry & { readonly at: number; readonly stored: number; readonly method: number; readonly crc: number; readonly name: Buffer };

const broken = (why: string): ZipRefusal => new ZipRefusal(`JUNO cannot read the zip file: ${why}`);

function nameOf(raw: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
  } catch {
    throw broken("a file name in it is not written in UTF-8");
  }
}

/** `over`: what is said of a file larger than `maxBytes`. */
export function openZip(file: string, maxBytes: number, over: string): OpenedZip {
  const fd = openSync(file, "r");
  const readAt = (at: number, length: number): Buffer => {
    const bytes = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
      const got = readSync(fd, bytes, done, length - done, at + done);
      if (got === 0) throw broken("it ends too early");
      done += got;
    }
    return bytes;
  };
  try {
    const size = fstatSync(fd).size;
    if (size > maxBytes) throw new ZipRefusal(over);
    if (size < END_BYTES) throw broken("it is not a zip file");
    const tail = readAt(Math.max(0, size - END_BYTES - COMMENT_BYTES), Math.min(size, END_BYTES + COMMENT_BYTES));
    let end = tail.length - END_BYTES;
    while (end >= 0 && !(tail.readUInt32LE(end) === END && end + END_BYTES + tail.readUInt16LE(end + 20) === tail.length)) end -= 1;
    if (end < 0) throw broken("it is not a zip file, or it is cut off");
    const count = tail.readUInt16LE(end + 10);
    const listBytes = tail.readUInt32LE(end + 12);
    const listAt = tail.readUInt32LE(end + 16);
    if (tail.readUInt16LE(end + 4) !== 0 || tail.readUInt16LE(end + 8) !== count) throw broken("it is one part of several");
    if (count === 0xffff || listAt === 0xffffffff) throw broken("it is in the format for very large archives");
    if (listAt + listBytes > size) throw broken("its list lies outside it");
    const list = readAt(listAt, listBytes);
    const entries: Listed[] = [];
    let at = 0;
    for (let index = 0; index < count; index += 1) {
      if (at + ENTRY_BYTES > list.length || list.readUInt32LE(at) !== ENTRY) throw broken("its list is damaged");
      const [nameBytes, extraBytes, noteBytes] = [list.readUInt16LE(at + 28), list.readUInt16LE(at + 30), list.readUInt16LE(at + 32)];
      const next = at + ENTRY_BYTES + nameBytes + extraBytes + noteBytes;
      if (next > list.length) throw broken("its list is damaged");
      const name = list.subarray(at + ENTRY_BYTES, at + ENTRY_BYTES + nameBytes);
      const path = nameOf(name);
      if ((list.readUInt16LE(at + 8) & 1) !== 0) throw broken("it is locked with a password");
      const mode = list.readUInt32LE(at + 38) >>> 16;
      const type = mode & TYPE;
      if (!path.endsWith("/") && type !== FOLDER) {
        const kind = type === LINK ? "link" : type === REGULAR || type === 0 ? "file" : "other";
        entries.push({ path, kind, executable: kind === "file" && (mode & 0o111) !== 0, size: list.readUInt32LE(at + 24), stored: list.readUInt32LE(at + 20), method: list.readUInt16LE(at + 10), crc: list.readUInt32LE(at + 16), at: list.readUInt32LE(at + 42), name });
      }
      at = next;
    }
    const bytesOf = (entry: Listed): Buffer => {
      const local = readAt(entry.at, LOCAL_BYTES);
      if (local.readUInt32LE(0) !== LOCAL) throw broken(`${entry.path} is not where its list says`);
      const nameBytes = local.readUInt16LE(26);
      if (!readAt(entry.at + LOCAL_BYTES, nameBytes).equals(entry.name)) throw broken(`it names one file in two ways (${JSON.stringify(entry.path)})`);
      const stored = readAt(entry.at + LOCAL_BYTES + nameBytes + local.readUInt16LE(28), Math.min(entry.stored, size));
      let bytes: Buffer;
      if (entry.method === 0) bytes = stored;
      else if (entry.method === 8) {
        try {
          bytes = inflateRawSync(stored, { maxOutputLength: Math.max(1, entry.size) });
        } catch {
          throw broken(`${entry.path} does not unpack to the size its list gives`);
        }
      } else throw broken(`${entry.path} is packed in a way JUNO does not know`);
      if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) throw broken(`${entry.path} is damaged`);
      return bytes;
    };
    const known = new Map<ZipEntry, Listed>(entries.map((entry) => [entry, entry]));
    return {
      entries,
      read: (asked) =>
        Promise.resolve().then(() =>
          asked.map((entry) => {
            const listed = known.get(entry);
            if (listed === undefined) throw broken(`it has no ${entry.path}`);
            return bytesOf(listed);
          }),
        ),
      close: () => {
        closeSync(fd);
      },
    };
  } catch (error: unknown) {
    closeSync(fd);
    throw error;
  }
}
