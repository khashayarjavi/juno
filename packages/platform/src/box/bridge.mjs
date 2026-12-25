/**
 * JUNO's one address, carried over a confined program's own input and output, so the program needs no network at all
 * (spec/architecture.md §5.6; D-675). The same file serves both ends:
 *
 *   inside   `node bridge.mjs <port> <program> [words...]` starts the program, and listens on this machine's own address,
 *            at a free port when `port` is 0 (a confinement with a loopback of its own), else at that one alone.
 *            Each connection to it is carried out to JUNO. `JUNO_ADDRESS` in the words and in the environment becomes
 *            the address to use. It ends, and everything confined with it, when JUNO goes away.
 *            Where `JUNO_MEANT` names a list of places, it starts nothing unless each is the one JUNO meant (linux/box.ts).
 *            JUNO may also ask for a connection to a port a program inside listens on (`reach`): inside connects to it.
 *   outside  `outside(child, open)`: JUNO's end. The program's own input and output, and each connection carried to the
 *            one JUNO opens for it.
 *
 * It runs alone inside the confinement, so it imports nothing of JUNO's. A frame: 4 bytes of length, 1 of kind, 4 of
 * connection, then the bytes.
 */
import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { connect, createServer } from "node:net";
import { dirname } from "node:path";
import process from "node:process";
import { PassThrough, duplexPair } from "node:stream";

export const KIND = Object.freeze({ open: 1, data: 2, end: 3, output: 4, input: 5, inputEnd: 6, exit: 7, started: 8, swept: 9, reach: 10 });
/** This machine by either of its own addresses: a web server may listen on one of them alone. */
const OWN = [{ address: "127.0.0.1", family: 4 }, { address: "::1", family: 6 }];

/** A connection to `port` of the machine this runs on, as it sees itself. */
export function loopback(port) {
  return connect({ host: "localhost", port, autoSelectFamily: true, lookup: (_host, _options, answer) => answer(null, OWN) });
}

/** The connections JUNO asks for are numbered from here, the program's own from 1. */
const REACHED = 0x8000_0000;
const HEAD = 9;

/** The most bytes one frame from inside holds: the bridge passes on what it reads, 64 KiB at a time. More is no bridge's word. */
const FROM_INSIDE = 1_048_576;

/** Calls `take(kind, connection, bytes)` for each whole frame `stream` brings; `refuse` is told of one longer than `most`. */
export function frames(stream, take, most = Infinity, refuse = () => undefined) {
  let rest = Buffer.alloc(0);
  stream.on("data", (chunk) => {
    if (rest === null) return;
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    while (rest.length >= HEAD && rest.length >= HEAD + rest.readUInt32LE(0)) {
      const length = rest.readUInt32LE(0);
      if (length > most) break;
      take(rest[4], rest.readUInt32LE(5), rest.subarray(HEAD, HEAD + length));
      rest = rest.subarray(HEAD + length);
    }
    if (rest.length >= HEAD && rest.readUInt32LE(0) > most) {
      rest = null;
      refuse();
    }
  });
}

/** Writes frames to `stream`. */
export const sender = (stream) => (kind, connection = 0, bytes = Buffer.alloc(0)) => {
  const head = Buffer.alloc(HEAD);
  head.writeUInt32LE(bytes.length, 0);
  head[4] = kind;
  head.writeUInt32LE(connection, 5);
  if (!stream.destroyed) stream.write(Buffer.concat([head, bytes]));
};

function carry(sockets, send, id, socket) {
  sockets.set(id, socket);
  socket.on("data", (bytes) => send(KIND.data, id, bytes));
  socket.on("error", () => undefined);
  socket.on("close", () => sockets.delete(id) && send(KIND.end, id));
}
function carried(sockets, kind, id, bytes) {
  if (kind === KIND.data) sockets.get(id)?.write(bytes);
  if (kind === KIND.end) sockets.get(id)?.end();
}

/** `open()` gives the connection to JUNO that one of the program's is carried to, or null: the program has none, and is told it ended. */
export function outside(child, open) {
  const sockets = new Map();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  child.stdin.on("error", () => undefined);
  const send = sender(child.stdin);
  stdin.on("data", (bytes) => send(KIND.input, 0, bytes));
  stdin.on("end", () => send(KIND.inputEnd));
  let code = null;
  let swept = false;
  let reached = REACHED;
  let over = false;
  /** A connection to `port` inside, where a program of the box listens. */
  const reach = (port) => {
    const [juno, box] = duplexPair();
    // The box ended: there is nothing to reach.
    if (over) return juno.destroy(new Error("the confined program has ended")), juno;
    const id = reached++;
    const bytes = Buffer.alloc(2);
    bytes.writeUInt16LE(port, 0);
    carry(sockets, send, id, box);
    // As a socket does: it closes once the other side has said its last.
    box.on("end", () => box.end());
    // Neither side hears of the other's destruction by itself, and a box that is gone says no last word.
    juno.on("close", () => box.destroy());
    box.on("close", () => juno.destroy());
    send(KIND.reach, id, bytes);
    return juno;
  };
  let begun = () => undefined;
  const started = new Promise((resolve) => (begun = resolve));
  frames(child.stdout, (kind, id, bytes) => {
    if (kind === KIND.open) {
      const socket = open();
      if (socket === null) send(KIND.end, id);
      else carry(sockets, send, id, socket);
    }
    else if (kind === KIND.output) stdout.write(bytes);
    else if (kind === KIND.started) begun();
    else if (kind === KIND.swept) swept = true;
    else if (kind === KIND.exit && bytes.length === 4) code = bytes.readInt32LE(0);
    else carried(sockets, kind, id, bytes);
  }, FROM_INSIDE, () => child.stdin.destroy());
  child.once("close", () => {
    over = true;
    stdout.end();
    for (const socket of sockets.values()) socket.destroy();
  });
  return { stdin, stdout, started, reach, code: () => code, swept: () => swept };
}

