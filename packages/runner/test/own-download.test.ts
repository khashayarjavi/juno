import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMachineProgram } from "../../mediated/src/index.js";
import { DRIVERS, platform } from "../../platform/src/index.js";
import { type Net, type Patience, type Wanted, ToldToEnd, alone, download, fetchingEnded, systemNet, systemProxy } from "../src/own-download.js";

// D-755 (the director's part A of 2026-12-25): JUNO's downloads on a bad network, over real connections to a server on
// this machine that is slow, drops, stalls without closing, or is not found for a while; and through a proxy. The pauses
// are written down, not waited for.

const FILE = randomBytes(300_000);
const patience: Patience = { stallMs: 200, longestPauseMs: 60_000, tries: 4 };

let dir: string;
let said: string[];
let pauses: number[];
let asked: { url: string; range: string | undefined }[];
/** How the server answers each request in turn; the last one goes on. */
let answers: ((request: IncomingMessage, response: ServerResponse) => void)[];
let server: ReturnType<typeof createServer>;
let at: string;

const from = (request: IncomingMessage): number => Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? "")?.[1] ?? 0);
function head(request: IncomingMessage, response: ServerResponse): number {
  const start = from(request);
  response.writeHead(start > 0 ? 206 : 200, { "content-length": FILE.length - start, ...(start > 0 ? { "content-range": `bytes ${String(start)}-${String(FILE.length - 1)}/${String(FILE.length)}` } : {}) });
  return start;
}
const whole = (request: IncomingMessage, response: ServerResponse): void => void response.end(FILE.subarray(head(request, response)));
/** Sends `bytes` more, then cuts the connection. */
const drops = (bytes: number) => (request: IncomingMessage, response: ServerResponse): void => {
  const start = head(request, response);
  response.write(FILE.subarray(start, start + bytes), () => response.destroy());
};
/** Sends `bytes` more, and then nothing, with the connection open. */
const stalls = (bytes: number) => (request: IncomingMessage, response: ServerResponse): void => {
  const start = head(request, response);
  response.write(FILE.subarray(start, start + bytes));
};

