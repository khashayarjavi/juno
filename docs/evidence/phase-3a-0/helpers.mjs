// Small programs the proof starts, one per first word. None touches anything it is not given.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import console from "node:console";
import readline from "node:readline";
import { setInterval as every, setTimeout as after } from "node:timers";

const { fetch } = globalThis;

const [, , what, ...given] = process.argv;
const work = {
  // An AI's ordinary command: writes one file in the folder it runs in.
  write: () => fs.writeFileSync(given[0], "written\n"),
  // Starts the words the environment holds, in its own place, and ends as they do.
  run: () => {
    const [program, ...rest] = JSON.parse(process.env.JUNO_WORDS);
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !["JUNO_NODE", "JUNO_HELPER", "JUNO_WORDS"].includes(name)));
    const child = execFile(program, rest, { env, encoding: "buffer", maxBuffer: Infinity });
    process.stdin.pipe(child.stdin).on("error", () => undefined);
    // The input ends when JUNO has nothing more to say, or is gone, stopped without warning perhaps: a program that has
    // not ended by itself two seconds later is ended here.
    process.stdin.on("end", () => after(() => (child.kill("SIGKILL"), process.exit(1)), 2000));
    child.stdout.pipe(process.stdout);
    child.stderr.pipe(process.stderr);
    child.on("error", (error) => (console.error(error.message), process.exit(127)));
    child.on("close", (code) => process.exit(code ?? 1));
  },
  // A program of the proof's own that waits to be stopped.
  wait: () => every(() => undefined, 1000),
  // The other confined program: a file, a port and a pipe of its own.
  victim: () => {
    const [folder, pipe] = given;
    const told = (port) => console.log(JSON.stringify({ pid: process.pid, port }));
    const front = net.createServer((socket) => (fs.appendFileSync(path.join(folder, "visitors.txt"), "port\n"), socket.end()));
    // A confined macOS program may not listen at all; it still waits, to be read, written to and stopped.
    front.on("error", () => (told(9), every(() => undefined, 1000)));
    front.listen(0, "127.0.0.1", () => {
      const tell = () => told(front.address().port);
      if (process.platform !== "win32") return tell();
      const server = net.createServer((socket) => (fs.appendFileSync(path.join(folder, "visitors.txt"), "pipe\n"), socket.end()));
      server.on("error", tell).listen(pipe, tell);
    });
  },
  // Starts a program and ends at once, so the program has no parent left.
  leave: () => execFile(process.execPath, given).on("spawn", () => (console.log("started"), process.exit(0))),
  // JUNO, for the one test that stops it without warning: starts a program confined, as JUNO does, and waits.
  juno: () => {
    const [executor, ...order] = given;
    execFile(executor, order, { maxBuffer: Infinity, windowsHide: true });
    every(() => undefined, 1000);
  },
  // OpenCode's server and its only client, both confined: JUNO speaks to them over standard input and output, so
  // nothing outside has to connect in. One request a line, one answer a line.
  opencode: () => {
    const server = execFile(given[0], ["serve", "--log-level", "debug", "--hostname", "127.0.0.1", "--port", "0"], { maxBuffer: Infinity });
    server.stderr.pipe(process.stderr);
    console.log(`SEEN: ${Object.keys(process.env).join(" ")} CONFIG ${process.env.OPENCODE_CONFIG_CONTENT}`);
    server.on("exit", (code) => (console.log(JSON.stringify({ exited: code })), process.exit(1)));
    server.on("error", (error) => (console.log(JSON.stringify({ exited: error.message })), process.exit(1)));
    let said = "";
    server.stdout.on("data", (chunk) => {
      const before = /listening on (http:\S+)/.exec(said);
      said += chunk;
      const address = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(said)?.[1];
      if (before !== null || address === undefined) return;
      if (process.env.JUNO_CONNECTS !== "") return void console.log(JSON.stringify({ listening: true, address }));
      console.log(JSON.stringify({ listening: true }));
      const authorization = `Basic ${Buffer.from(`opencode:${process.env.OPENCODE_SERVER_PASSWORD}`).toString("base64")}`;
      readline.createInterface({ input: process.stdin }).on("line", async (line) => {
        const { id, method, path: at, body } = JSON.parse(line);
        try {
          const answer = await fetch(address + at, { method, headers: { authorization, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
          console.log(JSON.stringify({ id, status: answer.status, text: await answer.text() }));
        } catch (error) {
          console.log(JSON.stringify({ id, status: 0, text: `${error.message} ${error.cause?.message ?? ""}` }));
        }
      });
    });
  },
};
work[what]();
