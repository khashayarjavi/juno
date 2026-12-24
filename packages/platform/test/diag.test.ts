import { execFile } from "node:child_process";
import { closeSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { it } from "vitest";
import { platform } from "../src/index.js";
const found = await platform().confinement.find(process.env["JUNO_TEST_PARTS"] ?? "", realpathSync.native(tmpdir()));
const writer = `const fs = require("node:fs"); fs.openSync("alive.sign", 0x10000002); const fd = fs.openSync("written-" + process.pid, "a"); fs.writeSync(1, "began\\n"); for (;;) fs.writeSync(fd, "x");`;
const starter = `const { execFile } = require("node:child_process"); for (let i = 0; i < 3; i++) execFile(process.execPath, ["-e", ${JSON.stringify(writer.replace(`fs.openSync("alive.sign", 0x10000002);`, ""))}]); execFile(process.execPath, ["-e", ${JSON.stringify(writer)}]).stdout.pipe(process.stdout);`;
it.each([0, 10])("DIAG with %d busy programs", async (busy) => {
  const { readdirSync } = await import("node:fs");
  const loads = Array.from({ length: busy }, () => execFile(process.execPath, ["-e", "for(;;);"]));
  const took: string[] = [];
  for (let i = 0; i < 25; i++) {
    const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-diag-")));
    await platform().liveness.make(folder, folder, "alive.sign");
    const mine = platform().liveness.hold(folder, "alive.sign");
    if (mine === null) throw new Error("no sign");
    closeSync(mine.fd);
    const sizes = () => readdirSync(folder).filter((name) => name.startsWith("written")).map((name) => { try { return `${name}=${String(statSync(join(folder, name)).size)}`; } catch { return "?"; } }).join();
    const one = found.start?.({ program: process.execPath, args: ["-e", starter], cwd: folder, env: {}, home: "private" }, { home: folder, write: [folder], read: [], refuse: [], keep: [], address: null });
    if (one === undefined) throw new Error("unreachable");
    await new Promise<void>((resolve) => one.stdout.once("data", () => resolve()));
    one.kill("SIGKILL");
    await one.gone;
    const before = sizes();
    const t1 = Date.now();
    while (platform().liveness.held(folder, "alive.sign", mine.pipe) && Date.now() - t1 < 20_000) await new Promise((resolve) => setTimeout(resolve, 5));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const after = sizes();
    took.push(`${String(Date.now() - t1 - 200)}ms ${before === after ? "same" : `CHANGED ${before} -> ${after}`}`);
    try { rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left */ }
  }
  for (const load of loads) load.kill("SIGKILL");
  console.log("→ DIAG", busy, took.join(" | "));
}, 600_000);
