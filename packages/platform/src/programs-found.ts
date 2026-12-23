import { realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import process from "node:process";

/**
 * Where a program a trust level names is on this machine (`programs.find`; Phase 3A Increment 3A.5; D-708): where the
 * level says, or else beside the Node.js JUNO runs on, or else in the operator's own search path. What is found is written
 * into the grant he signs, so a program that comes later under the same name is not the one he allowed. A folder of the
 * search path that is not a whole address is never looked in: it would be another in every project.
 */
export function foundProgram(name: string, written: string, endings: readonly string[], path: string = process.env["PATH"] ?? "", separator = ":"): string | null {
  const isFile = (file: string): boolean => statSync(file, { throwIfNoEntry: false })?.isFile() === true;
  if (isAbsolute(written) && isFile(written)) return written;
  for (const folder of [dirname(process.execPath), ...path.split(separator)]) {
    if (!isAbsolute(folder)) continue;
    for (const ending of endings) if (isFile(join(folder, name + ending))) return join(folder, name + ending);
  }
  return null;
}

/** npm's own program, which Node.js runs (`programs.npm`): what a link beside Node.js leads to, or what lies beside its command file. */
export function npmProgram(endings: readonly string[], path?: string, separator?: string): string | null {
  const found = foundProgram("npm", "", endings, path, separator);
  if (found === null) return null;
  const real = realpathSync.native(found);
  const program = real.endsWith(".js") ? real : join(dirname(real), "node_modules", "npm", "bin", "npm-cli.js");
  return statSync(program, { throwIfNoEntry: false })?.isFile() === true ? program : null;
}
