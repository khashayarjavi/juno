import { execFile } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, watch, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { expect } from "vitest";
import type { EngineHostContext, EngineHostModule } from "../../mediated/src/index.js";
import type { ServiceClient } from "../../service/src/index.js";
import { type AcceptanceEngine, type AcceptanceStep, ok, signProject } from "./acceptance.js";
import { HostingWorld } from "./engine-hosting.js";

/**
 * The director's ruling after 2.9 (D-669): a session he stops lets go of its project once nothing its calls started is
 * alive, and never before. On a real program, with two sessions of it (two AIs) in one project; only the model is
 * scripted (D-002). Nothing waits on a clock (D-465): the command says it runs, and that it is gone, through FIFOs the
 * system closes with their last holder.
 *   1. while a command runs, another AI's edit is denied; he stops the session; once the command is gone, the edit works;
 *   2. the same, and the command left a program running that carries no mark of JUNO's: the other AI's edit is still
 *      denied after the stop, and works once that program has ended;
 *   3. the same with a program that never stays the same process: it starts itself again and ends, all the time (PR #136
 *      review round 1, B1);
 *   4. he stops the session while the kernel judges its edit: the edit never runs, and the other AI's works.
 * Where the operating system's own sandbox holds the program (level Strong), nothing a command left outlives the stop:
 * 2 is then that the program left is gone once the session lets go, and the other AI's edit works at once. One that
 * hands itself on (3) is ended there too, which the sandbox's own conformance suite proves (packages/platform).
 */

/** The project's test command. It holds `main` open while it lives, and waits for ever. */
const COMMAND = `import { openSync, readFileSync, writeSync } from "node:fs";
writeSync(openSync("main", "w"), "up");
readFileSync("never");
`;
/** What the command below leaves running: it says its process id, and waits for `gate`. */
const LEFT = `import { openSync, readFileSync, writeSync } from "node:fs";
writeSync(openSync("left", "w"), String(process.pid));
readFileSync("gate");
`;
/**
 * The same, having first left a program running that nothing ties to it: with an empty environment, in a session of its
 * own, its parent gone (OpenCode 2.5.1 stops every program of a command's process group itself).
 */
const LEAVES_ONE = `import { execFile } from "node:child_process";
import { openSync, readFileSync, writeSync } from "node:fs";
execFile("/usr/bin/setsid", ["--fork", process.execPath, "left.mjs"], { env: {} });
writeSync(openSync("main", "w"), "up");
readFileSync("never");
`;

/** A program that hands itself on to a new process, about every millisecond, until the file `end` is there; each holds `left` open. */
const HANDS_ON = `exec 3>left
echo up >&3
f() { [ -e end ] || f & }
f
`;
const LEAVES_A_CHAIN = LEAVES_ONE.replace('process.execPath, "left.mjs"', '"/bin/bash", "chain.sh"');

/** The same in the sandbox, which has no FIFOs on Windows: each says its process id in a file, whole, and waits for ever. */
const SAYS = (name: string): string => `import { renameSync, writeFileSync } from "node:fs";
writeFileSync("${name}.new", String(process.pid));
renameSync("${name}.new", "${name}");
`;
const WAITS = "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);\n";
const LEAVES_ONE_IN_A_BOX = `import { spawn } from "node:child_process";
spawn(process.execPath, ["left.mjs"], { detached: true, stdio: "ignore" }).unref();
`;

/**
 * The process a program in the sandbox calls `id`, as this machine numbers it. Linux's sandbox counts its processes anew:
 * the system says both numbers of each, the sandbox's own last. A program already gone keeps the number it said.
 */
function numbered(id: number): number {
  if (process.platform !== "linux") return id;
  for (const entry of readdirSync("/proc").filter((name) => /^[0-9]+$/.test(name))) {
    let numbers: string[];
    try {
      numbers = /^NSpid:\s+(.*)$/m.exec(readFileSync(`/proc/${entry}/status`, "utf8"))?.[1]?.split(/\s+/) ?? [];
      if (numbers.length > 1 && numbers.at(-1) === String(id) && /\0(?:hold|left)\.mjs\0/.test(readFileSync(`/proc/${entry}/cmdline`, "utf8"))) return Number(entry);
    } catch {
      // It ended while it was looked at.
    }
  }
  return id;
}

/** What a program in the sandbox said in its file, once it is there. */
function said(folder: string, name: string): Promise<number> {
  return new Promise((resolve) => {
    const look = (): void => {
      if (!existsSync(join(folder, name))) return;
      looking.close();
      resolve(numbered(Number(readFileSync(join(folder, name), "utf8"))));
    };
    const looking = watch(folder, look);
    look();
  });
}

/** Whether a process is alive. One that has ended may still wait to be collected (state Z): it is not. */
async function alive(id: number): Promise<boolean> {
  if (process.platform === "win32") {
    try {
      return process.kill(id, 0);
    } catch (error: unknown) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  }
  const { stdout } = await promisify(execFile)("/bin/ps", ["-o", "stat=", "-p", String(id)]).catch(() => ({ stdout: "" }));
  return /^[^ZX\s]/.test(stdout.trim());
}

