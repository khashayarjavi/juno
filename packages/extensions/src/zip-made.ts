import { readFileSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { PackageRefusal } from "./refusal.js";

/** The zip files JUNO makes: of a folder the operator picked (D-732), and of the packages its tests install. */

/** One file of a zip file; `mode` is its Unix mode (a link is 0o120777, its content the target). */
export type FixtureFile = { readonly path: string; readonly content: string | Buffer; readonly mode?: number };
/** A zip file of these files, stored as they are. */
export function packZip(files: readonly FixtureFile[]): Buffer {
  const parts: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const { path, content, mode = 0o100644 } of files) {
    const name = Buffer.from(path, "utf8");
    const bytes = Buffer.from(content);
    const facts = Buffer.alloc(26);
    facts.writeUInt16LE(20, 0);
    facts.writeUInt16LE(0x0800, 2);
    facts.writeUInt32LE(crc32(bytes), 10);
    facts.writeUInt32LE(bytes.length, 14);
    facts.writeUInt32LE(bytes.length, 18);
    facts.writeUInt16LE(name.length, 22);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE((mode << 16) >>> 0, 6);
    rest.writeUInt32LE(at, 10);
    list.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 3]), facts, rest, name);
    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), facts, name, bytes]);
    parts.push(local);
    at += local.length;
  }
  const listed = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(listed.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, listed, end]);
}

/**
 * A picked folder's files as one zip file. A link goes in as a link, never as what it points to: JUNO judges where it
 * leads. The folder's own `.git` stays behind. More than `most` bytes is refused before it is read.
 */
export function packFolder(folder: string, most: number): Buffer {
  const files: FixtureFile[] = [];
  let total = 0;
  const walk = (inside: string): void => {
    for (const entry of readdirSync(join(folder, inside), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.name === ".git") continue;
      const path = inside === "" ? entry.name : `${inside}/${entry.name}`;
      const at = join(folder, path);
      if (entry.isSymbolicLink()) files.push({ path, content: readlinkSync(at).replaceAll("\\", "/"), mode: 0o120777 });
      else if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        total += statSync(at).size;
        if (total > most) throw new PackageRefusal(`this folder holds more than ${String(most)} bytes, the most JUNO takes at once (the parameter extensions.max_source_bytes). Choose the package's own folder`);
        files.push({ path, content: readFileSync(at) });
      }
    }
  };
  walk("");
  return packZip(files);
}
