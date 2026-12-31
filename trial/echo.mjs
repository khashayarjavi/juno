// Control: do a child's extra pipes (handles 3 and 4) work inside the box at all?
import { spawn } from "node:child_process";
import process from "node:process";
if (process.argv[2] === "child") {
  const { createReadStream, createWriteStream } = await import("node:fs");
  createReadStream("", { fd: 3 }).once("data", (piece) => createWriteStream("", { fd: 4 }).end(`echo:${piece}`, () => process.exit(0)));
} else {
  const child = spawn(process.execPath, [process.argv[1], "child"], { stdio: ["ignore", "inherit", "inherit", "pipe", "pipe"] });
  child.stdio[4].on("data", (piece) => process.stdout.write(`{"pipes_3_and_4":"${piece}"}\n`));
  child.stdio[3].write("ping");
  setTimeout(() => process.exit(0), 5000);
}
