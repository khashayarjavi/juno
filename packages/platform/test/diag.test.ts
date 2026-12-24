import { execFile } from "node:child_process";
import { closeSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { it } from "vitest";
import { platform } from "../src/index.js";
const found = await platform().confinement.find(process.env["JUNO_TEST_PARTS"] ?? "", realpathSync.native(tmpdir()));
it.each([0, 10])("DIAG with %d busy programs", async (busy) => {
  const loads = Array.from({ length: busy }, () => execFile(process.execPath, ["-e", "for(;;);"]));
  const took: string[] = [];
  for (let i = 0; i < 12; i++) {
    const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-diag-")));
    await platform().liveness.make(folder, folder, "alive.sign");
    const mine = platform().liveness.hold(folder, "alive.sign");
    if (mine === null) throw new Error("no sign");
    closeSync(mine.fd);
    const one = found.start?.({ program: process.execPath, args: ["-e", `require("node:fs").openSync("alive.sign", 0x10000002); process.stdout.write("began\\n"); setInterval(() => undefined, 1000);`], cwd: folder, env: {}, home: "private" }, { home: folder, write: [folder], read: [], refuse: [], keep: [], address: null });
    if (one === undefined) throw new Error("unreachable");
    await new Promise<void>((resolve) => one.stdout.once("data", () => resolve()));
    const t0 = Date.now();
    one.kill("SIGKILL");
    await one.gone;
    const t1 = Date.now();
    while (platform().liveness.held(folder, "alive.sign", mine.pipe) && Date.now() - t1 < 20_000) await new Promise((resolve) => setTimeout(resolve, 5));
    const t2 = Date.now();
    let left = "";
    try { rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (error) { left = (error as Error).message.slice(0, 60); }
    took.push(`${String(t1 - t0)}+${String(t2 - t1)}ms rm ${String(Date.now() - t2)} ${left}`);
  }
  for (const load of loads) load.kill("SIGKILL");
  console.log("→ DIAG", busy, took.join(" | "));
}, 600_000);
