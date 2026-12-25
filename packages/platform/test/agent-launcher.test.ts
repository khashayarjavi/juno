import { execFile } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";
import { connect, createServer } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { FRAME, FrameReader, MAX_FRAME, checkLaunch, frame, markedProcesses, mayBeAlive, parseConfig, readConfigFile, serve } from "../src/linux/agent-launcher.mjs";
import { IsolationError, LaunchedProcess, agentAccountLauncher, isolationRefusal, processUids } from "../src/index.js";
import { launcherCloser } from "../../engine/test/index.js";

/**
 * D-511 (R2; Phase 1 Increment 1.1 items 1 and 2): the agent account's launcher and the service's side of it. The unit
 * suite runs as one account, so here the launcher runs as the suite's own account and the service's check is given
 * explicitly; the rootless jobs prove the same launcher across two accounts (test/rootless/engine-isolation.test.ts).
 */

const STAND_IN = fileURLToPath(new URL("../../../test/rootless/agent/stand-in.mjs", import.meta.url));
const ACCEPT = (): string | null => null;
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Running = { readonly socket: string; readonly homes: string; readonly log: Record<string, unknown>[]; readonly logged: (event: string) => Promise<Record<string, unknown>> };

async function launcher(programs: readonly string[] = [STAND_IN]): Promise<Running> {
  const dir = mkdtempSync(join(tmpdir(), "juno-launcher-"));
  const homes = join(dir, "homes");
  mkdirSync(homes, { mode: 0o700 });
  const socket = join(dir, "launcher.sock");
  const log: Record<string, unknown>[] = [];
  const waiting: { event: string; resolve: (record: Record<string, unknown>) => void }[] = [];
  const server: Server = await serve(parseConfig({ socket, homes, programs: [...programs] }), (record) => {
    log.push(record);
    for (const waiter of waiting.filter((item) => item.event === record["event"])) {
      waiting.splice(waiting.indexOf(waiter), 1);
      waiter.resolve(record);
    }
  });
  cleanups.push(launcherCloser(server), () => rmSync(dir, { recursive: true, force: true }));
  const logged = (event: string): Promise<Record<string, unknown>> => {
    const seen = log.find((record) => record["event"] === event);
    return seen !== undefined ? Promise.resolve(seen) : new Promise((resolve) => waiting.push({ event, resolve }));
  };
  return { socket, homes, log, logged };
}

function launch(socket: string, spec: { program: string; args: string[]; env?: Record<string, string>; home?: "account" | "private"; remove?: string[] }, judge: (pid: number) => string | null = ACCEPT): LaunchedProcess {
  return new LaunchedProcess(connect(socket), { program: spec.program, args: spec.args, cwd: tmpdir(), env: spec.env ?? {}, home: spec.home ?? "private", ...(spec.remove === undefined ? {} : { remove: spec.remove }) }, judge);
}

function output(process: LaunchedProcess): Promise<string> {
  return new Promise((resolve) => {
    let text = "";
    process.stdout.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
    process.stdout.on("end", () => resolve(text));
  });
}

function exited(process: LaunchedProcess): Promise<{ code: number | null; signal: string | null }> {
  return new Promise((resolve) => process.once("exit", (code, signal) => resolve({ code, signal })));
}

