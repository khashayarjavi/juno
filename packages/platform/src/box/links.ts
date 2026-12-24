import { type Stats, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, join, parse, sep } from "node:path";

/** Where a path leads, link by link. */
export interface Led {
  /** Each link on the way, by its own place as the system writes it. */
  readonly links: readonly string[];
  /** Where the last one leads, or would. */
  readonly end: string;
  readonly there: boolean;
}

/** As many links as Linux itself follows. */
const MOST = 40;

/** What lies at a path itself; nothing, too, where a folder on the way lets nobody look, as a program can make its own. */
function lying(path: string): Stats | undefined {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

/** THE way from a path to what it stands for (D-413): whoever can change any link on it, or make an end that is not there, chooses what is found at the path. */
export function ledTo(path: string): Led {
  const split = (from: string): string[] => from.slice(parse(from).root.length).split(sep === "/" ? "/" : /[\\/]/).filter((part) => part !== "" && part !== ".");
  const links: string[] = [];
  let at = parse(path).root;
  let left = split(path);
  while (left.length > 0) {
    const [part = "", ...rest] = left;
    left = rest;
    if (part === "..") {
      at = dirname(at);
      continue;
    }
    const next = join(at, part);
    const facts = lying(next);
    if (facts === undefined) return { links, end: join(realpathSync.native(at), part, ...rest), there: false };
    if (!facts.isSymbolicLink()) {
      at = next;
      continue;
    }
    links.push(join(realpathSync.native(at), part));
    // A circle leads nowhere.
    if (links.length > MOST) return { links, end: next, there: false };
    const target = readlinkSync(next);
    const { root } = parse(target);
    if (root !== "") at = root;
    left = [...split(target), ...rest];
  }
  return { links, end: realpathSync.native(at), there: true };
}

/** What JUNO says of a kept path that is a link nothing can hold in its place. */
export const linkNotKept = (path: string): string => `${path} is a link, which this computer's sandbox cannot keep from being changed. Put what it leads to in its place, then start again`;

/** Whether `path` is a folder a box works in, or one above it. A link there names no secret: closing it would close the whole box. */
export const holdsRoot = (path: string, roots: readonly string[]): boolean => roots.some((root) => root === path || root.startsWith(path.endsWith(sep) ? path : `${path}${sep}`));
