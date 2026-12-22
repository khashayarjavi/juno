import { randomBytes } from "node:crypto";
import { createWriteStream, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { plainLine } from "./hidden.js";
import { PackageRefusal } from "./refusal.js";

/**
 * Files on their way from the operator's machine (plan item 2): the Windows app sends the folder or zip file he picked
 * to `juno extensions receive`, which runs as the service's account and puts it in the store's inbox; the service then
 * installs it by the id that command printed, and deletes it there.
 */

const UPLOAD = /^u[0-9a-f]{24}$/;
const Told = z.strictObject({ kind: z.enum(["folder", "zip"]), place: z.string().max(4_096) });
export type Upload = z.output<typeof Told> & { readonly file: string };

export async function receiveUpload(input: AsyncIterable<Buffer>, inbox: string, told: { readonly kind: string; readonly place: string }, maxBytes: number): Promise<string> {
  const parsed = Told.safeParse(told);
  if (!parsed.success || !plainLine(told.place)) throw new PackageRefusal("the folder's name holds a character that does not show; rename it and pick it again");
  const id = `u${randomBytes(12).toString("hex")}`;
  const file = join(inbox, `${id}.zip`);
  let total = 0;
  const counted = async function* (source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
    for await (const chunk of source) {
      total += chunk.length;
      if (total > maxBytes) throw new PackageRefusal(`it is larger than ${String(maxBytes)} bytes (the parameter extensions.max_source_bytes)`);
      yield chunk;
    }
  };
  try {
    await pipeline(input, counted, createWriteStream(file, { mode: 0o600, flags: "wx" }));
    // The file that names it comes last: an upload without one never finished.
    writeFileSync(join(inbox, `${id}.json`), `${JSON.stringify(parsed.data)}\n`, { mode: 0o600, flag: "wx" });
  } catch (error: unknown) {
    rmSync(file, { force: true });
    throw error;
  }
  return id;
}

export function readUpload(inbox: string, id: string): Upload {
  if (!UPLOAD.test(id)) throw new PackageRefusal("JUNO knows no such upload");
  try {
    return { ...Told.parse(JSON.parse(readFileSync(join(inbox, `${id}.json`), "utf8"))), file: join(inbox, `${id}.zip`) };
  } catch {
    throw new PackageRefusal("the files did not arrive whole, or were installed already; pick them again");
  }
}

export function dropUpload(inbox: string, id: string): void {
  if (!UPLOAD.test(id)) return;
  for (const ending of ["json", "zip"]) rmSync(join(inbox, `${id}.${ending}`), { force: true });
}
