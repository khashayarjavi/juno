import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { expect, it } from "vitest";
import { platform } from "../src/index.js";
const SERVER = `import { createServer } from "node:http"; import { connect } from "node:net";
const t0 = Date.now(); const say = (...w) => console.log(Date.now() - t0, ...w);
const OWN = [{ address: "127.0.0.1", family: 4 }, { address: "::1", family: 6 }];
const server = createServer((q, r) => { say("asked", q.url); r.end("hi"); });
server.listen(0, "127.0.0.1", () => { const { port } = server.address(); say("port", port);
 for (const [n, o] of [["plain", { host: "127.0.0.1", port }], ["both", { host: "localhost", port, autoSelectFamily: true, lookup: (_h, _o, a) => a(null, OWN) }]]) { const s = connect(o); s.on("connect", () => say(n, "connected")); s.on("error", (e) => say(n, e.message)); s.on("close", () => say(n, "closed")); s.on("data", (d) => say(n, "data", d.length)); s.write("GET /" + n + " HTTP/1.1\\r\\nhost: x\\r\\nconnection: close\\r\\n\\r\\n"); }
});`;
it("diag", async () => {
  const found = await platform().confinement.find(process.env["JUNO_TEST_PARTS"] ?? "", realpathSync.native(tmpdir()));
  console.log(found.level, found.why);
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "diag-")));
  for (const f of ["p", "h"]) mkdirSync(join(dir, f));
  writeFileSync(join(dir, "p", "s.mjs"), SERVER);
  const t0 = Date.now();
  const child = found.start!({ program: process.execPath, args: ["s.mjs"], cwd: join(dir, "p"), env: {}, home: "private" }, { home: join(dir, "h"), write: [join(dir, "p")], read: [], refuse: [], keep: [], address: null });
  const say = (...w: unknown[]) => console.log("out", Date.now() - t0, ...w);
  let port = 0;
  child.stderr?.on("data", (d) => say("err", String(d)));
  await new Promise<void>((done) => { child.stdout.on("data", (d) => { say(String(d).trim()); const m = /port (\d+)/.exec(String(d)); if (m && port === 0) { port = Number(m[1]); const s = child.reach(port); for (const e of ["end", "close", "error", "data"]) s.on(e, (x: unknown) => { say("reach", e, String(x ?? "").slice(0, 60)); if (e === "close") done(); }); s.write("GET /reach HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n"); } }); setTimeout(done, 20000); });
  child.kill("SIGKILL"); await child.gone; expect(1).toBe(1);
}, 60000);