const wanted = (more: Partial<Wanted> = {}): Wanted => ({ what: "The file", url: `${at}/file`, to: join(dir, "file"), sum: { algorithm: "sha512", base64: createHash("sha512").update(FILE).digest("base64") }, ...more });
const counted = (net: Net): Net => ({ open: net.open.bind(net), pause: (milliseconds) => Promise.resolve(void pauses.push(milliseconds)) });
const get = (more: Partial<Wanted> = {}, net = systemNet(null, 2_000)): Promise<void> => download(wanted(more), { net: counted(net), say: (line) => void said.push(line), patience });

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-download-")));
  [said, pauses, asked, answers] = [[], [], [], [whole]];
  server = createServer((request, response) => {
    asked.push({ url: request.url ?? "", range: request.headers.range });
    (answers.length > 1 ? answers.shift() : answers[0])?.(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  at = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

describe("D-755: a download on a bad network", () => {
  // proves D-755: a connection that drops, or stalls without closing, costs nothing that has come; and he is told how far it is
  it("goes on from where it stopped, however the connection broke", async () => {
    answers = [drops(100_000), stalls(100_000), whole];
    await get();
    expect(readFileSync(join(dir, "file")).equals(FILE)).toBe(true);
    expect(asked.map(({ range }) => range)).toEqual([undefined, "bytes=100000-", "bytes=200000-"]);
    // Each brought something, so the pause does not grow.
    expect(pauses).toEqual([2_000, 2_000]);
    expect(said[0]).toContain("The file: the connection broke at 1 MB of 1 MB");
    expect(said[1]).toMatch(/nothing came for 0\.2 s\)\. JUNO goes on from there in 2 s/);
  });

  // proves D-755: what an earlier run left is kept, and Setup run again goes on from it; whole, the network is not asked at all
  it("goes on from what an earlier run left, never from zero", async () => {
    answers = [drops(120_000), (_request, response) => void response.destroy()];
    await expect(get()).rejects.toThrow(/has come and is kept/);
    expect(statSync(join(dir, "file.part")).size).toBe(120_000);
    [asked, answers] = [[], [whole]];
    await get();
    expect(asked.map(({ range }) => range)).toEqual(["bytes=120000-"]);
    asked = [];
    await get();
    expect(asked).toEqual([]);
  });

  // proves D-755: with nothing coming the pauses grow to their longest, and it ends for now after download.tries
  it("tries again with growing pauses while there is no network, and comes through when there is", async () => {
    let offline = 3;
    const lookup = (_host: string, options: { all?: boolean }, done: (...all: unknown[]) => void): void => {
      if ((offline -= 1) >= 0) done(Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }));
      else if (options.all === true) done(null, [{ address: "127.0.0.1", family: 4 }]);
      else done(null, "127.0.0.1", 4);
    };
    const net = (): Net => systemNet(null, 2_000, lookup as never);
    const url = `http://juno.example:${String((server.address() as AddressInfo).port)}/file`;
    await get({ url }, net());
    expect(pauses).toEqual([2_000, 4_000, 8_000]);
    expect(said[0]).toContain("is this computer online?");
    [offline, pauses] = [100, []];
    await expect(get({ url, to: join(dir, "other") }, net())).rejects.toThrow(/The file: the address was not found/);
    expect(pauses).toHaveLength(patience.tries - 1);
  });

  // proves D-755: only what JUNO's list names is ever used; spoiled bytes begin anew once, and then it says so
  it("uses nothing but what its list names", async () => {
    writeFileSync(join(dir, "file.part"), randomBytes(1_000));
    await get();
    expect(asked.map(({ range }) => range)).toEqual(["bytes=1000-", undefined]);
    await expect(get({ to: join(dir, "other"), sum: { algorithm: "sha512", base64: "AAAA" } })).rejects.toThrow(/is not what JUNO's list names, twice/);
    expect([existsSync(join(dir, "other")), existsSync(join(dir, "other.part"))]).toEqual([false, false]);
  });

  it("follows a server that sends it elsewhere, one that knows no resuming, and stops where there is nothing", async () => {
    writeFileSync(join(dir, "file.part"), FILE.subarray(0, 5_000));
    answers = [(_request, response) => void response.writeHead(302, { location: "/elsewhere" }).end(), (_request, response) => void response.writeHead(200, { "content-length": FILE.length }).end(FILE)];
    await get();
    expect(asked.map(({ url, range }) => [url, range])).toEqual([["/file", "bytes=5000-"], ["/elsewhere", "bytes=5000-"]]);
    answers = [(_request, response) => void response.writeHead(404).end()];
    await expect(get({ to: join(dir, "none") })).rejects.toThrow(/answered 404/);
    expect(pauses).toEqual([]);
  });

  // proves D-755: a slow connection that keeps bringing something is never taken for a dead one
  it("waits for a slow connection as long as something comes", async () => {
    const small = FILE.subarray(0, 6);
    answers = [(_request, response) => {
      response.writeHead(200, { "content-length": small.length });
      let sent = 0;
      const next = (): void => void (sent < small.length ? (response.write(small.subarray(sent, (sent += 1))), setTimeout(next, 80)) : response.end());
      next();
    }];
    await get({ sum: { algorithm: "sha256", base64: createHash("sha256").update(small).digest("base64") } });
    expect(pauses).toEqual([]);
  });

  // proves D-755: only one program of JUNO's fetches; one that ended without a word, or shows no sign of life, holds nothing up
  it("is fetched by one program at a time", async () => {
    const lock = join(dir, "fetching.lock");
    expect(await alone(dir, () => alone(dir, () => Promise.resolve("second")))).toBeNull();
    writeFileSync(lock, String(process.ppid));
    expect(await alone(dir, () => Promise.resolve("done"))).toBeNull();
    const long = new Date(Date.now() - 3_600_000);
    utimesSync(lock, long, long);
    expect(await alone(dir, () => Promise.resolve("done"))).toBe("done");
    const gone = await runMachineProgram(process.execPath, ["-p", "process.pid"]);
    writeFileSync(lock, gone.stdout.trim());
    expect(await alone(dir, () => Promise.resolve("done"))).toBe("done");
    expect(existsSync(lock)).toBe(false);
  });

  // proves D-755: before JUNO replaces its own files, what fetches in the background ends, wherever it is, and keeps what came
  it("ends when another part of JUNO needs it to, and keeps what has come", async () => {
    answers = [stalls(100_000)];
    const slow: Patience = { ...patience, stallMs: 600_000 };
    for (const net of [systemNet(null, 600_000), { ...systemNet(null, 600_000), open: () => Promise.reject(new Error("no network")) }]) {
      const fetching = alone(dir, (told) => {
        rmSync(join(dir, "fetching.lock"));
        return download(wanted(), { net, say: () => undefined, patience: { ...slow, longestPauseMs: 600_000 }, told });
      });
      await expect(fetching).rejects.toThrow(ToldToEnd);
    }
    expect(statSync(join(dir, "file.part")).size).toBe(100_000);
  });
  it("is waited for until it has ended", async () => {
    const lock = join(dir, "fetching.lock");
    const holds = `const fs = require("node:fs"); fs.writeFileSync(${JSON.stringify(lock)}, String(process.pid)); console.log("holds"); setInterval(() => fs.existsSync(${JSON.stringify(lock)}) || process.exit(), 20);`;
    const child = execFile(process.execPath, ["-e", holds]);
    await new Promise((resolve) => child.stdout?.once("data", resolve));
    expect(await fetchingEnded(dir)).toBe(true);
    expect(platform().processes.isRunning(child.pid ?? 0)).toBe(false);
    expect(await fetchingEnded(dir)).toBe(true);
  });
});

describe("D-755: the system's own proxy", () => {
  it("goes through the proxy it is given, for a tunnel and for a plain request", async () => {
    const through: string[] = [];
    const proxy = createServer((request, response) => {
      through.push(request.url ?? "");
      whole(request, response);
    });
    proxy.on("connect", (request: IncomingMessage, socket: Socket) => {
      through.push(`tunnel ${request.url ?? ""}`);
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    try {
      const address = `http://127.0.0.1:${String((proxy.address() as AddressInfo).port)}`;
      const net = systemNet(await systemProxy("https://registry.npmjs.org/", () => Promise.reject(new Error("asked")), { https_proxy: address }), 2_000);
      await get({ url: "http://juno.example/file" }, net);
      expect(readFileSync(join(dir, "file")).equals(FILE)).toBe(true);
      await expect(get({ url: "https://juno.example/file", to: join(dir, "other") }, net)).rejects.toThrow();
      expect(new Set(through)).toEqual(new Set(["http://juno.example/file", "tunnel juno.example:443"]));
      expect(asked).toEqual([]);
    } finally {
      proxy.closeAllConnections();
      proxy.close();
    }
  });

  // proves D-755: a proxy that takes the connection and never says a word is a connection that brings nothing
  it("does not wait for a proxy that says nothing", async () => {
    const silent = createServer().on("connect", () => undefined);
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    try {
      const net = systemNet({ HTTPS_PROXY: `http://127.0.0.1:${String((silent.address() as AddressInfo).port)}` }, 200);
      await expect(get({ url: "https://juno.example/file" }, net)).rejects.toThrow(/did not answer for 0\.2 s/);
      expect(pauses).toHaveLength(patience.tries - 1);
    } finally {
      silent.closeAllConnections();
      silent.close();
    }
  });

  // proves D-755: the real program of this system answers, and its words are read; each system's way is tried on its own
  it("asks this system which proxy it is set to", async () => {
    expect(await systemProxy("https://registry.npmjs.org/", runMachineProgram, {})).toBeNull();
    const read = (system: "darwin" | "linux" | "win32", words: string): string | null | undefined => DRIVERS[system]?.setup.proxy("").read(words);
    expect(read("darwin", "<dictionary> {\n  HTTPSEnable : 1\n  HTTPSPort : 3128\n  HTTPSProxy : proxy.example\n}\n")).toBe("http://proxy.example:3128");
    expect(read("darwin", "<dictionary> {\n  HTTPSEnable : 0\n  HTTPSProxy : proxy.example\n}\n")).toBeNull();
    expect(read("win32", "http://proxy.example:8080/\r\n")).toBe("http://proxy.example:8080/");
    expect(read("win32", "\r\n")).toBeNull();
    const desktop = (mode: string): string => `org.gnome.system.proxy mode '${mode}'\norg.gnome.system.proxy.http host 'other.example'\norg.gnome.system.proxy.https host 'proxy.example'\norg.gnome.system.proxy.https port 8080\n`;
    expect(read("linux", desktop("manual"))).toBe("http://proxy.example:8080");
    expect(read("linux", desktop("none"))).toBeNull();
  });
});
