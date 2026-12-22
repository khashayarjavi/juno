import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { Lines } from "../src/lines.js";

describe("the operator's lines (D-592)", () => {
  // proves the order of his keys: a line he begins while an answer still runs is read as he typed it once JUNO asks for the next
  it("keeps what he has typed before the prompt in front of what he types after it", async () => {
    const input = new PassThrough();
    const output = Object.assign(new PassThrough(), { isTTY: true, columns: 80 });
    output.resume();
    const lines = new Lines(input, output, "> ");
    const typed = async (text: string): Promise<void> => {
      input.write(text);
      await new Promise((resolve) => setImmediate(resolve));
    };
    await typed("/mo");
    const line = lines.next();
    await typed("del 2\r");
    expect(await line).toBe("/model 2");
    lines.close();
  });
});
