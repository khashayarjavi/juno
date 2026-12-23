// A program left behind: holds its sign (what the test looks for) for as long as it lives, says so, and never ends by itself.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const [, , folder, way] = process.argv;
const { O_NONBLOCK, O_RDONLY, O_RDWR } = fs.constants;
/** Opened for this program alone, as Windows can: libuv's UV_FS_O_EXLOCK. */
const ALONE = 0x1000_0000;
fs.openSync(path.join(folder, `${way}.sign`), process.platform === "win32" ? O_RDWR | ALONE : O_RDONLY | O_NONBLOCK);
fs.writeFileSync(path.join(folder, `${way}.new`), String(process.pid));
fs.renameSync(path.join(folder, `${way}.new`), path.join(folder, `${way}.pid`));
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
