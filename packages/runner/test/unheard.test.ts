import { PassThrough } from "node:stream";
import process from "node:process";
import { describe, expect, it } from "vitest";
import { terminalTalk } from "../src/own-commands.js";
import { goesOnUnheard } from "../src/unheard.js";

/** Point 3 (D-792): closing the window of a start while an update runs must not end the update halfway. */

describe("an update nobody reads any more (D-792)", () => {
  // proves D-792: a broken pipe under a word said later ends nothing
  it("takes the error of a broken pipe", () => {
    const stream = new PassThrough();
    expect(() => stream.emit("error", new Error("write EPIPE"))).toThrow("EPIPE");
    goesOnUnheard([stream]);
    expect(() => stream.emit("error", new Error("write EPIPE"))).not.toThrow();
  });

  // proves D-792: what setup says to a closed pipe does not end it
  it("goes on once the reader of its words is gone", () => {
    const before = [process.stdout.listenerCount("error"), process.stderr.listenerCount("error")];
    terminalTalk().close();
    expect([process.stdout.listenerCount("error"), process.stderr.listenerCount("error")]).toEqual(before.map((count) => count + 1));
  });
});
