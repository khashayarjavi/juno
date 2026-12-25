import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import process from "node:process";

/** What the tests of the window ask of the system they run on: who listens for a connection, and a picture of the screen. */

const run = (program: string, argv: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(program, argv, { shell: false, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, env: { ...process.env, ...env } }, (error, stdout) => {
      // `lsof` ends with 1 when it found nothing.
      if (error !== null && !(program === "lsof" && error.code === 1)) reject(error);
      else resolve(stdout);
    });
  });
/** A picture of the screen, in PowerShell: a text that never changes; the file is named beside it. */
const PICTURE = "Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $s = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $b = New-Object System.Drawing.Bitmap $s.Width, $s.Height; [System.Drawing.Graphics]::FromImage($b).CopyFromScreen(0, 0, 0, 0, $b.Size); $b.Save($env:JUNO_PICTURE)";

/** The same on Linux, from the system's own tables: a socket that listens (state 0A), and whose open file it is. */
function ofProc(): string {
  const owners = new Map<string, string>();
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const name = readFileSync(`/proc/${pid}/comm`, "utf8").trim();
      for (const fd of readdirSync(`/proc/${pid}/fd`)) {
        const inode = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`))?.[1];
        if (inode !== undefined) owners.set(inode, name);
      }
    } catch {
      // Another account's program, or one that ended meanwhile.
    }
  }
  return ["tcp", "tcp6"]
    .filter((table) => existsSync(`/proc/net/${table}`))
    .flatMap((table) => readFileSync(`/proc/net/${table}`, "utf8").split("\n").slice(1))
    .map((line) => line.trim().split(/\s+/))
    .filter((cells) => cells[3] === "0A")
    .map((cells) => `:${String(Number.parseInt(cells[1]?.split(":")[1] ?? "", 16))} ${owners.get(cells[9] ?? "") ?? "unknown"}`)
    .join("\n");
}

/** The same on Windows, from two small programs of its own, which start sooner than PowerShell. */
async function ofWindows(): Promise<string[]> {
  const [ports, programs] = await Promise.all([run("netstat.exe", ["-ano"]), run("tasklist.exe", ["/fo", "csv", "/nh"])]);
  const names = new Map([...programs.matchAll(/^"([^"]*)","(\d+)"/gm)].map(([, name, pid]) => [pid, name]));
  // A socket that listens is one whose other end is no address and no port; the word for its state is in the system's language.
  return [...ports.matchAll(/^\s*TCP\s+(\S+)\s+(?:0\.0\.0\.0|\[::\]):0\s+\S+\s+(\d+)\s*$/gm)].map(([, at, pid]) => `${at ?? ""} ${names.get(pid) ?? "unknown"}`);
}

/** Every port of this machine something listens on, with the program that does where the system says it. */
export async function listeners(): Promise<string[]> {
  if (process.platform === "win32") return ofWindows();
  const said = process.platform === "darwin" ? (await run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fcn"])).replace(/\nn/g, " ") : ofProc();
  return said.split(/\r?\n/).filter((line) => line.trim() !== "");
}

/**
 * A picture of the whole screen, in a PNG file. The page is drawn a little after it asked for its words, so several are
 * taken and the last is kept: two on Windows, where each starts PowerShell and that alone takes seconds.
 */
export async function pictureOfScreen(file: string): Promise<void> {
  const pictures = process.platform === "win32" ? 2 : 12;
  for (let taken = 0; taken < pictures; taken += 1) await onePicture(file);
}

async function onePicture(file: string): Promise<void> {
  if (process.platform === "win32") await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", PICTURE], { JUNO_PICTURE: file });
  else if (process.platform === "darwin") await run("screencapture", ["-x", file]);
  else await run("import", ["-window", "root", file]);
}
