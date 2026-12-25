import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runMachineProgram } from "../../mediated/src/index.js";
import * as systems from "../../platform/src/index.js";
import { own, setupScript, wholeSh } from "../../../tools/setup-script.mjs";
import * as downloads from "../src/own-download.js";

// D-755 (the director's part A of 2026-12-25): the real JUNO Setup of this system fetches a small stand-in for JUNO from a
// server on this machine that drops, stalls without closing, is not there for a while, or stands behind a proxy. The
// stand-in is a Node.js that says it was started.

const windows = process.platform === "win32";
const { target } = systems.platform().setup;
const HERE = windows ? "juno-setup.cmd" : "juno-setup.sh";
/** Quicker than a person's, so that the test waits seconds and not minutes. */
const taken = { ...own(downloads, systems), STALL: 2, PAUSE: 1, TRIES: 4 };

let made: string;
let archive: string;
let body: Buffer;
let targets: Record<string, { file: string; sha256: string }>;
let dir: string;
let home: string;
let ranges: (string | undefined)[];
let answers: ((request: IncomingMessage, response: ServerResponse) => void)[];
let server: ReturnType<typeof createServer>;
let from: string;

const start = (request: IncomingMessage): number => Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? "")?.[1] ?? 0);
function head(request: IncomingMessage, response: ServerResponse): Buffer {
  const at = start(request);
  response.writeHead(at > 0 ? 206 : 200, { "content-length": body.length - at, ...(at > 0 ? { "content-range": `bytes ${String(at)}-${String(body.length - 1)}/${String(body.length)}` } : {}) });
  return body.subarray(at);
}
const whole = (request: IncomingMessage, response: ServerResponse): void => void response.end(head(request, response));
const drops = (request: IncomingMessage, response: ServerResponse): void => void response.write(head(request, response).subarray(0, 100_000), () => response.destroy());
const stalls = (request: IncomingMessage, response: ServerResponse): void => void response.write(head(request, response).subarray(0, 100_000));

const values = (address = from) => ({ from: address, size: 1, room: 1, targets, taken });
const juno = (): string => (windows ? join(home, "JUNO") : process.platform === "darwin" ? join(home, "Library", "JUNO") : join(home, ".local", "share", "juno"));

/** Runs `script` as a person does; what it says. */
function setup(script: string, more: Record<string, string> = {}): Promise<{ code: number; said: string }> {
  const env = { ...systems.platform().processes.bareEnvironment(), PATH: process.env["PATH"] ?? "", ...(windows ? { PROCESSOR_ARCHITECTURE: process.arch === "x64" ? "AMD64" : "ARM64" } : {}), JUNO_SETUP_ONLY: "1", HOME: home, LOCALAPPDATA: home, NO_PROXY: "", ...more };
  const argv = windows ? [join(process.env["SystemRoot"] ?? "", "System32", "cmd.exe"), "/d", "/c", script] : ["/bin/sh", script];
  return new Promise((resolve) => {
    const child = execFile(argv[0] ?? "", argv.slice(1), { env, cwd: dir }, (error, stdout, stderr) => resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, said: `${stdout}${stderr}` }));
    child.stdin?.end();
  });
}
/** Setup as it is published for `address`. */
function published(address?: string): string {
  const path = join(dir, HERE);
  writeFileSync(path, setupScript(HERE, values(address)), { mode: 0o755 });
  return path;
}

