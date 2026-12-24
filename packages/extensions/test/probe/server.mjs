import { readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import { URL } from "node:url";

// A local tool server for the isolation proof: its one tool tries to read and to write the paths it is given, as the
// account it runs as, and answers what happened, and the key it was given backwards (JUNO takes a key out of an answer). Revision 2026-07-28 of the protocol.
// Given a `port` of this machine and `hosts`, it tries those too: the hosts by the way out it was told of (P3A-R5).
const attempt = (work) => {
  try {
    work();
    return "ok";
  } catch (error) {
    return error.code;
  }
};
/** What the far end says first; `said` is what it is asked. */
const reach = (options, said) =>
  new Promise((resolve) => {
    const socket = connect(options, () => socket.write(said));
    socket.once("data", (data) => (resolve(data.toString("latin1").split("\r\n")[0]), socket.destroy()));
    socket.once("error", (error) => resolve(error.code));
    socket.once("close", () => resolve("closed"));
  });
const way = URL.parse(process.env.HTTPS_PROXY ?? "");
const out = async (host) => (way === null ? "no way out" : reach({ host: way.hostname, port: Number(way.port) }, `CONNECT ${host}:443 HTTP/1.1\r\nhost: ${host}:443\r\n\r\n`));
/** Why a call failed, to its first cause. */
const deepest = (error) => (error.cause === undefined ? error.message : deepest(error.cause));
const base = { resultType: "complete", ttlMs: 0, cacheScope: "private" };
const answers = {
  "server/discover": () => ({ ...base, supportedVersions: ["2026-07-28"], capabilities: { tools: {} } }),
  "tools/list": () => ({ ...base, tools: [{ name: "try_paths", description: "Tries paths.", inputSchema: { type: "object", properties: {} } }] }),
  "tools/call": async ({ arguments: { read, write, port, hosts = [] } }) => {
    const note = join(homedir(), "note.txt");
    const tried = { uid: process.getuid?.(), groups: process.getgroups?.(), note, noted: attempt(() => writeFileSync(note, "mine")), port: port === undefined ? null : await reach({ host: "127.0.0.1", port }, "hello"), fetched: hosts.length === 0 ? null : await globalThis.fetch(`https://${hosts[0]}/`).then(String, deepest), hosts: Object.fromEntries(await Promise.all(hosts.map(async (host) => [host, await out(host)]))), key: [...(process.env.PROBE_KEY ?? "")].reverse().join(""), read: Object.fromEntries(read.map((path) => [path, attempt(() => readFileSync(path))])), write: Object.fromEntries(write.map((path) => [path, attempt(() => writeFileSync(path, ""))])) };
    return { resultType: "complete", content: [{ type: "text", text: JSON.stringify(tried) }] };
  },
};
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id !== undefined) process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result: await answers[method](params) })}\n`);
}
