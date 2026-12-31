import { ZipRefusal, openZip as openZipFile } from "../../documents/src/index.js";
import { PackageRefusal } from "./refusal.js";
import type { PackageTree } from "./tree.js";

/** A zip file of a package, read by THE zip reader (D-413), its refusals said as a package's. */
export function openZip(file: string, maxBytes: number): PackageTree {
  const refused = (error: unknown): unknown => (error instanceof ZipRefusal ? new PackageRefusal(error.message) : error);
  try {
    const zip = openZipFile(file, maxBytes, `the zip file is larger than ${String(maxBytes)} bytes (the parameter extensions.max_source_bytes)`);
    return {
      entries: zip.entries,
      read: (entries) => zip.read(entries).catch((error: unknown) => Promise.reject(refused(error))),
      close: () => zip.close(),
    };
  } catch (error: unknown) {
    throw refused(error);
  }
}
