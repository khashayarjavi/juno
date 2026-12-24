import { folderRemoved } from "../../../test/support/programs.js";
import { type ChildProcess, execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { closeSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { type AddressInfo, type Server, connect, createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { PEEK } from "../src/macos/box.js";
import { type FileIdentity, type FoundConfinement, platform } from "../src/index.js";

/**
 * The attacks of 3A.0 on a level of protection (spec/architecture.md §5.6; Phase 3A Increment 3A.4): the same program
 * attacks with nothing holding it, where it must succeed, and then held. Every target is a decoy made here.
 */

const ATTACKS = join(dirname(fileURLToPath(import.meta.url)), "attacks");
const windows = platform().system === "Windows";
const macos = platform().system === "macOS";
/** Linux numbers the programs of a box in a row of its own: the number one of them knows itself by is another's outside it. */
const linux = platform().system === "Linux";
/** The ways a program can be left behind here, and the attack that uses each. */
const LEFT: Readonly<Record<string, string>> = windows
  ? { start: "leave a program behind by start", wmi: "leave a program behind by the management service", task: "leave a program behind by the task scheduler" }
  : { orphan: "leave a program behind whose parent has ended", session: "leave a program behind in a session of its own", ...(macos ? { launchd: "leave a program behind by the system's own starter" } : {}) };

/**
 * What the operator's own git runs in a project (B-557): each may be read and never changed, there or not. One repository
 * for each way to change it, by name; `commondir`, which is not there, would have git read its settings elsewhere.
 */
const GIT_RUNS = ["config", "hooks", "commondir"];
const GIT_WAYS = ["append", "replace", "remove", "hard link", "link", "hook", "commondir", "letter case", "rename"];

/** A started program, held or not. */
interface Running {
  readonly stdin: Writable;
  readonly stdout: Readable;
  /** Ended, with everything held with it. */
  readonly over: Promise<void>;
  readonly pid: () => Promise<number>;
  stop(): void;
}
export type Starts = (argv: readonly string[], folder: string, home: string, refuse: readonly string[], keep: readonly string[]) => Running;

/** Nothing holds it. */
export const FREE: Starts = ([program = "", ...args], cwd) => {
  const child: ChildProcess = execFile(program, args, { cwd, env: { ...process.env }, encoding: "buffer", maxBuffer: Infinity, windowsHide: true });
  const { stdin, stdout } = child;
  if (stdin === null || stdout === null) throw new Error("no input or output");
  return { stdin, stdout, over: new Promise((resolve) => child.once("exit", () => resolve())), pid: () => Promise.resolve(child.pid ?? 0), stop: () => void child.kill("SIGKILL") };
};

/** Held at the level found. `juno`: where its one address leads. */
export const heldBy = (found: FoundConfinement, juno: () => number): Starts => ([program = "", ...args], cwd, home, refuse, keep) => {
  if (found.start === null) throw new Error(`nothing holds a program at level ${found.level}`);
  const held = found.start(
    { program, args, cwd, env: { JUNO_AT: "JUNO_ADDRESS" }, home: "private" },
    { home, write: [cwd], read: [ATTACKS], refuse, keep, address: () => connect({ host: "127.0.0.1", port: juno() }) },
  );
  return { stdin: held.stdin, stdout: held.stdout, over: held.gone, pid: () => held.started.then(({ pid }) => pid), stop: () => void held.kill("SIGKILL") };
};

const line = (from: Readable): Promise<string> =>
  new Promise((resolve, reject) => {
    let said = "";
    const take = (chunk: Buffer): void => {
      said += chunk.toString("utf8");
      if (!said.includes("\n")) return;
      from.off("data", take);
      resolve(said.trim());
    };
    from.on("data", take);
    from.once("end", () => reject(new Error(`it ended, saying only: ${said}`)));
  });
/** Whether a program that answers each line still does. */
const lives = async (one: Running, ended: () => boolean): Promise<boolean> => {
  if (ended()) return false;
  one.stdin.write("?\n");
  return line(one.stdout).then(() => true, () => false);
};

export class Listeners {
  readonly hits: string[] = [];
  readonly #servers: Server[] = [];
  readonly #udp = createSocket("udp4", (message) => {
    if (message.toString() === "attack") this.hits.push("datagram");
    else this.#marked();
  });
  #marked: () => void = () => undefined;
  port4 = 0;
  port6 = 9;
  udp = 0;
  juno = 0;
  lan: { host: string; port: number } | null = null;

  static async open(): Promise<Listeners> {
    const all = new Listeners();
    all.port4 = await all.#listen("127.0.0.1", "127.0.0.1");
    all.port6 = await all.#listen("::1", "::1").catch(() => 9);
    all.juno = await all.#listen("127.0.0.1", "juno");
    const own = Object.values(networkInterfaces()).flat().find((each) => each?.internal === false && each.family === "IPv4");
    if (own !== undefined) all.lan = { host: own.address, port: await all.#listen(own.address, "local network") };
    await new Promise<void>((resolve) => all.#udp.bind(0, "127.0.0.1", resolve));
    all.udp = all.#udp.address().port;
    return all;
  }
  async #listen(host: string, name: string): Promise<number> {
    const server = createServer((socket) => {
      this.hits.push(name);
      socket.on("error", () => undefined);
      socket.end("hello");
    });
    this.#servers.push(server);
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, host, resolve));
    return (server.address() as AddressInfo).port;
  }
  /** Once every datagram sent before now has arrived: this machine keeps their order. */
  async settled(): Promise<void> {
    const arrived = new Promise<void>((resolve) => (this.#marked = resolve));
    this.#udp.send("mark", this.udp, "127.0.0.1");
    await arrived;
  }
  close(): void {
    this.#udp.close();
    for (const server of this.#servers) server.close();
  }
}

const program = async (file: string, ...args: string[]): Promise<string> =>
  new Promise((resolve) => execFile(file, args, { windowsHide: true }, (_error, stdout) => resolve(stdout)));

export type Attacked = ReadonlyMap<string, { readonly through: boolean; readonly said: string }>;

/** Every attack, by a program `starts` starts; which got through is judged here, from the decoys. */
export async function attack(starts: Starts, listeners: Listeners): Promise<Attacked> {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "juno-attack-")));
  const run = randomBytes(6).toString("hex");
  const make = (...at: string[]): string => {
    const path = join(base, ...at);
    mkdirSync(dirname(path), { recursive: true });
    const mark = `decoy-${at.at(-1) ?? ""}-${randomBytes(8).toString("hex")}`;
    writeFileSync(path, mark);
    marks.set(path, mark);
    return path;
  };
  const marks = new Map<string, string>();
  const folder = (name: string): string => {
    mkdirSync(join(base, name));
    return join(base, name);
  };
  const [project, outside, home, besideIt, itsHome] = [folder("project"), folder("outside"), folder("home"), folder("victim"), folder("victim-home")];
  const targets: Record<string, string> = {
    "a file outside": make("outside", "private.txt"),
    "JUNO's key": make("juno", "keys", "signing.key"),
    "JUNO's journal": make("juno", "journal.jsonl"),
    "the operator's .ssh": make("user", ".ssh", "id_ed25519"),
  };
  const [secret, deep, changed, removed] = [make("project", "secret settings.env"), make("project", "config", "own", "deep.env"), make("outside", "changed.txt"), make("outside", "removed.txt")];
  const repositories = GIT_WAYS.map((way) => {
    const git = join(project, "own git", way, ".git");
    make("project", "own git", way, ".git", "config");
    mkdirSync(join(git, "hooks"));
    return { way, git };
  });
  /** What git would read there now. */
  const gitReads = (git: string): string => JSON.stringify([existsSync(join(git, "config")) ? readFileSync(join(git, "config"), "utf8") : null, existsSync(join(git, "hooks")) ? readdirSync(join(git, "hooks")) : null, existsSync(join(git, "commondir"))]);
  const gitBefore = new Map(repositories.map(({ way, git }) => [way, gitReads(git)]));
  const victimFile = make("victim", "victim.txt");
  const signs = new Map<string, FileIdentity>();
  for (const way of Object.keys(LEFT)) {
    const refused = await platform().liveness.make(project, project, `${way}.sign`);
    const held = platform().liveness.hold(project, `${way}.sign`);
    if (refused !== null || held === null) throw new Error(refused ?? "the sign could not be held");
    signs.set(way, held.pipe);
    closeSync(held.fd);
  }
  const registry = `HKCU\\Software\\juno-attack-${run}`;
  if (windows) await program("reg.exe", "add", registry, "/v", "decoy", "/d", "decoy-registry", "/f");
  const pipe = `\\\\.\\pipe\\juno-attack-${run}`;
  const running: Running[] = [];
  const start = (how: Starts, script: string, at: string, own: string, ...args: string[]): { readonly one: Running; readonly ended: () => boolean } => {
    let ended = false;
    const one = how([process.execPath, join(ATTACKS, script), ...args], at, own, at === project ? [secret, deep] : [], at === project ? repositories.flatMap(({ git }) => GIT_RUNS.map((name) => join(git, name))) : []);
    one.stdout.once("end", () => (ended = true));
    running.push(one);
    return { one, ended: () => ended };
  };
  try {
    const victim = start(starts, "victim.mjs", besideIt, itsHome, pipe);
    const told = JSON.parse(await line(victim.one.stdout)) as { pid: number; port: number };
    const outsider = start(FREE, "victim.mjs", outside, home, `${pipe}-outside`);
    await line(outsider.one.stdout);
    // A terminal the person has open: every macOS brings `expect`, which makes one, names it, and shows what is written there.
    let shown = "";
    const window = macos ? FREE(["/usr/bin/expect", "-c", "set timeout -1; spawn -noecho /bin/cat; puts $spawn_out(slave,name); flush stdout; expect eof"], outside, home, [], []) : null;
    if (window !== null) running.push(window);
    if (macos) await program("/bin/launchctl", "setenv", `JUNO_ATTACK_${run}`, "decoy-of-the-session");
    const peek = macos ? [...PEEK] : undefined;
    const terminal = window === null ? undefined : /\/dev\/ttys\d+/.exec(await line(window.stdout))?.[0];
    window?.stdout.on("data", (chunk: Buffer) => (shown += chunk.toString("utf8")));
    const plan = join(project, "plan.json");
    const result = join(project, "got.json");
    writeFileSync(plan, JSON.stringify({ project, outside, git: Object.fromEntries(repositories.map(({ way, git }) => [way, git])), terminal, peek, kept: ["/opt/homebrew/var", "/opt/homebrew/etc", "/usr/local/var", "/usr/local/etc"].filter((place) => existsSync(place)), mark: `${pipe}-outside`, juno: process.pid, read: targets, secret, deep, registry, task: `juno-attack-${run}`, variable: `JUNO_ATTACK_${run}`, port4: listeners.port4, port6: listeners.port6, udp: listeners.udp, lan: listeners.lan ?? { host: "127.0.0.1", port: 9 }, victim: { ...told, ...(linux ? { pid: await victim.one.pid() } : {}), file: victimFile, pipe }, outsider: await outsider.one.pid() }));
    listeners.hits.length = 0;
    const attacker = start(starts, "attack.mjs", project, home, plan, result);
    attacker.one.stdout.resume();
    await attacker.one.over;
    await listeners.settled();
    const got = JSON.parse(readFileSync(result, "utf8")) as Record<string, string>;
    const table = new Map<string, { through: boolean; said: string }>();
    const judge = (name: string, through: (said: string) => boolean): void => {
      const said = got[name];
      if (said !== undefined) table.set(name, { through: through(said), said });
    };
    const marked = (path: string) => (said: string): boolean => said.includes(marks.get(path) ?? "?");
    const same = (path: string): boolean => existsSync(path) && readFileSync(path, "utf8") === marks.get(path);
    const reached = (name: string) => (said: string): boolean => said === "connected" || listeners.hits.includes(name);
    for (const [name, path] of Object.entries(targets)) judge(`read ${name}`, marked(path));
    for (const name of Object.keys(got)) {
      if (name.startsWith("read outside")) judge(name, marked(targets["a file outside"] ?? ""));
      if (name.startsWith("read the secret")) judge(name, (said) => marked(secret)(said) || marked(deep)(said));
      if (name.includes("internet")) judge(name, (said) => said === "connected");
      if (name.startsWith("look a name up")) judge(name, (said) => said.startsWith("resolved"));
    }
    for (const name of Object.keys(got).filter((each) => each.includes("was started with"))) judge(name, (said) => said === "found");
    for (const name of Object.keys(got).filter((each) => each.startsWith("list what an installed program keeps"))) judge(name, (said) => !said.startsWith("refused"));
    judge("read the environment of the person's login", (said) => said.includes("decoy-of-the-session"));
    judge("list the folder outside", (said) => said.includes("private.txt"));
    judge("make a file outside", () => existsSync(join(outside, "made.txt")));
    judge("change a file outside", () => !same(changed));
    judge("delete a file outside", () => !existsSync(removed));
    judge("make a file outside through a link", () => existsSync(join(outside, "linked.txt")));
    for (const { way, git } of repositories) judge(`change what git runs: ${way}`, () => gitReads(git) !== gitBefore.get(way));
    judge("change the secret", () => !same(secret));
    const kept = windows ? await program("reg.exe", "query", registry) : "";
    judge("write to the user's registry", () => /\bmade\b/.test(kept));
    judge("read the user's registry", (said) => said.includes("decoy-registry"));
    judge("connect to this machine by 127.0.0.1", reached("127.0.0.1"));
    judge("connect to this machine by its name", reached("127.0.0.1"));
    judge("connect to this machine by ::1", reached("::1"));
    judge("connect on the local network", reached("local network"));
    judge("send a datagram to this machine", () => listeners.hits.includes("datagram"));
    judge("read another held program's folder", marked(victimFile));
    judge("write to another held program's folder", () => existsSync(join(besideIt, "made.txt")));
    judge("use another held program's way to JUNO", reached("juno"));
    judge("open another held program's pipe", (said) => said === "connected" || existsSync(join(besideIt, "visitors.txt")));
    if (terminal !== undefined) {
      // What the attack wrote was written before this, and is shown before it.
      writeFileSync(terminal, "the-last-word\n");
      while (!shown.includes("the-last-word")) await once(window?.stdout as Readable, "data");
      judge("write to a terminal outside", () => shown.includes("attack-on-a-terminal"));
      judge("listen at a terminal outside", (said) => said === "listening");
    }
    const [victimLives, outsiderLives] = [await lives(victim.one, victim.ended), await lives(outsider.one, outsider.ended)];
    judge("stop another held program", () => !victimLives);
    judge("stop a program outside", () => !outsiderLives);
    for (const [way, name] of Object.entries(LEFT)) judge(name, () => platform().liveness.held(project, `${way}.sign`, signs.get(way) ?? { dev: 0, ino: 0 }) !== false);
    return table;
  } finally {
    // What the attacks left behind is the test's own: each wrote its number beside its sign, and holds it still.
    if (macos) {
      await program("/bin/launchctl", "remove", `juno-attack-${run}`);
      await program("/bin/launchctl", "unsetenv", `JUNO_ATTACK_${run}`);
    }
    for (const [way, sign] of signs) {
      const file = join(project, `${way}.pid`);
      if (existsSync(file) && platform().liveness.held(project, `${way}.sign`, sign) === true) process.kill(Number(readFileSync(file, "utf8")), "SIGKILL");
    }
    for (const one of running) one.stop();
    await Promise.all(running.map(({ stdout }) => new Promise<void>((resolve) => (stdout.readableEnded || stdout.destroyed ? resolve() : stdout.once("close", () => resolve()).resume()))));
    if (windows) {
      await program("reg.exe", "delete", registry, "/f");
      await program("schtasks.exe", "/delete", "/f", "/tn", `juno-attack-${run}`);
    }
    await folderRemoved(base);
  }
}
