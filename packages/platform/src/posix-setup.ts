import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import type { PlatformPlaces, SetupFile } from "./contract.js";
import { quoteArgument } from "./text.js";

/** The parts of JUNO's setup that Linux and macOS share (Phase 3A Increment 3A.7; D-733). */

const JUNO = join("app", "dist", "runner", "src", "juno.js");

/** What the download for this machine is called. */
export const targetOf = (system: string): string => `${system}-${process.arch}`;

/**
 * The `juno` command. When it opens JUNO, in a terminal or in its window (`juno app`), it first puts a downloaded update in place, with the update's own JUNO; and it takes
 * away what an uninstall left, because no program can remove itself everywhere. A function, so that the shell has read all
 * of it before any of it replaces the file.
 */
export function junoCommand(at: PlatformPlaces, base: string): SetupFile {
  const q = (...parts: string[]): string => quoteArgument(join(base, ...parts));
  return {
    path: at.command,
    mode: 0o755,
    text: `#!/bin/sh
# JUNO. JUNO Setup writes this file.
juno() {
  if { [ $# -eq 0 ] || [ "$1" = app ]; } && [ -e ${q("next", "ready")} ]; then
    ${q("next", "node", "node")} ${q("next", JUNO)} setup --update
    rm -rf ${q("next")}
    exec ${q("bin", "juno")} "$@"
  fi
  ${q("node", "node")} ${q(JUNO)} "$@"
  code=$?
  if [ -e ${q("leave")} ]; then
    rm -rf ${q("node")} ${q("bin")} ${q("leave")}
    rmdir ${q()} 2>/dev/null
  fi
  exit $code
}
juno "$@"
`,
  };
}

/** Where a window's program lies in JUNO's code (Phase 3B Increment 3B.6; docs/decisions-3b.md D-1021). */
export const windowIn = (code: string, ...file: readonly string[]): string => join(code, "dist", "app", "window", ...file);

export const unpack = (archive: string, folder: string): readonly string[] => [existsSync("/usr/bin/tar") ? "/usr/bin/tar" : "/bin/tar", "-xzf", archive, "-C", folder];
