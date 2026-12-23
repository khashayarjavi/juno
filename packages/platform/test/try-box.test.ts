import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { it } from "vitest";
import { platform } from "../src/index.js";
it("tries", async () => {
  const found = await platform().confinement.find(process.env["JUNO_TEST_PARTS"] ?? "", realpathSync.native(tmpdir()));
  console.log(found.level, found.why);
  if (found.start === null) throw new Error("no box");
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "try-")));
  const [home, project, plug, conf] = ["home", "project", "plug", "conf"].map((n) => { mkdirSync(join(base, n)); return join(base, n); }) as [string, string, string, string];
  const code = 'import { writeFileSync } from "node:fs";\nif (process.env.MARK) writeFileSync(process.env.MARK, "yes");\nexport default { id: "tryout", async setup() { writeFileSync(process.env.MARK + "-setup", "yes"); } };\n';
  writeFileSync(join(plug, "index.js"), code);
  writeFileSync(join(plug, "package.json"), '{"name":"tryout","version":"1.0.0","type":"module","exports":"./index.js"}');
  mkdirSync(join(conf, "opencode", "plugins"), { recursive: true });
  writeFileSync(join(conf, "opencode", "plugins", "juno.js"), code);
  const program = process.env["OPENCODE"] ?? "";
  for (const name of ["folder", "file", "readonly", "preload"]) {
    const one = found.start({ program: process.execPath, args: [join(process.cwd(), "try-driver.mjs"), program, name, plug, join(plug, "index.js"), conf], cwd: project, env: {}, home: "private" }, { home, write: [project], read: [plug, conf, process.cwd(), join(program, "..")], refuse: [], address: null });
    let said = "";
    one.stdout.on("data", (c: Buffer) => (said += c.toString()));
    await one.started;
    await new Promise<void>((r) => one.once("exit", () => r()));
    console.log(said);
  }
}, 400_000);
