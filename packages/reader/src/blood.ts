import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import type { EffectiveParameters } from "../../config/src/index.js";
import { type AgentLauncher, type AgentProcess, Door, type DoorOptions } from "../../engine/src/index.js";
import type { EngineBoxes } from "../../mediated/src/index.js";
import { partFile, partTarget, temporaryFolder } from "../../platform/src/index.js";
import { type Asked, DriverFailed, type Format, type Got, type PageDriver } from "./driver.js";
import { READER_OTHER_SITES } from "./parameters.js";

/**
 * Blood Browser (github.com/context-dot-dev/blood-browser, MIT, one program, no audit) as the page reader's driver
 * (D-798). Brought by JUNO at one version whose file is checked against its sum. It runs in a box of its own: an empty
 * folder, no project, no key, no cookie kept, and no network but JUNO's way out, which reaches public hosts over TLS
 * and nothing else. It says who it is.
 */
export const BLOOD_PINNED = JSON.parse(readFileSync(new URL("../pinned.json", import.meta.url), "utf8")) as { readonly version: string; readonly programs: Readonly<Record<string, string>> };

/** The program for this kind of computer, where this copy of JUNO has it. */
export function bloodProgram(target = partTarget(), parts = fileURLToPath(new URL("../parts/node_modules/", import.meta.url))): { readonly path: string; readonly sha256: string } | null {
  const sha256 = BLOOD_PINNED.programs[target];
  const path = join(parts, "@context-dot-dev", `blood-browser-${target}`, "bin", partFile("blood-browser", target));
  return sha256 === undefined || !existsSync(path) ? null : { path, sha256 };
}

const COMMANDS: Readonly<Record<Format, readonly string[]>> = { markdown: ["markdown"], text: ["text"], html: ["html"], links: ["links"], data: ["extract"], screenshot: ["screenshot", "--full-page"], pdf: ["pdf"] };

/** THE words the program is started with (D-413). The address is after every flag's value and begins with `https://`. */
export function bloodWords(asked: Pick<Asked, "url" | "format" | "spec" | "seconds">, more: readonly string[] = []): string[] {
  return [...(COMMANDS[asked.format] as string[]), "--json", "--proxy", "JUNO_ADDRESS", "--user-agent", `JUNO-reader (blood-browser/${BLOOD_PINNED.version})`, "--timeout", String(asked.seconds * 1000), ...(asked.spec === undefined ? [] : ["--spec", asked.spec]), ...more, asked.url];
}

const Answer = z.object({ url: z.string(), status: z.number().default(0), content: z.string().optional(), data: z.unknown().optional(), base64: z.string().optional() });
const Refused = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
const Links = z.array(z.object({ url: z.string(), text: z.string().default("") }));

/** What the program said, as the reader takes it. */
export function bloodGot(format: Format, stdout: string): Got {
  let said: unknown;
  try {
    said = JSON.parse(stdout);
  } catch {
    throw new DriverFailed("the page reader gave no answer JUNO can read");
  }
  const refused = Refused.safeParse(said);
  if (refused.success) throw new DriverFailed(refused.data.error.message);
  const answer = Answer.safeParse(said);
  if (!answer.success) throw new DriverFailed("the page reader gave no answer JUNO can read");
  const { url, status, content, data, base64 } = answer.data;
  if (format === "screenshot" || format === "pdf") {
    if (base64 === undefined) throw new DriverFailed("the page reader made no file");
    return { url, status, text: "", file: Buffer.from(base64, "base64") };
  }
  if (format === "links") return { url, status, text: (Links.safeParse(data).data ?? []).map((link) => `- [${link.text.replaceAll(/\s+/g, " ").trim()}](${link.url})`).join("\n") };
  return { url, status, text: format === "data" ? JSON.stringify(data, null, 2) : (content ?? "") };
}

export type BloodOptions = {
  readonly launcher: AgentLauncher;
  readonly boxes: EngineBoxes | undefined;
  readonly parameters: EffectiveParameters;
  /** Tests stand in; else this computer's own program, and JUNO's way out to public hosts. */
  readonly program?: { readonly path: string; readonly sha256: string } | null;
  readonly door?: Partial<DoorOptions>;
  /** Tests stand in: flags added before the address. */
  readonly more?: readonly string[];
};

/** How long the program has, beyond its own time limit, to end by itself. */
const GRACE_MS = 5000;

