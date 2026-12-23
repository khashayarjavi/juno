// The bridge alone, held or not, with much input: how far it gets.
import { execFile } from "node:child_process";
import { outside } from "./packages/platform/src/box/bridge.mjs";
import process from "node:process";
const size = Number(process.argv[2]);
const t0 = Date.now(); const say = (...w) => console.log(Date.now() - t0, ...w);
const child = execFile(process.execPath, ["packages/platform/src/box/bridge.mjs", "0", process.execPath, "-e", "process.stdin.pipe(process.stdout); process.stdin.on('end', () => { process.stderr.write('child saw the end\\n'); process.exitCode = 7; });"], { encoding: "buffer", maxBuffer: Infinity });
const end = outside(child, () => { throw new Error("no"); });
child.stderr.on("data", (c) => say("stderr", String(c)));
let got = 0; end.stdout.on("data", (c) => { if (Math.floor(got / 5e5) !== Math.floor((got += c.length) / 5e5)) say("got", got); });
child.on("exit", (c, s) => say("exit", c, s)); child.on("close", (c, s) => { say("close", c, s, "code", end.code(), "got", got); process.exit(0); });
end.stdin.end(Buffer.alloc(size, "x"));
say("sent");
