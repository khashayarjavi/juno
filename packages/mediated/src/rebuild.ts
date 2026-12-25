import { readCommandString, readFixedCommand } from "../../enforcement/src/index.js";
import { type PlatformPrograms, platform } from "../../platform/src/index.js";

/**
 * What runs is what was judged (operator ruling of 2026-11-07, DECISIONS.md D-152, D-153).
 *
 * When JUNO allows a Bash call in mode C, the hook answers `allow` with `updatedInput`, and the command Claude Code runs
 * is rebuilt here from what JUNO judged: the name map's absolute program path, then each argument single-quoted. This is
 * a string built for another program's shell (Claude Code's Bash tool). JUNO never runs it, so it is not an `execFile`
 * call and the `juno/no-shell` lint rule needs no exemption.
 *
 * A `'` inside an argument is written `'"'"'` (close the quote, a double-quoted `'`, reopen), not `'\''`: §2.3.2 makes
 * JUNO's strict reader park on a `\` outside single quotes, so only the `'"'"'` form reads back to the same argument
 * (D-153, autopilot ruling). Both are the same word to the shell.
 *
 * Before the string is handed out it is read back by the strict reader (`readCommandString`, §2.3.2) and must give
 * exactly the judged program and argv; otherwise there is no rebuilt command and the call is denied.
 *
 * Where the system's own shell is another (`programs.commandShell`; Phase 3A Increment 3A.5, D-706), its driver writes the
 * command, or says that it cannot be written exactly.
 */

/** The shell a command is written for; null is one that reads POSIX words. */
export type Shell = PlatformPrograms["commandShell"];

/** An absolute program path the rebuilt command may start with: plain path characters only, so it needs no quoting. */
const PROGRAM_PATH = /^\/[A-Za-z0-9._+-]+(?:\/[A-Za-z0-9._+-]+)*$/;

/** One argument as a single shell word: single-quoted, with each `'` written as `'"'"'`. */
export function quoteArgument(argument: string): string {
  return ["'", argument.split("'").join(`'"'"'`), "'"].join("");
}

/** Reads a rebuilt command with the strict reader, whose name map holds the program's absolute path only. */
export function readRebuiltCommand(text: string, program: string): ReturnType<typeof readCommandString> {
  return readCommandString(text, new Map([[program, program]]));
}

/**
 * The command Claude Code is told to run for a judged program and argv, or null when it cannot be written so that the
 * strict reader gives back exactly that program and argv (then the call is denied).
 */
export function rebuildBashCommand(program: string, argv: readonly string[], shell: Shell = platform().programs.commandShell): string | null {
  return rebuildWith(program, argv, readRebuiltCommand, shell);
}

/**
 * The command Claude Code is told to run for an operator-fixed command (D-521): rebuilt as any other, and read back by
 * the fixed-command reading, which lets a later word be a keyword's spelling (`npm 'test'`).
 */
export function rebuildFixedCommand(program: string, argv: readonly string[], shell: Shell = platform().programs.commandShell): string | null {
  return rebuildWith(program, argv, readFixedCommand, shell);
}

/** What starts a program by its name, found as the machine finds it, on a system whose shell reads POSIX words. */
const BY_NAME = "/usr/bin/env";

/**
 * The command that runs for a text his signature names exactly (D-764). One program and its words is rebuilt as any other,
 * with the program where the operator's list or the machine has it. Anything else is the text as he read it, for the
 * shell of the AI's own program: JUNO runs no shell, and an engine without one never asks for such a text.
 */
export function writeSignedCommand(text: string, program: string | null, shell: Shell = platform().programs.commandShell): string | null {
  const reading = readFixedCommand(text, program ?? BY_NAME);
  if (!reading.ok) return shell === null ? text : shell.asWritten(text);
  if (shell === null) return rebuildFixedCommand(reading.program, program === null ? [reading.name, ...reading.argv] : reading.argv, shell);
  const found = program ?? platform().programs.find(reading.name, reading.name);
  return (found === null ? null : shell.write(found, reading.argv)) ?? shell.asWritten(text);
}

/** Words that start the word after them. */
const STARTERS: ReadonlySet<string> = new Set(["env", "command", "exec", "xargs", "nohup", "time", "sudo", "start", "start-process", "call", "then", "do", "else", "if", "while", "!", "&"]);

/**
 * The programs a command's text starts, as far as its words say it: each one's own name, in lower case, without its folder
 * and ending. For a rule about names only; it splits more than a shell would, never less.
 */
export function commandStarts(text: string): readonly string[] {
  return text.split(/[|&;<>(){}`$\n\r]+/).flatMap((part) => {
    const words = part.replace(/['"^]/g, "").split(/\s+/).filter((word) => word !== "");
    const names: string[] = [];
    for (const word of words) {
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || word.startsWith("-")) continue;
      const name = (word.split(/[\\/]/).pop() ?? "").toLowerCase().replace(/\.(?:exe|com|cmd|bat)$/, "");
      names.push(name);
      if (!STARTERS.has(name)) break;
    }
    return names;
  });
}

function rebuildWith(program: string, argv: readonly string[], read: (text: string, program: string) => ReturnType<typeof readCommandString>, shell: Shell): string | null {
  if (shell !== null) return shell.write(program, argv);
  if (!PROGRAM_PATH.test(program) || program.split("/").includes("..")) return null;
  // execve cannot pass a NUL inside an argument, so such an argument can never run as judged.
  if (argv.some((argument) => argument.includes("\0"))) return null;
  const command = [program, ...argv.map(quoteArgument)].join(" ");
  const back = read(command, program);
  if (!back.ok || back.program !== program || back.argv.length !== argv.length || back.argv.some((argument, index) => argument !== argv[index])) return null;
  return command;
}

/**
 * The program and words of a command JUNO allowed, for an engine that starts it itself, without any shell (D-757): the
 * rebuilt text read back as it was judged. Where the system's own shell is another, that shell is started on the text its
 * driver wrote. Null: it does not read back.
 */
export function judgedCommand(text: string, shell: Shell = platform().programs.commandShell): { readonly program: string; readonly argv: readonly string[] } | null {
  if (shell !== null) return { program: shell.program, argv: shell.run(text) };
  const program = text.split(" ", 1)[0] ?? "";
  if (!PROGRAM_PATH.test(program)) return null;
  const read = readFixedCommand(text, program);
  return read.ok ? { program, argv: read.argv } : null;
}