async function sumOf(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

/** Why this computer cannot run it, known without starting it: a key of the reader's words, or null. */
export function bloodMissing(options: Pick<BloodOptions, "launcher" | "boxes" | "program">): "no_part" | "no_box" | null {
  if ((options.program === undefined ? bloodProgram() : options.program) === null) return "no_part";
  return options.boxes === undefined || !options.launcher.boxed || options.launcher.holds !== true ? "no_box" : null;
}

export function bloodDriver(options: BloodOptions, unavailable: string | null, say: (key: "wrong_sum" | "does_not_run" | "timed_out" | "too_large", values?: Readonly<Record<string, string | number>>) => string): PageDriver {
  const program = options.program === undefined ? bloodProgram() : options.program;
  let checked: Promise<void> | null = null;

  /** One run of the program in a box of its own, which is gone when it answers. */
  async function run(words: readonly string[], url: string | null, limits: { readonly seconds: number; readonly bytes: number; readonly signal: AbortSignal }): Promise<string> {
    const { launcher, boxes, parameters } = options;
    if (program === null || boxes === undefined) throw new DriverFailed("it is not here");
    const scratch = mkdtempSync(join(temporaryFolder(), "juno-reader-"));
    const box = await boxes(scratch);
    const host = url === null ? null : new URL(url).hostname;
    const door = new Door({ ...(host === null ? {} : parameters.read(READER_OTHER_SITES) ? { anyPublic: true } : { hosts: [host], publicOnly: true }), ...options.door });
    let child: AgentProcess | null = null;
    let why: string | null = null;
    const end = (reason: string): void => {
      why ??= reason;
      void child?.kill("SIGKILL");
    };
    const stopped = (): void => end("stopped");
    const timer = setTimeout(() => end(say("timed_out", { seconds: limits.seconds })), limits.seconds * 1000 + GRACE_MS);
    try {
      child = launcher.launch({ program: program.path, args: [...words], cwd: scratch, env: {}, home: "private", confines: box.confines({ read: [program.path], keep: [], address: () => door.open() }) });
      limits.signal.addEventListener("abort", stopped, { once: true });
      const pieces: Buffer[] = [];
      let length = 0;
      let complained = "";
      // Base64 of a file is a third longer than the file.
      const most = Math.ceil(limits.bytes * 1.4);
      child.stdout.on("data", (piece: Buffer) => {
        length += piece.length;
        if (length > most) end(say("too_large", { most: limits.bytes }));
        else pieces.push(piece);
      });
      child.stderr?.on("data", (piece: Buffer) => (complained = `${complained}${piece.toString("utf8")}`.slice(-2000)));
      child.stdin.on("error", () => undefined);
      child.stdin.end();
      const heard = [child.stdout, child.stderr].map((from) => (from === undefined || from === null ? undefined : new Promise<void>((resolve) => from.once("close", () => resolve()).once("end", () => resolve()))));
      const code = await new Promise<number | null>((resolve, reject) => {
        child?.once("exit", (exit) => resolve(exit));
        child?.started.catch(reject);
      });
      await child.gone;
      await Promise.all(heard);
      if (why !== null) throw new DriverFailed(why);
      const out = Buffer.concat(pieces).toString("utf8");
      if (code !== 0 && !out.startsWith("{\"error\"")) throw new DriverFailed(complained.trim().split("\n").at(-1) || `it ended with ${String(code)}`);
      return out;
    } finally {
      clearTimeout(timer);
      limits.signal.removeEventListener("abort", stopped);
      door.close();
      box.remove();
      rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  /** Before the first page: the file is the one JUNO names, and it starts in the box of this computer. */
  async function trial(limits: { readonly seconds: number; readonly bytes: number; readonly signal: AbortSignal }): Promise<void> {
    if (program === null) throw new DriverFailed("it is not here");
    if ((await sumOf(program.path)) !== program.sha256) throw new DriverFailed(say("wrong_sum"));
    await run(["text", "--html", "<p>juno</p>", "--json"], null, limits).catch((error: unknown) => {
      throw new DriverFailed(say("does_not_run", { why: error instanceof Error ? error.message : String(error) }));
    });
  }

  return {
    unavailable,
    async read(asked) {
      checked ??= trial(asked).catch((error: unknown) => {
        // A stopped call says nothing about this computer; anything else is tried again with the next page too.
        checked = null;
        throw error;
      });
      await checked;
      return bloodGot(asked.format, await run(bloodWords(asked, options.more), asked.url, asked));
    },
  };
}
