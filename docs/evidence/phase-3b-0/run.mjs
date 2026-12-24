// Runs one built shell: node run.mjs <name> <folder> <program> [args...]. Plays the service on a local socket or named
// pipe (no network port), times click to first paint, streams five conversations at once, and measures the process tree.
import { execFile, execFileSync, spawn } from "node:child_process";
import { readdirSync, statSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { tmpdir, arch, platform, release } from "node:os";
import process from "node:process";
const [name, folder, program, ...args] = process.argv.slice(2);
const win = process.platform === "win32";
const size = (at) => (statSync(at).isDirectory() ? readdirSync(at).reduce((sum, each) => sum + size(join(at, each)), 0) : statSync(at).size);
const OF = 600, WORDS = ["سلام ", "const x = 1; ", "پرونده ", "`npm test` ", "done. "];
function processes() {
  if (win) return JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,Name | ConvertTo-Json -Compress"], { encoding: "utf8", maxBuffer: 1e8 })).map((p) => ({ pid: p.ProcessId, parent: p.ParentProcessId, bytes: p.WorkingSetSize, name: p.Name }));
  return execFileSync("ps", ["-axo", "pid=,ppid=,rss=,comm="], { encoding: "utf8" }).trim().split("\n").map((line) => { const [pid, parent, rss, ...rest] = line.trim().split(/\s+/); return { pid: +pid, parent: +parent, bytes: rss * 1024, name: rest.join(" ") }; });
}
function tree(root, before) { const all = processes(), mine = new Set([root]); for (let grew = true; grew; ) { grew = false; for (const p of all) if (mine.has(p.parent) && !mine.has(p.pid) && !before.has(p.pid)) { mine.add(p.pid); grew = true; } }
  // macOS starts WebKit's processes from launchd, not from the app: count the ones that were not there before.
  return all.filter((p) => mine.has(p.pid) || (/WebKit/.test(p.name) && !before.has(p.pid))); }
function ports(pids) { try { const out = win ? execFileSync("netstat", ["-ano"], { encoding: "utf8" }) : process.platform === "darwin" ? execFileSync("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN"], { encoding: "utf8" }) : execFileSync("ss", ["-ltnp"], { encoding: "utf8" });
  return out.split("\n").filter((line) => /LISTEN/.test(line) && pids.some((pid) => (win ? line.trim().endsWith(` ${pid}`) : process.platform === "darwin" ? line.split(/\s+/)[1] === String(pid) : line.includes(`pid=${pid},`)))); } catch { return []; } }
async function once(shoot) {
  const socket = win ? `\\\\.\\pipe\\juno-proof-${process.pid}-${Date.now()}` : join(mkdtempSync(join(tmpdir(), "jp-")), "s");
  const before = new Set(processes().map((p) => p.pid));
  return new Promise((resolve, reject) => {
    let started = 0, painted = 0, child, reader = null; const open = [];
    const guard = setTimeout(() => { child?.kill(); reject(new Error(`${name}: no answer in 60 s (painted ${painted})`)); }, 60_000);
    const server = createServer((connection) => {
      open.push(connection); reader ??= connection; let held = "";
      connection.on("error", () => {});
      connection.on("data", (data) => { held += data; const lines = held.split("\n"); held = lines.pop(); for (const line of lines) hear(connection, JSON.parse(line)); });
    });
    const hear = (connection, message) => {
      if (message.writer) { reader = open.find((each) => each !== connection); return; }
      if (message.painted) { painted = message.at - started; reader.write(`${JSON.stringify({ go: true })}\n`);
        for (let s = 0; s < 5; s += 1) { let n = 0; const timer = setInterval(() => { for (let k = 0; k < 3; k += 1) { reader.write(`${JSON.stringify({ s, n, of: OF, text: WORDS[(n + s) % 5] })}\n`); n += 1; } if (n >= OF) clearInterval(timer); }, 15); } }
      if (message.done) { const mine = tree(child.pid, before); const listening = ports(mine.map((p) => p.pid)); if (shoot) try { shot(); } catch (error) { console.error(String(error)); }
        clearTimeout(guard); child.on("exit", () => { server.close(); resolve({ painted, memoryMB: Math.round(mine.reduce((sum, p) => sum + p.bytes, 0) / 1e6), processes: mine.length, listening, page: message }); }); for (const each of open) each.end(); setTimeout(() => child.kill(), 5000).unref(); }
    };
    server.listen(socket, () => { started = Date.now(); child = spawn(program, args, { env: { ...process.env, PROOF_SOCKET: socket }, stdio: ["ignore", "ignore", "inherit"] }); child.on("error", reject); });
  });
}
function shot() { const file = `shot-${name}.png`;
  if (win) execFileSync("powershell.exe", ["-NoProfile", "-Command", `Add-Type -A System.Windows.Forms,System.Drawing; $b=New-Object Drawing.Bitmap 1200,800; $g=[Drawing.Graphics]::FromImage($b); $g.CopyFromScreen(0,0,0,0,$b.Size); $b.Save('${file}')`]);
  else if (process.platform === "darwin") execFileSync("screencapture", ["-x", file]); else execFileSync("import", ["-window", "root", file]); }
void execFile;
const runs = []; for (let i = 0; i < 6; i += 1) runs.push(await once(i === 5));
const warm = runs.slice(1).map((run) => run.painted).sort((a, b) => a - b);
console.log(`RESULT ${JSON.stringify({ name, system: `${platform()} ${release()} ${arch()}`, sizeMB: +(size(folder) / 1e6).toFixed(1), firstMs: runs[0].painted, warmMs: warm[2], memoryMB: runs[5].memoryMB, processes: runs[5].processes, listening: runs.flatMap((run) => run.listening), page: runs[5].page })}`);
process.exit(0);
