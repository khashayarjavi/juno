// JUNO's one address, carried over a confined program's standard input and output, so the program needs no network at
// all. The same file serves both ends:
//
//   inside   (node bridge.mjs <program> [words...])   starts the program, and listens on the confinement's own loopback;
//            each connection to it is carried out to JUNO. `JUNO_ADDRESS` in the words and the environment becomes the
//            address to use. It ends, and everything confined with it, when JUNO goes away.
//   outside  (`outside(child, port)`)                 JUNO's end: the program's own input and output, and each
//            connection carried to JUNO's port on this machine.
//
// A frame: 4 bytes of length, 1 of kind, 4 of connection, then the bytes.
import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import console from "node:console";
import { EventEmitter } from "node:events";
import net from "node:net";
import process from "node:process";
import { PassThrough } from "node:stream";

const OPEN = 1, DATA = 2, END = 3, OUTPUT = 4, INPUT = 5, INPUT_END = 6, EXIT = 7;

function frames(stream, take) {
  let rest = Buffer.alloc(0);
  stream.on("data", (chunk) => {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    while (rest.length >= 9 && rest.length >= 9 + rest.readUInt32LE(0)) {
      const length = rest.readUInt32LE(0);
      take(rest[4], rest.readUInt32LE(5), rest.subarray(9, 9 + length));
      rest = rest.subarray(9 + length);
    }
  });
}
const sender = (stream) => (kind, connection = 0, bytes = Buffer.alloc(0)) => {
  const head = Buffer.alloc(9);
  head.writeUInt32LE(bytes.length, 0);
  head[4] = kind;
  head.writeUInt32LE(connection, 5);
  if (!stream.destroyed) stream.write(Buffer.concat([head, bytes]));
};
/** One carried connection, at either end. */
function carry(sockets, send, id, socket) {
  sockets.set(id, socket);
  socket.on("data", (bytes) => send(DATA, id, bytes));
  socket.on("error", () => undefined);
  socket.on("close", () => sockets.delete(id) && send(END, id));
}
const carried = (sockets, kind, id, bytes) => (kind === DATA ? sockets.get(id)?.write(bytes) : kind === END ? sockets.get(id)?.end() : undefined);

export function outside(child, port) {
  const program = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: child.stderr, pid: child.pid, exitCode: null, killed: false });
  const sockets = new Map();
  child.stdin.on("error", () => undefined);
  const send = sender(child.stdin);
  program.stdin.on("data", (bytes) => send(INPUT, 0, bytes));
  program.stdin.on("end", () => send(INPUT_END));
  frames(child.stdout, (kind, id, bytes) => {
    if (kind === OPEN) return carry(sockets, send, id, net.connect(port, "127.0.0.1"));
    if (kind === OUTPUT) return program.stdout.write(bytes);
    if (kind === EXIT) return (program.exitCode = bytes.readInt32LE(0));
    return carried(sockets, kind, id, bytes);
  });
  child.on("error", (error) => program.emit("error", error));
  child.on("close", (code, signal) => {
    program.exitCode ??= code;
    program.stdout.end();
    for (const socket of sockets.values()) socket.destroy();
    program.emit("exit", program.exitCode, signal);
    program.emit("close", program.exitCode, signal);
  });
  program.kill = (signal) => (program.killed = child.kill(signal));
  return program;
}

function inside(words) {
  const sockets = new Map();
  const send = sender(process.stdout);
  let connections = 0;
  const server = net.createServer((socket) => {
    const id = (connections += 1);
    send(OPEN, id);
    carry(sockets, send, id, socket);
  });
  server.listen(0, "127.0.0.1", () => {
    const address = `http://127.0.0.1:${server.address().port}`;
    const place = (text) => text.replaceAll("JUNO_ADDRESS", address);
    const env = Object.fromEntries(Object.entries(process.env).map(([name, value]) => [name, place(value)]));
    const child = execFile(words[0], words.slice(1).map(place), { env, encoding: "buffer", maxBuffer: Infinity });
    child.stdin.on("error", () => undefined);
    child.stdout.on("data", (bytes) => send(OUTPUT, 0, bytes));
    child.stderr.pipe(process.stderr);
    child.on("error", (error) => console.error(error.message));
    child.on("close", (code) => {
      const said = Buffer.alloc(4);
      said.writeInt32LE(code ?? 1);
      send(EXIT, 0, said);
      process.stdout.end(() => process.exit(code ?? 1));
    });
    frames(process.stdin, (kind, id, bytes) => (kind === INPUT ? child.stdin.write(bytes) : kind === INPUT_END ? child.stdin.end() : carried(sockets, kind, id, bytes)));
    process.stdin.on("end", () => process.exit(1));
  });
}
if (process.argv[2] !== undefined && process.argv[1]?.endsWith("bridge.mjs")) inside(process.argv.slice(2));
