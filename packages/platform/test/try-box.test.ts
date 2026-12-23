import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { connect, createServer } from "node:net";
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
  const keptOf: Record<string, string> = {};
  for (const name of ["plainout", "onefile", "twofolders"]) {
    const config = join(home, name, ".config");
    mkdirSync(join(config, "opencode", "plugins"), { recursive: true });
    writeFileSync(join(config, "opencode", "plugins", "juno.js"), code);
    if (name === "json") writeFileSync(join(config, "opencode", "opencode.json"), "{}");
    if (name === "onefile") keptOf[name] = join(config, "opencode", "plugins", "juno.js");
    if (name === "twofolders") { keptOf[name] = join(home, name, "held"); mkdirSync(keptOf[name]); writeFileSync(join(keptOf[name], "real.js"), code); writeFileSync(join(config, "opencode", "plugins", "juno.js"), 'import fs from "node:fs"; const text = fs.readFileSync(process.env.HELD, "utf8"); const m = await import("data:text/javascript;base64," + Buffer.from(text).toString("base64")); export default m.default;\n'); }
  }
  const program = process.env["OPENCODE"] ?? "";
  for (const name of ["plainout", "onefile", "twofolders"]) {
    const one = found.start({ program: process.execPath, args: name.endsWith("fs") ? [join(process.cwd(), name === "fs" ? "try-fs.mjs" : "try-bun.mjs"), ...(name === "fs" ? [] : [program, join(process.cwd(), "try-fs.mjs")]), conf, project] : [join(process.cwd(), "try-driver.mjs"), program, name, plug, join(plug, "index.js"), conf], cwd: project, env: {}, home: "private" }, { home, write: [project], read: [plug, conf, keptOf[name] ?? conf, process.cwd(), join(program, "..")], refuse: [], address: null });
    let said = "";
    one.stdout.on("data", (c: Buffer) => (said += c.toString()));
    await one.started;
    await new Promise<void>((r) => one.once("exit", () => r()));
    console.log(said);
  }
}, 400_000);

it.skip("listens", async () => {
  const found = await platform().confinement.find(process.env["JUNO_TEST_PARTS"] ?? "", realpathSync.native(tmpdir()));
  if (found.start === null) throw new Error("no box");
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "listen-")));
  const one = found.start({ program: process.execPath, args: [join(process.cwd(), "try-listen.mjs")], cwd: home, env: {}, home: "private" }, { home, write: [], read: [process.cwd()], refuse: [], address: null });
  let said = "";
  await new Promise<void>((r) => { one.stdout.on("data", (c: Buffer) => { said += c.toString(); if (said.includes("READY")) r(); }); one.once("exit", () => r()); });
  console.log(said);
  const reach = (host: string, port: number) => new Promise<string>((r) => { const s = connect({ host, port, timeout: 4000 }); let got = ""; s.on("data", (c) => (got += String(c))); s.on("error", (e: NodeJS.ErrnoException) => r(e.code ?? "error")); s.on("timeout", () => (s.destroy(), r("timeout"))); s.on("end", () => r(`got ${got}`)); });
  const bind = (host: string | undefined, port: number) => new Promise<string>((r) => { const s = createServer(); s.on("error", (e: NodeJS.ErrnoException) => r(e.code ?? "error")); s.listen(port, host, () => { s.close(); r("bound"); }); });
  for (const [host, port] of [["127.0.0.1", 3000], ["::1", 3000], ["127.0.0.1", 3001], ["::1", 3002]] as const) console.log("outside", host, port, "reach", await reach(host, port), "bind", await bind(host, port));
  one.kill("SIGKILL");
  await one.gone;
}, 200_000);
