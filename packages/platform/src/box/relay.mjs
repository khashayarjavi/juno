/**
 * Carries its own input and output to one of JUNO's services from inside a box: `node relay.mjs <address> <service>`,
 * the address itself or the name of the variable that holds it. A program that starts another over standard input and
 * output, as an engine starts its tool server, reaches JUNO so. It runs alone inside the confinement and imports nothing
 * of JUNO's; when JUNO refuses or goes away, it ends.
 */
import { request } from "node:http";
import process from "node:process";

const [, , given = "", service = ""] = process.argv;
const address = process.env[given] ?? given;
const failed = (why) => {
  process.stderr.write(`juno: its service is not to be reached from here: ${why}\n`, () => process.exit(1));
};
const asked = request(address, { method: "CONNECT", path: `${service}:0` });
asked.on("connect", (answer, socket, head) => {
  if (answer.statusCode !== 200) return failed(`JUNO answered ${String(answer.statusCode)}`);
  if (head.length > 0) process.stdout.write(head);
  socket.pipe(process.stdout);
  process.stdin.pipe(socket);
  socket.on("error", () => process.exit(1));
  socket.on("close", () => process.exit(0));
});
asked.on("error", (error) => failed(error.message));
asked.end();