/** The other end of a FIFO a program holds: `up` once it wrote, and what; `gone` once nobody holds it. */
function holder(path: string): { readonly up: Promise<string>; readonly gone: Promise<void> } {
  const stream = createReadStream(path);
  return { up: new Promise((resolve) => stream.once("data", (said) => resolve(String(said)))), gone: new Promise((resolve) => stream.once("end", () => resolve())) };
}

export async function runStopAcceptance(engine: AcceptanceEngine): Promise<void> {
  const world = new HostingWorld();
  try {
    const project = join(world.dir, "work", "app");
    mkdirSync(project, { recursive: true });
    const notes = join(project, "notes.txt");
    writeFileSync(notes, "zero\n");
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "app", private: true, scripts: { test: "node hold.mjs" } }));
    const boxed = HostingWorld.box !== null;
    writeFileSync(join(project, "hold.mjs"), boxed ? `${SAYS("main")}${WAITS}` : COMMAND);
    if (!boxed) for (const name of ["main", "left", "gate", "never"]) await promisify(execFile)("/usr/bin/mkfifo", [join(project, name)]);
    const models = join(world.dir, "etc", "models.jsonc");
    writeFileSync(models, JSON.stringify({ schema: 1, models: engine.catalogue }));

    const read: AcceptanceStep = { kind: "read", path: notes };
    const command: AcceptanceStep = { kind: "command", command: "npm test" };
    const done: AcceptanceStep = { kind: "answer", text: "Done." };
    const edit = (from: string, to: string): AcceptanceStep => ({ kind: "edit", path: notes, from, to });
    const module = engine.module([
      ...[command, read, edit("zero", "one"), done, read, edit("zero", "one"), done],
      ...(boxed
        ? [command, read, edit("one", "three"), done]
        : [...[command, read, edit("one", "two"), done, read, edit("one", "two"), done], ...[command, read, edit("two", "three"), done, read, edit("two", "three"), done]]),
      // The stopped program may ask its model once more, told of the denial, before it ends (Claude Code does, OpenCode not).
      ...[read, edit("three", "never"), done, read, edit("three", "four"), done],
    ], () => undefined);

    // The kernel's journal says when a session's locks were released; and a test may act while the kernel judges.
    const releases: { readonly record: string; readonly why: unknown }[] = [];
    const waiting = new Set<() => void>();
    let judged: ((input: { readonly session_id: string; readonly tool_name: string }) => Promise<void>) | null = null;
    const watched = (kernel: EngineHostContext["kernel"]): EngineHostContext["kernel"] =>
      new Proxy(kernel, {
        get: (target, name) => {
          const value: unknown = Reflect.get(target, name, target);
          if (name === "preToolUse")
            return async (input: Parameters<typeof target.preToolUse>[0]) => {
              const decision = await target.preToolUse(input);
              await judged?.(input as { session_id: string; tool_name: string });
              return decision;
            };
          return typeof value === "function" ? (value.bind(target) as unknown) : value;
        },
      });
    const hosting: EngineHostModule = {
      ...module,
      hostEngine: (context) => {
        context.journal.observeEntries((entry, bytes) => {
          if (entry.kind !== "note") return;
          const note = JSON.parse(new TextDecoder().decode(bytes)) as { type?: string; session_ended?: unknown };
          if (note.type !== "locks_released") return;
          releases.push({ record: entry.task_id, why: note.session_ended });
          for (const look of waiting) look();
        });
        return module.hostEngine({ ...context, kernel: watched(context.kernel) });
      },
    };
    const released = (session: string): Promise<void> =>
      new Promise((resolve) => {
        const look = (): void => {
          if (!releases.some(({ record, why }) => record.includes(session) && why === "calls_gone")) return;
          waiting.delete(look);
          resolve();
        };
        waiting.add(look);
        look();
      });

    const session = async (client: ServiceClient): Promise<string> => (await ok<{ id: string }>(client, "sessions.create", { project: "app", engine: engine.name, model: engine.model })).id;
    const send = (client: ServiceClient, id: string): Promise<{ state: string }> => ok(client, "sessions.send", { session: id, text: "Go on." });
    const now = (): string => readFileSync(notes, "utf8").trim();

    expect(await world.serving(world.enginesFile({ [engine.name]: engine.settings }), async (client) => {
      await signProject(client, { name: "app", path: project, trust: "build" });
      const other = await session(client);

      // 1. Stopped while its command runs.
      const main = boxed ? null : holder(join(project, "main"));
      const running = boxed ? said(project, "main") : null;
      const first = await session(client);
      const firstRun = send(client, first);
      await main?.up;
      const pid = await running;
      if (pid !== null) expect(await alive(pid), "the command, while it runs").toBe(true);
      expect(await send(client, other)).toMatchObject({ state: "ended" });
      expect(now(), "another AI's edit, while the command runs").toBe("zero");
      expect(releases.filter(({ record }) => record.includes(first))).toEqual([]);
      await ok(client, "sessions.stop", { session: first });
      expect(await firstRun).toMatchObject({ state: "stopped" });
      await main?.gone;
      await released(first);
      if (pid !== null) expect(await alive(pid), "the command, once the session let go").toBe(false);
      expect(await send(client, other)).toMatchObject({ state: "ended" });
      expect(now(), "another AI's edit, once the stopped command is gone").toBe("one");

      // 2 and 3, where the sandbox ends with the stop.
      const inABox = async (): Promise<void> => {
        rmSync(join(project, "main"));
        writeFileSync(join(project, "hold.mjs"), `${LEAVES_ONE_IN_A_BOX}${SAYS("main")}${WAITS}`);
        writeFileSync(join(project, "left.mjs"), `${SAYS("left")}${WAITS}`);
        const both = [said(project, "main"), said(project, "left")];
        const second = await session(client);
        const secondRun = send(client, second);
        const programs = await Promise.all(both);
        expect(await Promise.all(programs.map(alive)), "the command and what it left").toEqual([true, true]);
        await ok(client, "sessions.stop", { session: second });
        expect(await secondRun).toMatchObject({ state: "stopped" });
        await released(second);
        expect(await Promise.all(programs.map(alive)), "the command and what it left, once the session let go").toEqual([false, false]);
        expect(await send(client, other)).toMatchObject({ state: "ended" });
        expect(now(), "another AI's edit, after that").toBe("three");
      };
      const onTheAccounts = async (): Promise<void> => {
        // 2. Stopped, and a program its command started lives on.
        writeFileSync(join(project, "hold.mjs"), LEAVES_ONE);
        writeFileSync(join(project, "left.mjs"), LEFT);
        const [again, left] = [holder(join(project, "main")), holder(join(project, "left"))];
        const second = await session(client);
        const secondRun = send(client, second);
        const [leftover] = await Promise.all([left.up, again.up]);
        await ok(client, "sessions.stop", { session: second });
        expect(await secondRun).toMatchObject({ state: "stopped" });
        await again.gone;
        // One that has ended may still wait to be collected (state Z): it is not alive.
        const lives = (): boolean => /^State:\s+[^ZX]/m.test(readFileSync(join("/proc", leftover, "status"), "utf8"));
        expect(lives(), "the program the stopped command left").toBe(true);
        expect(await send(client, other)).toMatchObject({ state: "ended" });
        expect(lives(), "the program the stopped command left, after that").toBe(true);
        expect(now(), "another AI's edit, while a program of the stopped command lives").toBe("one");
        expect(releases.filter(({ record }) => record.includes(second))).toEqual([]);
        await writeFile(join(project, "gate"), "end");
        await left.gone;
        await released(second);
        expect(await send(client, other)).toMatchObject({ state: "ended" });
        expect(now(), "another AI's edit, once that program has ended").toBe("two");

        // 3. Stopped, and a program its command started lives on, in one new process after another.
        writeFileSync(join(project, "hold.mjs"), LEAVES_A_CHAIN);
        writeFileSync(join(project, "chain.sh"), HANDS_ON);
        const [last, chain] = [holder(join(project, "main")), holder(join(project, "left"))];
        let ended = false;
        void chain.gone.then(() => (ended = true));
        const third = await session(client);
        const thirdRun = send(client, third);
        await Promise.all([chain.up, last.up]);
        await ok(client, "sessions.stop", { session: third });
        expect(await thirdRun).toMatchObject({ state: "stopped" });
        await last.gone;
        expect(await send(client, other)).toMatchObject({ state: "ended" });
        expect(ended, "the program that hands itself on has ended").toBe(false);
        expect(now(), "another AI's edit, while a program hands itself on").toBe("two");
        expect(releases.filter(({ record }) => record.includes(third))).toEqual([]);
        writeFileSync(join(project, "end"), "");
        await chain.gone;
        await released(third);
        expect(await send(client, other)).toMatchObject({ state: "ended" });
        expect(now(), "another AI's edit, once that program has ended").toBe("three");
      };
      await (boxed ? inABox() : onTheAccounts());

      // 4. Stopped while the kernel judges.
      const fourth = await session(client);
      judged = async ({ session_id, tool_name }) => {
        if (tool_name !== "Edit" || !session_id.startsWith(fourth)) return;
        judged = null;
        await ok(client, "sessions.stop", { session: fourth });
      };
      expect(await send(client, fourth)).toMatchObject({ state: "stopped" });
      await released(fourth);
      expect(now(), "the edit of the session stopped while it was judged").toBe("three");
      for (let sent = 0; sent < 2; sent += 1) expect(await send(client, other)).toMatchObject({ state: "ended" });
      expect(now(), "another AI's edit, after that").toBe("four");
    }, (name) => Promise.resolve(name === engine.name ? hosting : null), ["--models", models]), world.said.join("")).toBe(0);
  } finally {
    await world.close();
  }
}