/** Does `work` on a folder that is the held program's own, and which it may have spoiled: nothing depends on it. */
function tried(work) {
  try {
    work();
  } catch {
    // The program that spoiled it goes without.
  }
}

/** Makes a folder, in the place of what an earlier program of the box put there instead. */
function ownedFolder(folder) {
  if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() === false) unlinkSync(folder);
  mkdirSync(folder, { recursive: true });
}

/** Whether each place of the box that JUNO names in the file `list` is the one it meant; no list, nothing to look at. */
function asMeant(list) {
  if (list === undefined) return true;
  return Object.entries(JSON.parse(readFileSync(list, "utf8"))).every(([path, identity]) => {
    const { dev, ino } = lstatSync(path);
    return `${String(dev)}:${String(ino)}` === identity;
  });
}

function inside(port, words) {
  if (!asMeant(process.env.JUNO_MEANT)) {
    process.stderr.write("the project was changed while its sandbox was made; nothing was started\n");
    process.exitCode = 1;
    return;
  }
  delete process.env.JUNO_MEANT;
  // Windows points a program it holds at folders for its own files that nobody made (D-744). Windows PowerShell would then
  // write its own into the project. They are made here, the first place that knows them, and taken away here once the
  // program ended: JUNO itself is held by nothing, and a link could lead it elsewhere. TEMP is JUNO's.
  const { JUNO_TEMP, TEMP } = process.env;
  const named = JUNO_TEMP === undefined ? undefined : /^.*[\\/]Packages[\\/](?:sandbox|juno)\.[^\\/]+(?=[\\/])/iu.exec(TEMP)?.[0];
  if (JUNO_TEMP !== undefined) {
    for (const folder of [process.env.APPDATA, ...(named === undefined ? [] : [dirname(dirname(named)), dirname(named)]), TEMP]) tried(() => ownedFolder(folder));
    Object.assign(process.env, { TEMP: JUNO_TEMP, TMP: JUNO_TEMP });
  }
  delete process.env.JUNO_TEMP;
  // Node.js opens itself to a debugger on this signal unless a program takes it.
  if (process.platform === "darwin") process.on("SIGUSR1", () => undefined);
  const sockets = new Map();
  const send = sender(process.stdout);
  let connections = 0;
  let leaving = false;
  const leave = (code) => {
    if (leaving) return;
    leaving = true;
    // Ended by the last write and never by closing: whoever started this one shares the output, and has a word left to say.
    process.stdout.write("", () => process.exit(code));
  };
  const take = (socket) => {
    connections += 1;
    send(KIND.open, connections);
    carry(sockets, send, connections, socket);
  };
  const server = createServer(take);
  // The loopback is shared with every program of this machine: the port is this program's in both its forms, or it ends.
  if (port !== 0) {
    createServer(take).listen({ port, host: "::1", ipv6Only: true }).on("error", (error) => {
      // A machine without the second form has nobody else there either.
      if (!["EAFNOSUPPORT", "EADDRNOTAVAIL"].includes(error.code)) throw error;
    });
  }
  server.listen(port, "127.0.0.1", () => {
    const address = `http://127.0.0.1:${String(server.address().port)}`;
    const place = (text) => text.replaceAll("JUNO_ADDRESS", address);
    const env = Object.fromEntries(Object.entries(process.env).map(([name, value]) => [name, place(value ?? "")]));
    const child = execFile(words[0], words.slice(1).map(place), { env, encoding: "buffer", maxBuffer: Infinity });
    child.on("spawn", () => send(KIND.started));
    child.stdin.on("error", () => undefined);
    child.stdout.on("data", (bytes) => send(KIND.output, 0, bytes));
    child.stderr.pipe(process.stderr);
    child.on("error", (error) => process.stderr.write(`${error.message}\n`));
    child.on("close", (code) => {
      const said = Buffer.alloc(4);
      said.writeInt32LE(code ?? 1);
      send(KIND.exit, 0, said);
      if (named !== undefined) tried(() => rmSync(named, { recursive: true, force: true }));
      leave(code ?? 1);
    });
    frames(process.stdin, (kind, id, bytes) => {
      if (kind === KIND.input) child.stdin.write(bytes);
      else if (kind === KIND.inputEnd) child.stdin.end();
      else if (kind === KIND.reach && bytes.length === 2) carry(sockets, send, id, loopback(bytes.readUInt16LE(0)));
      else carried(sockets, kind, id, bytes);
    });
    // JUNO is gone: nothing it started goes on.
    process.stdin.on("end", () => leave(1));
  });
}

if (process.argv[2] !== undefined && process.argv[1]?.endsWith("bridge.mjs") === true) inside(Number(process.argv[2]), process.argv.slice(3));
