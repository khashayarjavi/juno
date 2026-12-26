import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { EffectiveParameters } from "../../config/src/index.js";
import { Door } from "../../engine/src/index.js";
import { serviceRegistry } from "../../mediated/src/index.js";
import { boxLauncher, platform } from "../../platform/src/index.js";
import { engineBoxes } from "../src/index.js";
it("probes", async () => {
  const parts = process.env["JUNO_TEST_PARTS"] ?? "";
  const found = await platform().confinement.find(parts, realpathSync.native(tmpdir()));
  let all = `${found.level} ${found.how}\n`;
  for (const folder of [join(tmpdir(), "a b", "shop"), "C:\\Projects\\a b\\shop", "D:\\Projects\\a b", "D:\\one"]) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "page.html"), "x");
    const git = platform().programs.git;
    execFileSync(git, ["init", "-q", folder]);
    const exchange = join(tmpdir(), "ex");
    mkdirSync(exchange, { recursive: true });
    const box = await engineBoxes(exchange, EffectiveParameters.defaults(serviceRegistry([])), found.level)(folder);
    const shell = platform().programs.commandShell;
    for (const [program, args] of [[join(parts, "probe.exe"), []], [git, ["status", "--short"]], [shell?.program ?? "", shell?.run(shell.write(git, ["status", "--short"]) ?? "") ?? []]] as const) {
      const one = boxLauncher(found, 0).launch({ program, args, cwd: folder, env: {}, home: "private", confines: box.confines({ read: [parts], keep: [], address: new Door({ hosts: [] }).open }) });
      for (const stream of [one.stdout, one.stderr]) stream?.on("data", (chunk: Buffer) => (all += chunk.toString("utf8")));
      await one.gone;
      all += `--- ${program}\n`;
    }
    box.remove();
  }
  process.stderr.write(all);
  expect(all).toContain("cwd");
}, 600_000);
