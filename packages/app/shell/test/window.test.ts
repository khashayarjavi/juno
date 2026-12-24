import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { shellConformance, WindowShell } from "../../src/index.js";
import { sourcePages } from "../../browser/shell.js";

/** Phase 3B Increment 3B.6, what does not wait for setup: the app's own window, on this system's own web view. */

const program = process.env["JUNO_WINDOW"] ?? "";
let data: string;
const troubles: string[] = [];
const shell = (): WindowShell => new WindowShell({ program, data, title: "JUNO", size: { width: 1000, height: 700 }, approve: () => Promise.resolve(null), trouble: (text) => void troubles.push(text) });

beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "juno-window-"));
});
afterEach(() => rmSync(data, { recursive: true, force: true, maxRetries: 10 }));

describe("the app's window", () => {
  // proves R1 and D-1004: it keeps every line of the shell's contract, on the web view this system has
  it("keeps the shell's contract", async () => {
    const report = await shellConformance(shell(), sourcePages);
    expect(report.failures).toEqual([]);
    expect(report.passed).toBe(true);
  });

  // proves D-1015: a window that cannot open says so, and does not leave its starter waiting
  it("says why when it cannot open", async () => {
    const broken = new WindowShell({ program: join(data, "none"), data, title: "JUNO", size: { width: 1, height: 1 }, approve: () => Promise.resolve(null) });
    await expect(broken.open({ start: "/", file: () => null, heard: () => undefined })).rejects.toThrow("the window did not open");
  });
});
