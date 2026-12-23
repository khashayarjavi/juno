/**
 * JUNO's one address, carried over a confined program's own input and output, so the program needs no network at all
 * (spec/architecture.md §5.6; D-675). The same file serves both ends:
 *
 *   inside   `node bridge.mjs <port> <ends> <program> [words...]` starts the program, and listens on this machine's own address,
 *            at a free port when `port` is 0 (a confinement with a loopback of its own), else at that one alone.
 *            Each connection to it is carried out to JUNO. `JUNO_ADDRESS` in the words and in the environment becomes
 *            the address to use. It ends, and everything confined with it, when JUNO goes away.
 *   outside  `outside(child, open)`: JUNO's end. The program's own input and output, and each connection carried to the
 *            one JUNO opens for it.
 *
 * It runs alone inside the confinement, so it imports nothing of JUNO's. A frame: 4 bytes of length, 1 of kind, 4 of
 * connection, then the bytes.
 */
import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { createServer } from "node:net";
import process from "node:process";
import { setTimeout } from "node:timers";
import { PassThrough } from "node:stream";

export const KIND = Object.freeze({ open: 1, data: 2, end: 3, output: 4, input: 5, inputEnd: 6, exit: 7, started: 8, swept: 9 });
const HEAD = 9;

/** Calls `take(kind, connection, bytes)` for each whole frame `stream` brings. */
export function frames(stream, take) {
  let rest = Buffer.alloc(0);
  stream.on("data", (chunk) => {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    while (rest.length >= HEAD && rest.length >= HEAD + rest.readUInt32LE(0)) {
      const length = rest.readUInt32LE(0);
      take(rest[4], rest.readUInt32LE(5), rest.subarray(HEAD, HEAD + length));
      rest = rest.subarray(HEAD + length);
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

/** `open()` gives the connection to JUNO that one of the program's is carried to. */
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
  let begun = () => undefined;
  const started = new Promise((resolve) => (begun = resolve));
  frames(child.stdout, (kind, id, bytes) => {
    if (kind === KIND.open) carry(sockets, send, id, open());
    else if (kind === KIND.output) stdout.write(bytes);
    else if (kind === KIND.started) begun();
    else if (kind === KIND.swept) swept = true;
    else if (kind === KIND.exit && bytes.length === 4) code = bytes.readInt32LE(0);
    else carried(sockets, kind, id, bytes);
  });
  child.once("close", () => {
    stdout.end();
    for (const socket of sockets.values()) socket.destroy();
  });
  return { stdin, stdout, started, code: () => code, swept: () => swept };
}

/**
 * Whether this program is held apart from `parent`, a living program of the same person that is not confined: a signal
 * that does nothing is refused. Where the answer is not certain it is no.
 */
export function heldFrom(parent) {
  if (!(parent > 1)) return false;
  try {
    process.kill(parent, 0);
    return false;
  } catch (error) {
    // Still JUNO's own child after the question, so the refusal was about JUNO and not about whoever took it over.
    return error.code === "EPERM" && process.ppid === parent;
  }
}

/**
 * Ends every other program of this confinement, on macOS, where one that left its parent and its group goes on. The
 * profile lets a program signal those of its own confinement only, so a signal to "every process" reaches exactly them.
 * NEVER to be called by a program that is not held: it would end every program of the person (`heldFrom`).
 * True once the system says three times running that it found none: a program that was just starting another counts as
 * one. One that has ended is still found until its parent, or the system, has taken note of it; so between two bursts
 * this waits a moment, in which the bridge takes note of its own.
 */
async function sweep() {
  for (let burst = 0; burst < 5_000; burst += 1) {
    for (let none = 0, tries = 0; tries < 20; tries += 1) {
      try {
        process.kill(-1, "SIGKILL");
        none = 0;
      } catch (error) {
        if (error.code !== "ESRCH" && error.code !== "EPERM") return false;
        none += 1;
        if (none === 3) return true;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  return false;
}

function inside(port, ends, words) {
  // Asked while JUNO lives, before anything runs here.
  const alone = ends === "sweep" && process.platform === "darwin" && heldFrom(process.ppid);
  // Node.js opens itself to a debugger on this signal unless a program takes it.
  if (process.platform === "darwin") process.on("SIGUSR1", () => undefined);
  const sockets = new Map();
  const send = sender(process.stdout);
  let connections = 0;
  let leaving = false;
  const leave = async (code) => {
    if (leaving) return;
    leaving = true;
    if (alone && (await sweep())) send(KIND.swept);
    process.stdout.end(() => process.exit(code));
  };
  const take = (socket) => {
    connections += 1;
    send(KIND.open, connections);
    carry(sockets, send, connections, socket);
  };
  const server = createServer(take);
  // The loopback is shared with every program of this machine: the port is this program's in both its forms, or it ends.
  if (port !== 0) createServer(take).listen({ port, host: "::1", ipv6Only: true });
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
      void leave(code ?? 1);
    });
    frames(process.stdin, (kind, id, bytes) => {
      if (kind === KIND.input) child.stdin.write(bytes);
      else if (kind === KIND.inputEnd) child.stdin.end();
      else carried(sockets, kind, id, bytes);
    });
    // JUNO is gone: nothing it started goes on.
    process.stdin.on("end", () => void leave(1));
  });
}

if (process.argv[2] !== undefined && process.argv[1]?.endsWith("bridge.mjs") === true) inside(Number(process.argv[2]), process.argv[3], process.argv.slice(4));
