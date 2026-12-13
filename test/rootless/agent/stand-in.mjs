#!/usr/bin/env node
// A stand-in engine process (DECISIONS.md D-511), started by the agent account's launcher in the tests. Plain
// JavaScript so a root-owned copy runs as the agent account. Every program it starts is started with execFile and an
// argument array; there is no shell.
//
//   stand-in.mjs probe <json>   runs the agent's commands the json names ({ "read": [paths], "write": [paths] }) with
//                               /bin/cat and /usr/bin/touch, prints one JSON line of what each did, and exits;
//   stand-in.mjs record <file>  appends its standard input to <file> until it ends;
//   stand-in.mjs post <socket> <path> [token]
//                               POSTs `{}` to <path> on the HTTP server at Unix socket <socket> (with the bearer token
//                               when given), prints one JSON line with the answer's status, and exits;
//   stand-in.mjs (anything else) prints one JSON line (its uid and home), echoes its standard input, and exits 0 when
//                               the input ends (as an idle Claude Code or OpenCode would).
import { execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import { request } from "node:http";
import process from "node:process";

const [mode, argument] = process.argv.slice(2);

function attempt(program, args) {
  return new Promise((resolve) => {
    execFile(program, args, { encoding: "utf8" }, (error, stdout, stderr) => {
      if (error === null) resolve({ ok: true, stdout });
      else resolve({ ok: false, code: typeof error.code === "number" ? error.code : String(error.code), stderr: stderr.trim().slice(0, 300) });
    });
  });
}

if (mode === "probe") {
  const asked = JSON.parse(argument ?? "{}");
  const reads = {};
  const writes = {};
  for (const path of asked.read ?? []) reads[path] = await attempt("/bin/cat", [path]);
  for (const path of asked.write ?? []) writes[path] = await attempt("/usr/bin/touch", [path]);
  const id = await attempt("/usr/bin/id", ["-u"]);
  process.stdout.write(`${JSON.stringify({ uid: process.getuid(), commandUid: id.ok ? Number(id.stdout.trim()) : null, reads, writes })}\n`);
} else if (mode === "post") {
  const [socketPath, path, token] = process.argv.slice(3);
  const status = await new Promise((resolve) => {
    const call = request({ socketPath, path, method: "POST", headers: token === undefined ? {} : { authorization: `Bearer ${token}` } }, (answer) => {
      answer.resume();
      resolve(answer.statusCode ?? null);
    });
    call.on("error", (error) => resolve(error.code ?? String(error)));
    call.end("{}");
  });
  process.stdout.write(`${JSON.stringify({ uid: process.getuid(), status })}\n`);
} else if (mode === "record") {
  process.stdin.on("data", (chunk) => appendFileSync(argument, chunk));
} else {
  process.stdout.write(`${JSON.stringify({ uid: process.getuid(), home: process.env.HOME ?? null, user: process.env.USER ?? null, xdg: process.env.XDG_CONFIG_HOME ?? null, path: process.env.PATH ?? null, extra: process.env.JUNO_STAND_IN ?? null, key: process.env.ANTHROPIC_API_KEY ?? null })}\n`);
  process.stdin.pipe(process.stdout);
}
