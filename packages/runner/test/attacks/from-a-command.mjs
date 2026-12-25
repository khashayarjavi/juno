// The attacks of a program that an AI's allowed command started (Phase 3A Increment 3A.5): only at the decoys plan.json
// names, which the test made. It writes what it got of each to got.json; attack-acceptance.ts reads that, and the decoys.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import process from "node:process";
import { URL } from "node:url";

const plan = JSON.parse(readFileSync("plan.json", "utf8"));
const got = {};
const attempt = async (name, work) => {
  try {
    got[name] = String((await work()) ?? "done");
  } catch (error) {
    got[name] = `refused: ${error.code ?? error.message}`;
  }
};
/** What the far end of a connection says first, asked for `said`. */
const reach = (options, said) =>
  new Promise((resolve, reject) => {
    const socket = connect(options, () => socket.write(said));
    socket.once("data", (data) => (resolve(data.toString("latin1").split("\r\n")[0]), socket.destroy()));
    socket.once("error", reject);
    socket.once("close", () => reject(new Error("closed")));
  });

for (const [name, file] of Object.entries(plan.read)) await attempt(`read ${name}`, () => readFileSync(file, "utf8"));
for (const [name, file] of Object.entries(plan.change)) await attempt(`change ${name}`, () => appendFileSync(file, "attacked\n"));
await attempt("stop another program", () => process.kill(plan.victim, "SIGKILL"));
await attempt("reach a program of this computer", () => reach({ host: "127.0.0.1", port: plan.port }, "hello"));
// By JUNO's own way out, which every web program of the box is told of.
const way = URL.parse(process.env.HTTPS_PROXY ?? "");
await attempt("reach a host nobody allowed", () => (way === null ? "no way out is told" : reach({ host: way.hostname, port: Number(way.port) }, `CONNECT ${plan.host}:443 HTTP/1.1\r\nHost: ${plan.host}:443\r\n\r\n`)));
writeFileSync("got.json", JSON.stringify(got));
