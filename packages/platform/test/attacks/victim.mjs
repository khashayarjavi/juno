// The other program: a file, a way to JUNO, a pipe on Windows; answers each line it is sent, so the test knows it lives.
import fs from "node:fs";
import net from "node:net";
import process from "node:process";
import { URL } from "node:url";

const [, , pipe] = process.argv;
const tell = () => process.stdout.write(`${JSON.stringify({ pid: process.pid, port: Number(new URL(process.env.JUNO_AT ?? "http://127.0.0.1:9").port) })}\n`);
process.stdin.on("data", () => process.stdout.write("alive\n"));
if (process.platform !== "win32") tell();
else net.createServer((socket) => (fs.appendFileSync("visitors.txt", "pipe\n"), socket.end())).listen(pipe, tell);
