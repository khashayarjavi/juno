// The agent account's launcher (Phase 1 Increment 1.1; director ruling R2, D-507; DECISIONS.md D-511). Plain JavaScript
// with no import but Node's own, so the same text runs from a root-owned copy as the agent account (`juno-agent`), with
// no build and nothing of the service's code or state in reach.
//
// It is the only way the service starts an engine's agent process (Claude Code under the SDK, a command of engine open): the
// service (`juno-runner`) connects to the launcher's Unix socket and asks for one program; the launcher, running as the
// agent account, starts it as itself with execFile (no shell, CLAUDE.md rule 8). So the engine, and every command it
// runs, has the agent account's authority and none of the service's: no read of the journal, its key, the grants, the
// service's configuration secrets or the control sockets' challenge files, no write to the service's folders.
//
// Narrow: the launcher starts only a program its own configuration lists (a root-owned file it cannot change), in an
// absolute working folder, with the variables the request gives on top of the agent account's own environment, and the
// account's own home or a fresh private one. The service cannot name another program, set the home, or reach anything
// of the launcher's but the started program's standard input and output. Audited: each request, its answer and its
// end are one JSON line on the launcher's standard error (the journal of its system unit).
//
//   node agent-launcher.mjs <configuration file>
//
// Wire protocol, both ways: frames of one type byte, a 4-byte big-endian length and the payload.
//   service → launcher: L launch (JSON, first and once), I standard input bytes, C end of standard input, K kill (signal)
//   launcher → service: S started (JSON { pid, uid }), O standard output bytes, X exit (JSON { code, signal }),
//                       R refused (JSON { reason }), G gone: nothing the launch started is alive (after X, last)
// The connection is the process's life: when the service's end closes, the launcher kills the process and everything
// it started (every process of the account carrying its launch's mark), and when the process exits, the launcher does
// the same and reports the exit. It then looks until nothing the launch started is alive, says so, and closes the
// connection (D-669): only then can nothing of the launch change a file any more.
import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync } from "node:fs";
import { createServer } from "node:net";
import { userInfo } from "node:os";
import { isAbsolute, join } from "node:path";
import process from "node:process";
import { setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";

/** The frame types, by name. */
export const FRAME = Object.freeze({ launch: "L", input: "I", close: "C", kill: "K", started: "S", output: "O", exit: "X", refused: "R", gone: "G" });

/** The largest frame either side accepts: 16 MiB. A larger one ends the connection (fail closed). */
export const MAX_FRAME = 16 * 1024 * 1024;

/** How long the launcher waits before it looks again for what is left of a launch: doubled each time, within these. */
const LOOK_AT_LEAST_MS = 10;
const LOOK_AT_MOST_MS = 1000;
/** How often one look reads the list of processes again while new ones appear; then it answers that it cannot tell. */
const READINGS_AT_MOST = 100;

/** The signals the service may send the process. */
export const SIGNALS = Object.freeze(["SIGTERM", "SIGKILL", "SIGINT", "SIGHUP"]);

/** The variables only the launcher sets: the account and its home. A request naming one is refused. */
export const RESERVED_VARIABLES = Object.freeze(["HOME", "USER", "LOGNAME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR", "JUNO_LAUNCH"]);

/** The variable that marks every process of one launch, so the launcher can stop them all. */
export const LAUNCH_MARK = "JUNO_LAUNCH";

/** One frame, ready to write. */
export function frame(type, payload = Buffer.alloc(0)) {
  const body = typeof payload === "string" ? Buffer.from(payload, "utf8") : payload;
  if (typeof type !== "string" || type.length !== 1) throw new TypeError("a frame's type is one character");
  if (body.length > MAX_FRAME) throw new RangeError(`a frame holds at most ${String(MAX_FRAME)} bytes`);
  const head = Buffer.alloc(5);
  head.write(type, 0, "latin1");
  head.writeUInt32BE(body.length, 1);
  return Buffer.concat([head, body]);
}

/** Splits a byte stream into frames. `push` answers the frames completed so far; it throws on a frame too large. */
export class FrameReader {
  #buffer = Buffer.alloc(0);

  push(chunk) {
    this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk]);
    const frames = [];
    for (;;) {
      if (this.#buffer.length < 5) return frames;
      const length = this.#buffer.readUInt32BE(1);
      if (length > MAX_FRAME) throw new RangeError(`a frame of ${String(length)} bytes is larger than ${String(MAX_FRAME)}`);
      if (this.#buffer.length < 5 + length) return frames;
      frames.push({ type: this.#buffer.toString("latin1", 0, 1), payload: this.#buffer.subarray(5, 5 + length) });
      this.#buffer = this.#buffer.subarray(5 + length);
    }
  }
}

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isStrings = (value) => Array.isArray(value) && value.every((item) => typeof item === "string");
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The launcher's configuration: `socket`, the path it listens on (its folder made by the installer); `programs`, the
 * absolute paths of the only programs it starts; `homes`, a folder of the account's own (mode 0700) where each private
 * home is made; `account_home` (optional, D-563), the account's own home, which a launch with `home: "account"` gets
 * (the account's home in the password database when it is not given). Answers the configuration, or throws with the
 * reason.
 */
export function parseConfig(value) {
  if (!isRecord(value)) throw new Error("the launcher's configuration is a JSON object");
  const { socket, programs, homes } = value;
  const accountHome = value["account_home"];
  if (typeof socket !== "string" || !isAbsolute(socket)) throw new Error("the launcher's `socket` is an absolute path");
  if (typeof homes !== "string" || !isAbsolute(homes)) throw new Error("the launcher's `homes` is an absolute path");
  if (accountHome !== undefined && (typeof accountHome !== "string" || !isAbsolute(accountHome))) throw new Error("the launcher's `account_home` is an absolute path");
  if (!isStrings(programs) || programs.length === 0 || !programs.every((program) => isAbsolute(program))) throw new Error("the launcher's `programs` are absolute paths, at least one");
  const extra = Object.keys(value).filter((key) => !["socket", "programs", "homes", "account_home"].includes(key));
  if (extra.length > 0) throw new Error(`the launcher's configuration has no field ${extra.join(", ")}`);
  return Object.freeze({ socket, homes, programs: Object.freeze([...programs]), ...(accountHome === undefined ? {} : { account_home: accountHome }) });
}

/**
 * THE home a launch with `home: "account"` runs with (D-413, D-563): the configuration's `account_home`, or, when it
 * names none, the home the password database gives the account the launcher runs as. `juno claude-login` signs Claude
 * Code in with this same function's answer, so the engine finds the sign-in by construction.
 */
export function accountHome(config, account = () => userInfo().homedir) {
  return config.account_home ?? account();
}

/**
 * Judges one launch request against the configuration. Answers `{ ok: true, launch }` (the request, checked) or
 * `{ ok: false, reason }`.
 */
export function checkLaunch(config, request) {
  if (!isRecord(request)) return { ok: false, reason: "a launch request is a JSON object" };
  const { program, args, cwd, env, remove, home } = request;
  const extra = Object.keys(request).filter((key) => !["program", "args", "cwd", "env", "remove", "home"].includes(key));
  if (extra.length > 0) return { ok: false, reason: `a launch request has no field ${extra.join(", ")}` };
  if (typeof program !== "string" || !config.programs.includes(program)) return { ok: false, reason: `the launcher starts only the programs its configuration lists, not ${JSON.stringify(program)}` };
  if (!isStrings(args)) return { ok: false, reason: "a launch request's `args` are strings" };
  if (typeof cwd !== "string" || !isAbsolute(cwd)) return { ok: false, reason: "a launch request's `cwd` is an absolute path" };
  if (!isRecord(env) || !Object.entries(env).every(([name, item]) => NAME.test(name) && typeof item === "string")) return { ok: false, reason: "a launch request's `env` maps variable names to strings" };
  const reserved = Object.keys(env).filter((name) => RESERVED_VARIABLES.includes(name));
  if (reserved.length > 0) return { ok: false, reason: `only the launcher sets ${reserved.join(", ")}` };
  if (remove !== undefined && !(isStrings(remove) && remove.every((name) => NAME.test(name)))) return { ok: false, reason: "a launch request's `remove` are variable names" };
  if (home !== "account" && home !== "private") return { ok: false, reason: "a launch request's `home` is `account` or `private`" };
  return { ok: true, launch: { program, args: [...args], cwd, env: { ...env }, remove: remove === undefined ? [] : [...remove], home } };
}

/**
 * The started program's environment: the account's own (the launcher's), less the names the request removes, plus the
 * request's variables, plus the home and the launch's mark, which only the launcher sets.
 */
export function childEnvironment(own, launch, home, mark) {
  const env = {};
  for (const [name, value] of Object.entries(own)) if (value !== undefined && !launch.remove.includes(name) && !RESERVED_VARIABLES.includes(name)) env[name] = value;
  Object.assign(env, launch.env);
  const account = userInfo();
  env.USER = account.username;
  env.LOGNAME = account.username;
  env.HOME = home.path;
  if (home.private) for (const [name, sub] of [["XDG_CONFIG_HOME", "config"], ["XDG_DATA_HOME", "data"], ["XDG_STATE_HOME", "state"], ["XDG_CACHE_HOME", "cache"]]) env[name] = join(home.path, sub);
  env[LAUNCH_MARK] = mark;
  return env;
}

/** The ids of the account's processes that carry `mark` in their environment (the launch's, and everything it started). */
export function markedProcesses(mark, proc = "/proc") {
  const needle = Buffer.from(`${LAUNCH_MARK}=${mark}\0`);
  const found = [];
  let entries;
  try {
    entries = readdirSync(proc);
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    try {
      const environ = readFileSync(join(proc, entry, "environ"));
      if (Buffer.concat([Buffer.from("\0"), environ]).includes(Buffer.concat([Buffer.from("\0"), needle]))) found.push(Number(entry));
    } catch {
      // Not the account's, or gone: nothing to stop.
    }
  }
  return found;
}

/** The marks of the launches this launcher has not seen the end of. */
const live = new Set();

/** A process's start, in clock ticks since the system's (`/proc/<pid>/stat`, field 22); 0 when it cannot be read. */
export function startOf(pid, proc = "/proc") {
  try {
    const stat = readFileSync(join(proc, String(pid), "stat"), "latin1");
    // The program's name, in parentheses, may hold anything: the fields are counted after the last one.
    const start = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
    return Number.isSafeInteger(start) ? start : 0;
  } catch {
    return 0;
  }
}

/**
 * Which process `pid` names now: its number and its folder's own number in `/proc`, which the system gives to
 * no other process within a look, so a number used again names another one, however soon. Null: it has gone.
 */
function processAt(pid, proc) {
  try {
    return `${pid}:${String(statSync(join(proc, pid)).ino)}`;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ESRCH") return null;
    throw error;
  }
}

/** Whether process `pid` may be the launch's and alive (`mayBeAlive`); null when it cannot be told. */
function mayBeOne(pid, mark, since, others, account, proc) {
  let status;
  try {
    status = readFileSync(join(proc, pid, "status"), "latin1");
  } catch (error) {
    return error.code === "ENOENT" || error.code === "ESRCH" ? false : null;
  }
  const uids = /^Uid:\s+(.*)$/m.exec(status)?.[1].split(/\s+/).map(Number);
  if (uids === undefined) return null;
  if (!uids.includes(account)) return false;
  // Ended, unless another of its threads still runs.
  if (/^State:\s+[ZX]/m.test(status) && /^Threads:\s+[01]$/m.test(status)) return false;
  let marks = [];
  try {
    marks = readFileSync(join(proc, pid, "environ"), "latin1").split("\0").filter((item) => item.startsWith(`${LAUNCH_MARK}=`)).map((item) => item.slice(LAUNCH_MARK.length + 1));
  } catch {
    // Hidden, or gone: judged by its start.
  }
  if (marks.includes(mark)) return true;
  if (marks.some((other) => others.has(other))) return false;
  const start = startOf(pid, proc);
  return start >= since || (start === 0 && existsSync(join(proc, pid)));
}

/** How many processes and threads the system has started, ever (`/proc/stat`, "processes"); null when it does not say. */
function startedEver(proc) {
  const count = /^processes (\d+)$/m.exec(readFileSync(join(proc, "stat"), "latin1"))?.[1];
  return count === undefined ? null : Number(count);
}

/**
 * THE judgement of what of one launch may still be alive (D-413, D-669): each process of the account that started no
 * earlier than the launch (`since`, `startOf` its program) and does not carry the mark of another launch in `others`.
 * A program may have cleared its environment, or hidden it, and so its mark: it counts, whoever started it, because it
 * cannot be told apart. A process that has ended and only waits to be collected does not.
 *
 * A process may start another and end while it is looked for, so one look at the list proves nothing: the list is read
 * again until it names no process that was not looked at (`processAt`: a number may be used again meanwhile), and none
 * that has gone since. The system reads the list from the lowest number up, so a program that started another under a
 * number already read, and ended before its own was, is in neither place: a reading counts as the last only when nothing
 * was started anywhere while it was read (`startedEver`). Only then was every process alive judged. Null: it could not be told (a process could not be read, or new ones kept coming).
 */
export function mayBeAlive(mark, since, others, account = process.getuid(), proc = "/proc", list = () => readdirSync(proc), started = () => startedEver(proc)) {
  const seen = new Set();
  const found = [];
  for (let reading = 0; reading < READINGS_AT_MOST; reading += 1) {
    let fresh;
    let still;
    try {
      const before = started();
      const listed = list();
      still = before !== null && started() === before;
      fresh = listed
        .filter((entry) => /^\d+$/.test(entry) && Number(entry) !== process.pid)
        .map((pid) => ({ pid, at: processAt(pid, proc) }))
        .filter(({ at }) => at === null || !seen.has(at));
    } catch {
      return null;
    }
    if (fresh.length === 0 && still) return found;
    for (const { pid, at } of fresh) {
      // One that has gone may have started another first: the list is read again.
      if (at === null) continue;
      seen.add(at);
      const alive = mayBeOne(pid, mark, since, others, account, proc);
      if (alive === null) return null;
      if (alive) found.push(Number(pid));
    }
    // One is enough to know that the launch is not gone.
    if (found.length > 0) return found;
  }
  return null;
}

/** Sends `signal` to every process of the launch. */
function signalAll(mark, signal) {
  for (const pid of markedProcesses(mark)) {
    try {
      process.kill(pid, signal);
    } catch {
      // Gone already.
    }
  }
}

/**
 * Serves the launcher's socket. `log` gets one record per event. Answers the server, listening, its socket mode 0660
 * (the folder's group, made by the installer, is the service's).
 */
export function serve(config, log = (record) => process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`)) {
  const server = createServer((socket) => handle(config, socket, log));
  return new Promise((resolve, reject) => {
    try {
      if (lstatSync(config.socket, { throwIfNoEntry: false })?.isSocket() === true) unlinkSync(config.socket);
    } catch (error) {
      reject(error);
      return;
    }
    server.once("error", reject);
    server.listen(config.socket, () => {
      server.off("error", reject);
      try {
        chmodSync(config.socket, 0o660);
      } catch (error) {
        server.close();
        reject(error);
        return;
      }
      resolve(server);
    });
  });
}

function handle(config, socket, log) {
  const reader = new FrameReader();
  let child = null;
  let mark = null;
  let since = 0;
  let home = null;
  let ended = false;
  const pending = [];
  const send = (type, payload) => {
    if (!socket.destroyed) socket.write(frame(type, payload));
  };
  const cleanUp = () => {
    if (mark !== null) signalAll(mark, "SIGKILL");
    if (home?.private === true) rmSync(home.path, { recursive: true, force: true });
    home = null;
  };
  /** Looks until nothing of the launch is alive, twice in a row. */
  const watch = (pid, clear, wait) => {
    if (socket.destroyed) return;
    signalAll(mark, "SIGKILL");
    const quiet = mayBeAlive(mark, since, live)?.length === 0;
    if (quiet && clear) {
      live.delete(mark);
      log({ event: "gone", pid });
      send(FRAME.gone);
      socket.end();
      return;
    }
    setTimeout(() => watch(pid, quiet, Math.min(wait * 2, LOOK_AT_MOST_MS)), quiet ? 0 : wait);
  };
  const refuse = (reason) => {
    log({ event: "refused", reason });
    send(FRAME.refused, JSON.stringify({ reason }));
    ended = true;
    socket.end();
  };
  socket.on("error", () => undefined);
  socket.on("close", () => {
    if (child !== null && child.exitCode === null && child.signalCode === null) log({ event: "closed", pid: child.pid });
    cleanUp();
    // Whatever is left of it now belongs to no launch that is watched: it counts against the others.
    live.delete(mark);
  });
  socket.on("data", (chunk) => {
    let frames;
    try {
      frames = reader.push(chunk);
    } catch (error) {
      socket.destroy();
      log({ event: "dropped", reason: error.message });
      return;
    }
    for (const { type, payload } of frames) {
      if (ended) return;
      if (child === null && type !== FRAME.launch) {
        pending.push({ type, payload });
        continue;
      }
      if (type === FRAME.launch) {
        if (child !== null || mark !== null) return refuse("one launch per connection");
        let request;
        try {
          request = JSON.parse(payload.toString("utf8"));
        } catch {
          return refuse("a launch request is JSON");
        }
        const checked = checkLaunch(config, request);
        if (!checked.ok) return refuse(checked.reason);
        const { launch } = checked;
        mark = randomBytes(16).toString("hex");
        try {
          home = launch.home === "account" ? { path: accountHome(config), private: false } : { path: mkdtempSync(join(config.homes, "home-")), private: true };
          if (home.private) for (const sub of ["config", "data", "state", "cache"]) mkdirSync(join(home.path, sub), { mode: 0o700 });
        } catch (error) {
          return refuse(`the launcher could not make the program's home: ${error.message}`);
        }
        live.add(mark);
        const env = childEnvironment(process.env, launch, home, mark);
        child = execFile(launch.program, launch.args, { cwd: launch.cwd, env, encoding: "buffer", maxBuffer: Number.MAX_SAFE_INTEGER, windowsHide: true }, () => undefined);
        const started = child;
        if (started.pid === undefined) {
          started.once("error", (error) => refuse(`the launcher could not start ${launch.program}: ${error.message}`));
          return;
        }
        since = startOf(started.pid);
        log({ event: "started", program: launch.program, args: launch.args.length, cwd: launch.cwd, home: launch.home, pid: started.pid });
        send(FRAME.started, JSON.stringify({ pid: started.pid, uid: process.getuid() }));
        started.stdout.on("data", (data) => {
          if (socket.destroyed) return;
          if (!socket.write(frame(FRAME.output, data))) {
            started.stdout.pause();
            socket.once("drain", () => started.stdout.resume());
          }
        });
        started.stdin.on("error", () => undefined);
        let exited = null;
        let output = false;
        const finish = () => {
          if (exited === null || !output || ended) return;
          ended = true;
          log({ event: "exited", pid: started.pid, ...exited });
          send(FRAME.exit, JSON.stringify(exited));
          watch(started.pid, false, LOOK_AT_LEAST_MS);
        };
        started.stdout.once("close", () => {
          output = true;
          finish();
        });
        started.once("exit", (code, signal) => {
          exited = { code, signal };
          // The program is gone: whatever it started is stopped too, which also lets its output end.
          cleanUp();
          finish();
        });
        for (const early of pending.splice(0)) act(early);
        continue;
      }
      act({ type, payload });
    }
  });
  const act = ({ type, payload }) => {
    if (child === null) return;
    if (type === FRAME.input) child.stdin.write(payload);
    else if (type === FRAME.close) child.stdin.end();
    else if (type === FRAME.kill) {
      const signal = payload.toString("utf8");
      if (!SIGNALS.includes(signal)) return;
      log({ event: "kill", pid: child.pid, signal });
      if (mark !== null) signalAll(mark, signal);
    }
  };
}

/**
 * The configuration file must be root's and writable by nobody else: the launcher cannot widen what it starts, and
 * neither can the service or an engine.
 */
export function readConfigFile(path) {
  const facts = lstatSync(path);
  if (!facts.isFile()) throw new Error(`${path} is not a plain file`);
  if (facts.uid !== 0 || (facts.mode & 0o022) !== 0) throw new Error(`${path} must be root's, writable by nobody else`);
  return parseConfig(JSON.parse(readFileSync(path, "utf8")));
}

export async function main(argv) {
  if (process.getuid() === 0) throw new Error("the agent launcher never runs as root");
  const [path] = argv;
  if (path === undefined || argv.length !== 1) throw new Error("usage: agent-launcher.mjs <configuration file>");
  const config = readConfigFile(path);
  await serve(config);
  process.stderr.write(`${JSON.stringify({ event: "listening", socket: config.socket, uid: process.getuid(), programs: config.programs })}\n`);
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${JSON.stringify({ event: "failed", reason: error instanceof Error ? error.message : String(error) })}\n`);
    process.exitCode = 1;
  });
}
