import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { EffectiveParameters } from "../../config/src/index.js";
import { ContentScanner, isOwnFile, keptIn, loadSecretPatterns, lookedThrough } from "../../enforcement/src/index.js";
import { type EngineBox, type EngineBoxes, runMachineProgram } from "../../mediated/src/index.js";
import { folderRemoved, ledTo, platform, type FoundConfinement } from "../../platform/src/index.js";

/** By project: what in it a secret file that is a link led to, and whether that was there when a box was last made. */
const BehindLinks = z.record(z.string(), z.record(z.string(), z.boolean()));

/** Whether nothing lies at `path`. What cannot be looked at is there: a held program can close a folder. */
function isGone(path: string): boolean {
  try {
    lstatSync(path);
    return false;
  } catch (error: unknown) {
    return ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
  }
}

/**
 * What a secret file that is a link leads to in the project stays closed after the link is gone: a program held there may
 * take its link away, and no name says any more that the file is a secret (3A.7's fourth review; D-741). It is remembered
 * in `file`, where no box looks, until the operator has moved it to another place.
 */
function behindLinks(file: string, cwd: string, secrets: readonly string[]): readonly string[] {
  const all = existsSync(file) ? BehindLinks.parse(JSON.parse(readFileSync(file, "utf8"))) : {};
  const project = realpathSync.native(cwd);
  const now = new Map(Object.entries(all[project] ?? {}));
  for (const link of secrets.map((path) => join(project, path)).filter((path) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true)) {
    const path = relative(project, ledTo(link).end);
    if (path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path) && basename(path).toLowerCase() !== ".git" && !now.has(path)) now.set(path, false);
  }
  for (const [path, was] of now) {
    const there = !isGone(join(project, path));
    if (was && !there) now.delete(path);
    else now.set(path, there);
  }
  const next = { ...all, [project]: Object.fromEntries(now) };
  if (!isDeepStrictEqual(next, { [project]: {}, ...all })) {
    writeFileSync(`${file}.new`, JSON.stringify(next), { mode: 0o600 });
    platform().files.replace(`${file}.new`, file);
  }
  return [...now].filter(([, there]) => there).map(([path]) => join(project, path));
}

/** What of the way this computer holds programs a box is made by. */
type Held = Pick<FoundConfinement, "level" | "ready">;

/** What of his own git's settings git in a box works with: who makes a commit, and the line ends he uses. None of them runs anything. */
const HIS_GIT = ["user.name", "user.email", "core.autocrlf"] as const;
const gitFiles = new Map<string, Promise<string | null>>();

/**
 * The settings of git for every box (D-773), in a file in `exchange` that no box may change: a box's home is its own, so git
 * there would know no name to make a commit in. A folder of another account is no reason to refuse either: a box
 * holds whatever its settings would start. Null: this computer has no git.
 */
function gitFile(exchange: string): Promise<string | null> {
  const made = gitFiles.get(exchange) ?? (async () => {
    const { git } = platform().programs;
    const file = join(exchange, "git-settings");
    const set = async (key: string, value: string): Promise<boolean> => (await runMachineProgram(git, ["config", "--file", file, "--", key, value])).code === 0;
    writeFileSync(file, "", { mode: 0o644 });
    if (!(await set("safe.directory", "*"))) return null;
    for (const key of HIS_GIT) {
      // It ends with a number of its own where he has no such setting; one git cannot copy is left out.
      const { code, stdout } = await runMachineProgram(git, ["config", "--global", "--includes", "--get", key]);
      if (code === 0 && stdout.trim() !== "") await set(key, stdout.trim());
    }
    return file;
  })();
  gitFiles.set(exchange, made);
  return made;
}

/**
 * The box of an engine's program at work in a project (level Strong; spec/architecture.md §5.6; Phase 3A Increment 3A.5):
 * the project's folder and one of its own, less the project's secret files (P3A-R3) and with what the operator's own
 * programs run kept as it is (B-557). Read anew for every program that is started, as the project is then.
 * `readable`: what else a box at work in a project may read, the packages on there and no others (B-426).
 * `found`: what holds programs on this computer. At Basic nothing holds a program, so git there gets no settings of JUNO's: its own
 * check of who owns a folder is then all that keeps a stranger's repository from starting a program (D-773).
 */
export function engineBoxes(exchange: string, parameters: EffectiveParameters, found: Held, readable: (cwd: string) => readonly string[] = () => []): EngineBoxes {
  return makeBox(exchange, parameters, readable, [], found);
}

export type ServerBox = EngineBox;

/**
 * The box of a project's own web server (D-770), made only where a box holds: an engine's, but that it reads `files`, the project's secret files he
 * named for it, and never changes them. No engine is given this: an AI's program has only `engineBoxes`.
 */
export function serverBox(exchange: string, parameters: EffectiveParameters, found: Held, cwd: string, files: readonly string[]): Promise<EngineBox> {
  return makeBox(exchange, parameters, () => [], files, found)(cwd);
}

function makeBox(exchange: string, parameters: EffectiveParameters, readable: (cwd: string) => readonly string[], files: readonly string[], found: Held): EngineBoxes {
  const scanner = new ContentScanner(loadSecretPatterns(), { parameters });
  const box = async (cwd: string, home: string, remove: () => void): Promise<EngineBox> => {
    // One that is a link by now, or gone, stays closed: only the file he named is his server's.
    const opened = files.filter((file) => isOwnFile(cwd, file)).map((file) => join(cwd, file));
    const { secrets, repositories } = await lookedThrough(cwd, scanner, parameters);
    const refuse = [...new Set([...secrets.map((path) => join(cwd, path)), ...behindLinks(join(exchange, "behind-links.json"), cwd, secrets)])].filter((path) => !opened.includes(path));
    const also = readable(cwd);
    const git = found.level === "basic" ? null : await gitFile(exchange);
    const always = (): readonly string[] => [...keptIn(cwd, repositories, parameters), ...opened];
    await found.ready?.(cwd, [...refuse, ...always()]);
    return {
      home,
      confines: ({ read, write = [], keep, address }) => ({ home, write: [cwd, ...write], read: [...also, ...(git === null ? [] : [git]), ...read], refuse, keep: [...always(), ...keep], address, ...(git === null ? {} : { variables: { GIT_CONFIG_GLOBAL: git } }) }),
      renewed: () => (isDeepStrictEqual(readable(cwd), also) ? Promise.resolve(null) : box(cwd, home, remove)),
      remove,
    };
  };
  return (cwd, kept) => {
    if (kept !== undefined) mkdirSync(kept, { recursive: true, mode: 0o700 });
    const home = realpathSync.native(kept ?? mkdtempSync(join(exchange, "box-")));
    return box(cwd, home, () => {
      if (kept === undefined) void folderRemoved(home);
    });
  };
}