describe("D-511: the agent account's launcher", () => {
  // proves items 1 and 2: the launcher starts a listed program with execFile, in a fresh private home it makes and
  // removes, with the request's variables over its own environment; standard input and output pass both ways; the exit
  // is reported once the input ends
  it("starts a listed program, passes its input and output, and reports its exit", async () => {
    const running = await launcher();
    const started = launch(running.socket, { program: STAND_IN, args: [], env: { JUNO_STAND_IN: "given" } });
    const text = output(started);
    const end = exited(started);
    expect((await started.started).uid).toBe(process.getuid?.());
    started.stdin.write("hello\n");
    started.stdin.end();
    expect(await end).toEqual({ code: 0, signal: null });
    const [first, echoed] = (await text).split("\n");
    const facts = JSON.parse(first ?? "{}") as { home: string; user: string; xdg: string; extra: string; path: string };
    expect(facts).toMatchObject({ user: userInfo().username, extra: "given" });
    expect(facts.home.startsWith(`${running.homes}/home-`)).toBe(true);
    expect(facts.xdg).toBe(join(facts.home, "config"));
    expect(facts.path).toBe(process.env["PATH"]);
    expect(echoed).toBe("hello");
    await running.logged("exited");
    expect(existsSync(facts.home)).toBe(false);
  });

  // proves item 1: `home: account` is the launcher account's own home (where Claude Code's sign-in lives), and the
  // names a request removes are taken out of the account's own environment
  it("gives the account's own home, and removes the variables asked", async () => {
    const running = await launcher();
    const before = process.env["ANTHROPIC_API_KEY"];
    process.env["ANTHROPIC_API_KEY"] = "the-accounts-own-stand-in";
    try {
      const kept = launch(running.socket, { program: STAND_IN, args: [], home: "account" });
      const keptText = output(kept);
      kept.stdin.end();
      const removed = launch(running.socket, { program: STAND_IN, args: [], home: "account", remove: ["ANTHROPIC_API_KEY"] });
      const removedText = output(removed);
      removed.stdin.end();
      const keptFacts = JSON.parse((await keptText).split("\n")[0] ?? "{}") as { home: string; key: string | null };
      const removedFacts = JSON.parse((await removedText).split("\n")[0] ?? "{}") as { key: string | null };
      expect(keptFacts.home).toBe(userInfo().homedir);
      expect(keptFacts.key).toBe("the-accounts-own-stand-in");
      expect(removedFacts.key).toBeNull();
    } finally {
      if (before === undefined) delete process.env["ANTHROPIC_API_KEY"];
      else process.env["ANTHROPIC_API_KEY"] = before;
    }
  });

  // proves item 2 (narrow): only a listed program, never a variable the launcher alone sets, only an absolute folder;
  // the refusal reaches the service's side and nothing starts
  it("refuses a program its configuration does not list, a reserved variable and a relative folder", async () => {
    const running = await launcher();
    const unlisted = launch(running.socket, { program: "/bin/cat", args: [] });
    await expect(unlisted.started).rejects.toThrow(/only the programs its configuration lists/);
    const home = launch(running.socket, { program: STAND_IN, args: [], env: { HOME: "/root" } });
    await expect(home.started).rejects.toThrow(/only the launcher sets HOME/);
    const config = parseConfig({ socket: "/s", homes: "/h", programs: [STAND_IN] });
    expect(checkLaunch(config, { program: STAND_IN, args: [], cwd: "relative", env: {}, home: "private" })).toMatchObject({ ok: false });
    expect(checkLaunch(config, { program: STAND_IN, args: [], cwd: "/", env: {}, home: "private", extra: true })).toMatchObject({ ok: false });
    expect(checkLaunch(config, { program: STAND_IN, args: [], cwd: "/", env: {}, home: "elsewhere" })).toMatchObject({ ok: false });
    expect(running.log.filter((record) => record["event"] === "started")).toEqual([]);
  });

  // proves item 3's refusal at start (the service's side): a process the check refuses is killed before any input
  // reaches it, and the engine gets the refusal
  it("kills a process the service refuses, before any input reaches it", async () => {
    const running = await launcher();
    const file = join(mkdtempSync(join(tmpdir(), "juno-record-")), "input.txt");
    cleanups.push(() => rmSync(join(file, ".."), { recursive: true, force: true }));
    const refused = launch(running.socket, { program: STAND_IN, args: ["record", file] }, () => "the engine's process runs as the service's account (uid 1000), so it is refused (R2)");
    const end = exited(refused);
    refused.stdin.write("input that must never arrive\n");
    await expect(refused.started).rejects.toThrow(IsolationError);
    expect((await end).code).toBe(1);
    await running.logged("exited");
    expect(existsSync(file) ? readFileSync(file, "utf8") : "").toBe("");
  });

  // proves the one judgement (D-413): a process serves as an engine only when every uid it holds is the agent
  // account's, and that account is neither the service's nor root
  it("judges a process by every uid it holds", () => {
    expect(isolationRefusal([1001, 1001, 1001, 1001], 1001, 1000)).toBeNull();
    expect(isolationRefusal([1000, 1000, 1000, 1000], 1001, 1000)).toMatch(/service's account/);
    expect(isolationRefusal([1001, 1000, 1001, 1001], 1001, 1000)).toMatch(/service's account/);
    expect(isolationRefusal([1002, 1002, 1002, 1002], 1001, 1000)).toMatch(/not the agent account/);
    expect(isolationRefusal(null, 1001, 1000)).toMatch(/could not be found/);
    expect(isolationRefusal([1000], 1000, 1000)).toMatch(/service's own account/);
    expect(isolationRefusal([0], 0, 1000)).toMatch(/root/);
    expect(processUids(process.pid)).toEqual(Array.from({ length: 4 }, () => process.getuid?.()));
    expect(processUids(0x7fffffff)).toBeNull();
    const own = process.getuid?.() ?? 0;
    expect(() => agentAccountLauncher({ socket: "/nonexistent.sock", account: own })).toThrow(IsolationError);
  });

  // proves the launcher's own check of the service's side: a launcher running as the service's own account is found
  // out by the real client, which kills its process and refuses the engine
  it("is refused by the real client when it runs as the service's own account", async () => {
    const running = await launcher();
    // The suite's account stands for the service's; the client is told the agent account is another.
    const own = process.getuid?.() ?? 0;
    const agent = own === 4242 ? 4243 : 4242;
    const client = agentAccountLauncher({ socket: running.socket, account: agent });
    const started = client.launch({ program: STAND_IN, args: [], cwd: tmpdir(), env: {}, home: "private" });
    await expect(started.started).rejects.toThrow(/service's account/);
    await running.logged("exited");
  });

  // proves the frames: one type byte, a length, the payload; a frame larger than the limit ends the reading
  it("frames bytes both ways, and refuses an oversized frame", () => {
    const reader = new FrameReader();
    const bytes = Buffer.concat([frame(FRAME.output, "ab"), frame(FRAME.exit, '{"code":0}')]);
    expect(reader.push(bytes.subarray(0, 4))).toEqual([]);
    expect(reader.push(bytes.subarray(4)).map((item) => [item.type, item.payload.toString()])).toEqual([["O", "ab"], ["X", '{"code":0}']]);
    const huge = Buffer.alloc(5);
    huge.write("O", 0, "latin1");
    huge.writeUInt32BE(MAX_FRAME + 1, 1);
    expect(() => new FrameReader().push(huge)).toThrow(RangeError);
  });

  // proves the launch's mark: every process carrying it in its environment is found, so a kill reaches what the
  // program started as well
  it("finds every process of a launch by its mark", async () => {
    const mark = `test${String(process.pid)}`;
    const child = execFile(process.execPath, [STAND_IN], { env: { ...process.env, JUNO_LAUNCH: mark } });
    const ready = new Promise<void>((resolve) => child.stdout?.once("data", () => resolve()));
    await ready;
    expect(markedProcesses(mark)).toEqual([child.pid]);
    const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.stdin?.end();
    await gone;
  });

  // proves the configuration's own guard: the file must be root's and writable by nobody else
  it("refuses a configuration file that is not root's, or that others may write", () => {
    const dir = mkdtempSync(join(tmpdir(), "juno-launcher-config-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "launcher.json");
    writeFileSync(path, JSON.stringify({ socket: "/s", homes: "/h", programs: [STAND_IN] }), { mode: 0o644 });
    if (process.getuid?.() !== 0) expect(() => readConfigFile(path)).toThrow(/root's/);
    else {
      expect(readConfigFile(path).programs).toEqual([STAND_IN]);
      chmodSync(path, 0o666);
      expect(() => readConfigFile(path)).toThrow(/root's, writable by nobody else/);
    }
  });
});

describe("D-669: what of a launch may still be alive", () => {
  type Program = { readonly pid: number; readonly uid?: number; readonly start: number | null; readonly environ: string | null; readonly state?: string; readonly threads?: number };
  /** A /proc of these processes. `start` null: its stat cannot be read; `environ` null: hidden. */
  function proc(...programs: Program[]): string {
    const dir = mkdtempSync(join(tmpdir(), "juno-proc-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    for (const { pid, uid = 700, start, environ, state = "S (sleeping)", threads = 1 } of programs) {
      const at = join(dir, String(pid));
      mkdirSync(at);
      writeFileSync(join(at, "status"), `Name:\tx\nState:\t${state}\nUid:\t${[uid, uid, uid, uid].join("\t")}\nThreads:\t${String(threads)}\n`);
      // A program's name may hold anything, a closing parenthesis and digits included.
      if (start !== null) writeFileSync(join(at, "stat"), `${String(pid)} (a) 1 2 (b) S ${Array.from({ length: 18 }, () => "0").join(" ")} ${String(start)} 0 0\n`);
      if (environ !== null) writeFileSync(join(at, "environ"), environ);
    }
    writeFileSync(join(dir, "stat"), "cpu  1 2 3\nprocesses 4000\nprocs_running 1\n");
    return dir;
  }
  const alive = (...programs: Program[]): number[] | null => mayBeAlive("mine", 100, new Set(["mine", "other"]), 700, proc(...programs));

  // proves D-669's "never before": a program with the launch's mark counts, and so does one that cleared or hid its mark,
  // or carries that of a launch no longer watched, when it started no earlier than the launch
  it("counts every program that may be the launch's", () => {
    expect(alive(
      { pid: 1, start: 50, environ: "A=1\0JUNO_LAUNCH=mine\0" },
      { pid: 2, start: 100, environ: "" },
      { pid: 3, start: 101, environ: null },
      { pid: 4, start: 102, environ: "JUNO_LAUNCH=ended\0" },
      { pid: 5, start: null, environ: "" },
      { pid: 6, start: 103, environ: "", state: "Z (zombie)", threads: 2 },
    )?.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  // proves D-669's "once that call can no longer": what cannot be the launch's, or has ended, holds nothing back
  it("does not count another account's, an older, another live launch's, or an ended program", () => {
    expect(alive(
      { pid: 1, uid: 800, start: 200, environ: "JUNO_LAUNCH=mine\0" },
      { pid: 2, start: 99, environ: "" },
      { pid: 3, start: 200, environ: "JUNO_LAUNCH=other\0" },
      { pid: 4, start: 200, environ: "", state: "Z (zombie)" },
    )).toEqual([]);
  });

  // proves D-669's "never before" (PR #136 review round 1, B1): a program that starts another and ends while it is looked
  // for, however often, is not taken for nobody
  it.each(["vanished", "waiting to be collected"])("finds a program that hands itself on during the look, its last one %s", (ended) => {
    const dir = proc({ pid: 1, start: 200, environ: "JUNO_LAUNCH=mine\0" });
    let pid = 1;
    const handedOn = (upTo: number) => (): string[] => {
      const listed = readdirSync(dir);
      if (pid < upTo) {
        // The listed one starts the next, and ends, before anyone looks at it.
        cpSync(join(dir, String(pid)), join(dir, String(pid + 1)), { recursive: true });
        if (ended === "vanished") rmSync(join(dir, String(pid)), { recursive: true });
        else writeFileSync(join(dir, String(pid), "status"), "Name:\tx\nState:\tZ (zombie)\nUid:\t700\t700\t700\t700\nThreads:\t1\n");
        pid += 1;
      }
      return listed;
    };
    expect(mayBeAlive("mine", 100, new Set(["mine"]), 700, dir, handedOn(4))).toEqual([4]);
    // One that is never caught leaves the question open, which is not "nobody" either.
    expect(mayBeAlive("mine", 100, new Set(["mine"]), 700, dir, handedOn(Number.MAX_SAFE_INTEGER))).toBeNull();
  });

  // proves the same when process numbers run out and are used again at once (review round 2, B1): a number looked at
  // before says nothing of the process that has it now
  it("looks at a process whose number another had during the same look", () => {
    const dir = proc({ pid: 1, start: 200, environ: "", state: "Z (zombie)" }, { pid: 2, start: 200, environ: "" });
    let readings = 0;
    expect(mayBeAlive("mine", 100, new Set(["mine"]), 700, dir, () => {
      readings += 1;
      // Number 1 is judged as ended first; then it is collected, and the program lives on under the same number.
      if (readings === 1) return ["1"];
      if (readings === 2) {
        renameSync(join(dir, "1"), join(dir, "collected"));
        renameSync(join(dir, "2"), join(dir, "1"));
      }
      return ["1"];
    })).toEqual([1]);
  });

  // proves the same for a list the system reads from the lowest number up (review round 3, B1): a program that started its
  // next one under a number already read, and ended before its own was, is in neither place
  it("does not trust a list during whose reading a process was started", () => {
    const dir = proc({ pid: 7, uid: 800, start: 50, environ: "" }, { pid: 3, start: 200, environ: "" });
    let count = 4000;
    let readings = 0;
    const list = (): string[] => {
      readings += 1;
      if (readings > 2) return ["3", "7"];
      count += 1;
      return ["7"];
    };
    expect(mayBeAlive("mine", 100, new Set(["mine"]), 700, dir, list, () => count)).toEqual([3]);
    // While something is started at every reading, or the system does not count, the question stays open.
    expect(mayBeAlive("mine", 100, new Set(["mine"]), 700, dir, () => ["7"], () => (count += 1))).toBeNull();
    expect(mayBeAlive("mine", 100, new Set(["mine"]), 700, dir, () => ["7"], () => null)).toBeNull();
  });

  // proves other accounts' programs, which come and go all the time, hold nothing back
  it("looks past another account's programs that start meanwhile", () => {
    const dir = proc({ pid: 1, uid: 800, start: 200, environ: "" });
    let pid = 1;
    expect(mayBeAlive("mine", 100, new Set(["mine"]), 700, dir, () => {
      const listed = readdirSync(dir);
      if (pid < 5) cpSync(join(dir, "1"), join(dir, String((pid += 1))), { recursive: true });
      return listed;
    })).toEqual([]);
  });

  // proves it fails closed: a system that cannot be looked at answers nothing, never "nobody"
  it("answers null when it cannot look", () => {
    expect(mayBeAlive("mine", 100, new Set(), 700, "/nonexistent")).toBeNull();
  });
});

describe("D-669: the service's side learns that nothing of a launch is alive", () => {
  /** A launcher's side of one connection, which says only what the test has it say. */
  async function said(): Promise<{ readonly launched: LaunchedProcess; readonly say: (type: string, payload?: unknown) => void; readonly end: () => void; readonly gone: () => boolean }> {
    const dir = mkdtempSync(join(tmpdir(), "juno-said-"));
    const server = createServer();
    cleanups.push(launcherCloser(server), () => rmSync(dir, { recursive: true, force: true }));
    await new Promise<void>((resolve) => server.listen(join(dir, "s.sock"), resolve));
    const accepted = new Promise<ReturnType<typeof connect>>((resolve) => server.once("connection", resolve));
    const launched = launch(join(dir, "s.sock"), { program: STAND_IN, args: [] });
    const socket = await accepted;
    let gone = false;
    void launched.gone.then(() => (gone = true));
    return { launched, say: (type, payload) => socket.write(frame(type, payload === undefined ? undefined : JSON.stringify(payload))), end: () => socket.destroy(), gone: () => gone };
  }

  // proves D-669: a program's exit is not yet the end of what it started; the launcher's word is
  it("is told after the exit, by the launcher's word alone", async () => {
    const { launched, say, gone } = await said();
    say(FRAME.started, { pid: 4242, uid: 700 });
    await launched.started;
    const end = exited(launched);
    say(FRAME.exit, { code: 0, signal: null });
    await end;
    expect(gone()).toBe(false);
    say(FRAME.gone);
    await launched.gone;
  });

  // proves D-669: a launch refused before it started anything left nothing
  it("holds a refused launch to be gone", async () => {
    const { launched, say } = await said();
    say(FRAME.refused, { reason: "not listed" });
    await expect(launched.started).rejects.toThrow(/not listed/);
    await launched.gone;
  });

  // proves it fails closed: a launcher lost says nothing, so nothing is taken to be gone
  it("never holds a launch to be gone when the launcher is lost", async () => {
    const { launched, say, end, gone } = await said();
    say(FRAME.started, { pid: 4242, uid: 700 });
    await launched.started;
    const ended = exited(launched);
    launched.once("error", () => undefined);
    end();
    await ended;
    expect(gone()).toBe(false);
  });
});

describe("D-511 with D-073: the launcher's connections", () => {
  // proves D-073's one-host rule for the launcher (plain JavaScript, outside the guard's TypeScript scan): it listens
  // on its Unix socket path only and opens no network connection; its only program start is execFile with the
  // request's program and argument array
  it("serves its Unix socket only, and starts programs only with execFile", () => {
    const source = readFileSync(new URL("../src/linux/agent-launcher.mjs", import.meta.url), "utf8");
    expect(source.match(/\.listen\([^,)]*/g)).toEqual([".listen(config.socket"]);
    expect(source).not.toMatch(/\bfetch\(|node:https?\b|node:tls\b|node:dgram\b|WebSocket|\bconnect\(|\b(port|host|hostname)\s*:|\bimport\(/);
    expect(source.match(/from "node:child_process"/g)).toHaveLength(1);
    expect(source).toContain('import { execFile } from "node:child_process";');
    expect(source.match(/\bexecFile\([^,]*, [^,]*/g)).toEqual(["execFile(launch.program, launch.args"]);
  });
});
