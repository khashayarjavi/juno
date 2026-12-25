// Runs a command beside a real small open model on this machine (Phase 3A Increment 3A.9; D-757): a test tool only. What
// it fetches is named, with its licence and its sum, in small-model.json, and is refused with any other sum.
//
//   node scripts/native/small-model.mjs <folder to keep it in> <program> [its words...]
//
// The program finds the model's address in JUNO_REAL_SMALL_MODEL, and ends the model when it ends.
import { execFile } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout } from "node:timers/promises";
import { URL } from "node:url";
import { promisify } from "node:util";

const [folder = "", program = "", ...words] = process.argv.slice(2);
if (program === "") throw new Error("usage: small-model.mjs <folder> <program> [word...]");
const pins = JSON.parse(readFileSync(new URL("small-model.json", import.meta.url), "utf8"));
const system = `${process.platform}-${process.arch}`;
const part = pins.server.files[system];
if (part === undefined) throw new Error(`no server of the model is named for ${system}`);
const kept = resolve(folder);
mkdirSync(kept, { recursive: true });

async function sumOf(path) {
  const sum = createHash("sha256");
  await pipeline(createReadStream(path), sum);
  return sum.digest("hex");
}

async function fetched(url, name, sha256) {
  const path = join(kept, name);
  if (existsSync(path) && (await sumOf(path)) === sha256) return path;
  for (let tried = 1; ; tried += 1) {
    try {
      const answer = await globalThis.fetch(url);
      if (!answer.ok || answer.body === null) throw new Error(`${url} answered ${answer.status}`);
      await pipeline(Readable.fromWeb(answer.body), createWriteStream(`${path}.part`));
      break;
    } catch (error) {
      if (tried === 5) throw error;
      console.log(`small-model: ${name}: ${error instanceof Error ? error.message : String(error)}; again`);
    }
  }
  const got = await sumOf(`${path}.part`);
  if (got !== sha256) throw new Error(`${name} has the sum ${got}, not ${sha256}`);
  renameSync(`${path}.part`, path);
  return path;
}

const model = await fetched(pins.model.from, "model.gguf", pins.model.sha256);
const packed = await fetched(`${pins.server.from}/${pins.server.version}/${part.file}`, part.file, part.sha256);
const unpacked = join(kept, "server");
mkdirSync(unpacked, { recursive: true });
// Windows' own tar opens a zip; Git's, which a shell there may find first, does not.
await promisify(execFile)(process.platform === "win32" ? `${process.env["SystemRoot"]}\\System32\\tar.exe` : "tar", ["-xf", packed, "-C", unpacked]);
const wanted = process.platform === "win32" ? "llama-server.exe" : "llama-server";
const found = readdirSync(unpacked, { recursive: true }).map(String).find((name) => name.endsWith(wanted));
if (found === undefined) throw new Error(`${part.file} holds no ${wanted}`);

const PORT = 4890;
const log = join(kept, "server.log");
// One conversation at a time, the model's thinking left out: what is tested is the harness, on slow processors.
const server = execFile(join(unpacked, found), ["--model", model, "--host", "127.0.0.1", "--port", String(PORT), "--ctx-size", "32768", "--parallel", "1", "--jinja", "--temp", "0.2", "--seed", "7", "--chat-template-kwargs", '{"enable_thinking":false}'], { maxBuffer: Infinity });
const said = createWriteStream(log);
server.stdout.pipe(said, { end: false });
server.stderr.pipe(said, { end: false });
let ended = null;
server.on("exit", (code) => (ended = `the model's server ended with ${String(code)}`));
server.on("error", (error) => (ended = error.message));
while (!(await globalThis.fetch(`http://127.0.0.1:${PORT}/health`).then(({ ok }) => ok, () => false))) {
  if (ended !== null) throw new Error(`${ended}:\n${readFileSync(log, "utf8").slice(-4000)}`);
  await setTimeout(500);
}
console.log(`small-model: ${pins.model.name} is ready`);
const running = execFile(program, words, { env: { ...process.env, JUNO_REAL_SMALL_MODEL: `http://127.0.0.1:${PORT}` }, maxBuffer: Infinity }, (error) => {
  process.exitCode = error === null ? 0 : 1;
  server.kill();
  said.end();
});
running.stdout.pipe(process.stdout);
running.stderr.pipe(process.stderr);
