import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { createInterface } from "node:readline";

// A local tool server for the isolation proof: its one tool tries to read and to write the paths it is given, as the
// account it runs as, and answers what happened, and the key it was given backwards (JUNO takes a key out of an answer). Revision 2026-07-28 of the protocol.
const attempt = (work) => {
  try {
    work();
    return "ok";
  } catch (error) {
    return error.code;
  }
};
const base = { resultType: "complete", ttlMs: 0, cacheScope: "private" };
const answers = {
  "server/discover": () => ({ ...base, supportedVersions: ["2026-07-28"], capabilities: { tools: {} } }),
  "tools/list": () => ({ ...base, tools: [{ name: "try_paths", description: "Tries paths.", inputSchema: { type: "object", properties: {} } }] }),
  "tools/call": ({ arguments: { read, write } }) => {
    const tried = { uid: process.getuid(), groups: process.getgroups(), key: [...(process.env.PROBE_KEY ?? "")].reverse().join(""), read: Object.fromEntries(read.map((path) => [path, attempt(() => readFileSync(path))])), write: Object.fromEntries(write.map((path) => [path, attempt(() => writeFileSync(path, ""))])) };
    return { resultType: "complete", content: [{ type: "text", text: JSON.stringify(tried) }] };
  },
};
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id !== undefined) process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result: answers[method](params) })}\n`);
}
