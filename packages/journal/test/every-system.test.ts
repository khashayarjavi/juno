import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type EntryDraft, JournalWriter, verifyTrajectory } from "../src/index.js";

/** Phase 3A Increment 3A.2: "A journal written on one system verifies on another." */
const FIXTURE = new URL("./journal-from-linux.json", import.meta.url);
const TASK = "task-every-system";

let folder: string;
beforeEach(() => {
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-journal-")));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** Every file of a journal, by its name with `/`, its bytes in base64. */
function filesOf(root: string): Record<string, string> {
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  return Object.fromEntries(files.map((file) => [file.slice(root.length + 1).split(sep).join("/"), readFileSync(file).toString("base64")] as const).sort(([a], [b]) => (a < b ? -1 : 1)));
}

function write(root: string): void {
  let tick = Date.parse("2026-12-23T09:00:00Z");
  const writer = JournalWriter.open(root, { clock: () => new Date((tick += 1000)) });
  const note: EntryDraft = {
    kind: "note", actor: "runner", provider: null, data_class: { sensitivity: "internal", integrity: "operator" },
    cost: { tokens_in: 0, tokens_out: 0, tokens_cached: 0, currency: 0, duration_ms: 0 },
  };
  // A Persian name, a line ending of each kind, and a path of each system: text is bytes, whatever wrote it.
  for (const text of ["one line\n", "two\r\nlines\r\n", "پروژه/یادداشت.txt", "C:\\Users\\me\\project", ""]) writer.append(TASK, note, new TextEncoder().encode(text));
}

describe("a journal is the same on every system (Phase 3A Increment 3A.2)", () => {
  // proves 3A.2: what this system writes is byte for byte what Linux wrote, so each verifies on every other
  it("writes the very bytes Linux writes", () => {
    const root = join(folder, "journal");
    write(root);
    const written = filesOf(root);
    if (process.env["JUNO_WRITE_JOURNAL_FIXTURE"] === "1") writeFileSync(FIXTURE, `${JSON.stringify(written, null, 1)}\n`);
    expect(written).toEqual(JSON.parse(readFileSync(FIXTURE, "utf8")));
    // Not an empty comparison: the head, the entries and one content for each different text.
    expect(Object.keys(written).filter((name) => name.startsWith("blobs/"))).toHaveLength(5);
  });

  // proves 3A.2: a journal carried here from Linux verifies, and one changed byte of it does not
  it("verifies a journal that Linux wrote, and refuses it changed", () => {
    const root = join(folder, "carried");
    const files = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<string, string>;
    for (const [name, bytes] of Object.entries(files)) {
      mkdirSync(join(root, name, ".."), { recursive: true });
      writeFileSync(join(root, name), Buffer.from(bytes, "base64"));
    }
    expect(verifyTrajectory(root, TASK)).toMatchObject({ ok: true });
    const entries = Object.keys(files).find((name) => name.endsWith("/entries.jsonl")) ?? "";
    writeFileSync(join(root, entries), readFileSync(join(root, entries), "utf8").replace("runner", "runnar"));
    expect(verifyTrajectory(root, TASK)).toMatchObject({ ok: false });
  });
});