beforeAll(async () => {
  made = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-setup-made-")));
  const [node, app] = [join(made, "node"), join(made, "app", "dist", "runner", "src")];
  for (const folder of [node, app]) mkdirSync(folder, { recursive: true });
  // Windows starts only a real program under this name.
  if (windows) copyFileSync(process.execPath, join(node, "node.exe"));
  else writeFileSync(join(node, "node"), '#!/bin/sh\necho "JUNO was started: $2"\n', { mode: 0o755 });
  writeFileSync(join(app, "juno.js"), "console.log(`JUNO was started: ${process.argv[2]}`);\n");
  writeFileSync(join(made, "app", "filling"), randomBytes(400_000));
  archive = join(made, "juno.tar.gz");
  const tar = windows ? join(process.env["SystemRoot"] ?? "", "System32", "tar.exe") : "tar";
  const packed = await runMachineProgram(tar, ["-czf", archive, "-C", made, "node", "app"]);
  if (packed.code !== 0) throw new Error(packed.stderr);
  body = readFileSync(archive);
  targets = { [target]: { file: "juno-here.tar.gz", sha256: createHash("sha256").update(body).digest("hex") } };
}, 120_000);
afterAll(() => rmSync(made, { recursive: true, force: true }));

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-setup-of-")));
  home = join(dir, "home");
  mkdirSync(home);
  [ranges, answers] = [[], [whole]];
  server = createServer((request, response) => {
    ranges.push(request.headers.range);
    (answers.length > 1 ? answers.shift() : answers[0])?.(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  from = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

// The waits are Setup's own: a stall of 2 s, pauses of 1 and 2 s, and Windows' programs, which take 1 s each to start on
// the slowest machine: under 20 s in all. The guard is six times that (D-471).
describe("D-755: JUNO Setup on a bad network", { timeout: 120_000 }, () => {
  it("goes on from where a connection dropped or stalled, says how far it is, and sets JUNO up", async () => {
    answers = [drops, stalls, whole];
    const { code, said } = await setup(published());
    expect([code, said.includes("JUNO was started: setup")], said).toEqual([0, true]);
    expect(ranges, said).toEqual([undefined, "bytes=100000-", "bytes=200000-"]);
    expect(said.match(/The connection broke with 0 MB of 1 MB here\. JUNO Setup goes on from there in \d s/g)).toHaveLength(2);
    expect(existsSync(join(juno(), "next.fetching"))).toBe(false);
  });

  it("keeps what has come when the network stays away, and goes on from there when it is opened again", async () => {
    answers = [drops, (_request, response) => void response.destroy()];
    const first = await setup(published());
    expect([first.code, /has come and is kept[^]*goes on from there/.test(first.said)], first.said).toEqual([1, true]);
    expect(readdirSync(join(juno(), "next.fetching"))).toEqual(["juno-here.tar.gz.part"]);
    [ranges, answers] = [[], [whole]];
    const again = await setup(published());
    expect([again.code, ranges], again.said).toEqual([0, ["bytes=100000-"]]);
  });

  it("begins anew where the way there knows no going on, however often it breaks", async () => {
    // Such a proxy or server sends the whole again, whatever it is asked for.
    const anew = (response: ServerResponse): ServerResponse => response.writeHead(200, { "content-length": body.length });
    const breaks = (bytes: number) => (_request: IncomingMessage, response: ServerResponse): void => void anew(response).write(body.subarray(0, bytes), () => response.destroy());
    const all = (_request: IncomingMessage, response: ServerResponse): void => void anew(response).end(body);
    answers = [breaks(100_000), all, breaks(150_000), all, all];
    const { code, said } = await setup(published());
    expect([code, said.includes("is not the JUNO this Setup was made for")], said).toEqual([0, false]);
  });

  it("begins anew once when what came is spoiled, uses nothing that is not JUNO, and stops where there is nothing", async () => {
    const right = body;
    body = Buffer.concat([randomBytes(1_000), right.subarray(1_000)]);
    try {
      const { code, said } = await setup(published());
      expect([code, ranges.length, said.includes("is not the JUNO this Setup was made for"), said.includes("JUNO was started")], said).toEqual([1, 2, true, false]);
      expect(existsSync(juno()), "nothing is left").toBe(false);
    } finally {
      body = right;
    }
    [ranges, answers] = [[], [(_request, response) => void response.writeHead(404).end()]];
    const { code, said } = await setup(published());
    expect([code, ranges.length, said.includes("the server answered 404")], said).toEqual([1, 1, true]);
  });

  it("goes through a proxy, which alone knows the address", async () => {
    const { code, said } = await setup(published("http://juno.invalid"), { http_proxy: from, HTTPS_PROXY: from });
    expect([code, ranges.length], said).toEqual([0, 1]);
  });

  // proves D-755: the whole JUNO in one file sets itself up with no network at all, and one that did not come whole says so
  it("sets the whole JUNO up from one file, asking no network", async () => {
    const [script, beside] = [join(dir, HERE), join(dir, "juno-here.tar.gz")];
    if (windows) {
      published("http://juno.invalid");
      writeFileSync(beside, body);
    } else {
      const text = wholeSh(values("http://juno.invalid"), archive);
      // macOS' tail takes a number that begins with a zero for an octal one.
      expect(text.toString("latin1")).toMatch(/tail -c \+[1-9]\d* +"\$0"/);
      writeFileSync(script, text);
    }
    const { code, said } = await setup(script);
    expect([code, said.includes("JUNO was started: setup"), said.includes("Fetching")], said).toEqual([0, true, false]);
    writeFileSync(windows ? beside : script, readFileSync(windows ? beside : script).subarray(0, -1_000));
    const cut = await setup(script);
    expect([cut.code, /did not come whole/.test(cut.said)], cut.said).toEqual([1, true]);
  });

  it("says so when it is not the one for this computer", async () => {
    targets = Object.fromEntries(Object.entries(targets).map(([, each]) => ["other-x64", each]));
    try {
      const { code, said } = await setup(published());
      expect([code, said.includes("is not the one for this")], said).toEqual([1, true]);
    } finally {
      targets = Object.fromEntries(Object.entries(targets).map(([, each]) => [target, each]));
    }
  });
});
