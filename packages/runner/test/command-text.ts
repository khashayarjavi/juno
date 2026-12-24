import { platform } from "../../platform/src/index.js";

/** What an AI's program is told to run for a judged command, on this system: the program where it is here, and each word quoted (D-152, D-706, D-708). */
export function commandText(name: string, written: string, ...argv: readonly string[]): string {
  const { find, commandShell } = platform().programs;
  const program = find(name, written) ?? `no ${name} here`;
  return commandShell === null ? [program, ...argv.map((word) => `'${word}'`)].join(" ") : (commandShell.write(program, argv) ?? "not to be written exactly");
}
