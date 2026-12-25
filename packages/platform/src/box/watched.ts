import { type FSWatcher, lstatSync, watch } from "node:fs";
import { dirname } from "node:path";

export const absent = (error: unknown): boolean => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/** What lies at `path`: which file, "nothing", or "closed" where a folder above it lets nobody look, as a held program can make its own. */
export const identity = (path: string): string => {
  try {
    const facts = lstatSync(path, { bigint: true });
    return `${String(facts.dev)}:${String(facts.ino)}`;
  } catch (error) {
    return absent(error) ? "nothing" : "closed";
  }
};

/**
 * A system that closes a file to a box closes that file, not its name: when a program outside puts another file in the place of one that is
 * closed there (an editor that saves a secret file), the new one would be open. So the box ends then, at once, and the next
 * is made as the project is by then. Lets go of its watches when called.
 */
export function watched(was: ReadonlyMap<string, string>, end: () => void): () => void {
  const paths = [...was.keys()];
  const watches: FSWatcher[] = [];
  const close = (): void => {
    for (const one of watches) one.close();
  };
  try {
    for (const folder of new Set(paths.map((path) => dirname(path)))) {
      const inIt = paths.filter((path) => dirname(path) === folder);
      const look = (): void => {
        if (inIt.some((path) => identity(path) !== was.get(path))) end();
      };
      const one = watch(folder, { persistent: false }, look);
      one.on("error", end);
      watches.push(one);
      look();
    }
  } catch (error) {
    // A system gives a person so many watches (Linux), and programs in a box count too.
    close();
    throw error;
  }
  return close;
}
