import { mkdirSync, renameSync, rmSync } from "node:fs";
import process from "node:process";
import { platform } from "../../platform/src/index.js";
import { type EntryDraft, JournalWriter } from "../src/index.js";

// Writes one record in a journal below a held folder, deletes that folder, and writes again (B-693; see
// gone-folder.test.ts, which runs this in a process of its own: a freeze must not take the test with it).
const root = process.argv[2] ?? "";
const NOTE: EntryDraft = {
  kind: "note", actor: "runner", provider: null, data_class: { sensitivity: "internal", integrity: "operator" },
  cost: { tokens_in: 0, tokens_out: 0, tokens_cached: 0, currency: 0, duration_ms: 0 },
};
mkdirSync(root);
const files = platform().files;
const folder = files.openFolder(root);
const writer = JournalWriter.open(files.held(folder));
writer.append("task-before", NOTE, new TextEncoder().encode("one"));
process.stdout.write("kept: 1\n");
try {
  rmSync(root, { recursive: true });
} catch {
  // Where a held folder cannot be deleted, its name can still be taken away.
  renameSync(root, `${root}-gone`);
  rmSync(`${root}-gone`, { recursive: true, force: true });
}
try {
  writer.append("task-after", NOTE, new TextEncoder().encode("two"));
  process.stdout.write("written\n");
} catch (error: unknown) {
  process.stdout.write(`refused: ${error instanceof Error ? error.message : String(error)}\n`);
}
