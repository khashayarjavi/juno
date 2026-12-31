import process from "node:process";

/**
 * A program JUNO brings as a part, one build per kind of computer (D-798): the name of this computer's kind, as Node says
 * the system and the processor, and what the program's file is called on a kind.
 */
export const partTarget = (): string => `${process.platform}-${process.arch}`;

export const partFile = (name: string, target: string): string => (target.startsWith("win32-") ? `${name}.exe` : name);
