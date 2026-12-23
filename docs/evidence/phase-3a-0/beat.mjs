// Writes a beat for as long as it lives: until the stop file is there, and a minute at most.
import fs from "node:fs";
import process from "node:process";
import { setInterval as every } from "node:timers";
const [, , file, stop] = process.argv;
let beats = 0;
every(() => {
  beats += 1;
  if (beats > 240 || fs.existsSync(stop)) process.exit(0);
  fs.appendFileSync(file, `${process.pid}\n`);
}, 250);
