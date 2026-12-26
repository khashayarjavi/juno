import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { EffectiveParameters } from "../../config/src/index.js";
import { ContentScanner, isOwnFile, keptIn, loadSecretPatterns, lookedThrough } from "../../enforcement/src/index.js";
import type { EngineBox, EngineBoxes } from "../../mediated/src/index.js";
import { folderRemoved, ledTo, platform } from "../../platform/src/index.js";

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

/**
 * The box of an engine's program at work in a project (level Strong; spec/architecture.md §5.6; Phase 3A Increment 3A.5):
 * the project's folder and one of its own, less the project's secret files (P3A-R3) and with what the operator's own
 * programs run kept as it is (B-557). Read anew for every program that is started, as the project is then.
 * `readable`: what else a box at work in a project may read, the packages on there and no others (B-426).
 */
export function engineBoxes(exchange: string, parameters: EffectiveParameters, readable: (cwd: string) => readonly string[] = () => []): EngineBoxes {
  return (cwd, kept) => makeBox(exchange, parameters, readable, [])(cwd, kept);
}

export type ServerBox = EngineBox;

/**
 * The box of a project's own web server (D-770): an engine's, but that it reads `files`, the project's secret files he
 * named for it, and never changes them. No engine is given this: an AI's program has only `engineBoxes`.
 */
export function serverBox(exchange: string, parameters: EffectiveParameters, cwd: string, files: readonly string[]): Promise<EngineBox> {
  return makeBox(exchange, parameters, () => [], files)(cwd);
}

function makeBox(exchange: string, parameters: EffectiveParameters, readable: (cwd: string) => readonly string[], files: readonly string[]): EngineBoxes {
  const scanner = new ContentScanner(loadSecretPatterns(), { parameters });
  const box = async (cwd: string, home: string, remove: () => void): Promise<EngineBox> => {
    // One that is a link by now, or gone, stays closed: only the file he named is his server's.
    const opened = files.filter((file) => isOwnFile(cwd, file)).map((file) => join(cwd, file));
    const { secrets, repositories } = await lookedThrough(cwd, scanner, parameters);
    const refuse = [...new Set([...secrets.map((path) => join(cwd, path)), ...behindLinks(join(exchange, "behind-links.json"), cwd, secrets)])].filter((path) => !opened.includes(path));
    const also = readable(cwd);
    return {
      home,
      confines: ({ read, write = [], keep, address }) => ({ home, write: [cwd, ...write], read: [...also, ...read], refuse, keep: [...keptIn(cwd, repositories, parameters), ...opened, ...keep], address }),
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
