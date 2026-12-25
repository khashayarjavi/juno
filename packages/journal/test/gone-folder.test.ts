import { execFile } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OWN_SOURCES } from "../../../test/support/own-copy.js";

const WRITER = fileURLToPath(new URL("./gone-folder.ts", import.meta.url));
/**
 * Only a hang guard (D-471): the program ends by itself in 0.4 s here. The slowest supported machine is a macOS runner,
 * about 8 times as slow on starting Node: 3.2 s, times ten.
 */
const GUARD_MS = 32_000;

let folder: string;
beforeEach(() => {
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-gone-")));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("a journal whose folder is deleted while JUNO holds it", () => {
  // proves B-693: the next record is refused with the reason, at once. Before, Node's own making of folders never
  // returned below a held folder that was gone, and JUNO froze for good; so this runs in a program of its own
  it("refuses the next record, and does not freeze", { timeout: GUARD_MS + 5_000 }, async () => {
    const ended = await new Promise<{ code: unknown; out: string }>((resolve) => {
      execFile(process.execPath, ["--experimental-transform-types", "--import", OWN_SOURCES, WRITER, join(folder, "journal")], { timeout: GUARD_MS, killSignal: "SIGKILL" }, (error, stdout, stderr) => {
        resolve({ code: error === null ? 0 : (error.signal ?? error.code), out: `${stdout}${stderr}` });
      });
    });
    expect(ended.code, ended.out).toBe(0);
    expect(ended.out).toContain("kept: 1");
    expect(ended.out).toContain("refused: ");
  });
});
