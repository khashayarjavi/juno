import { StringDecoder } from "node:string_decoder";
import type { Readable } from "node:stream";

/** Reads whole lines from a program that may send anything (Phase 2 Increments 2.4 and 2.5): a line longer than `most` is told of, not kept. */
export function readLines(from: Readable, most: () => number, to: { readonly line: (line: string) => void; readonly tooLong: () => void }): void {
  const decoder = new StringDecoder("utf8");
  let held: string[] = [];
  let size = 0;
  from.on("data", (chunk: Buffer) => {
    const [first = "", ...rest] = decoder.write(chunk).split("\n");
    held.push(first);
    size += first.length;
    for (const part of rest) {
      const line = held.join("");
      held = [part];
      size = part.length;
      if (line.trim() !== "") to.line(line);
    }
    if (size > most()) {
      held = [];
      size = 0;
      to.tooLong();
    }
  });
}
