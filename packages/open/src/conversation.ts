import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, readFileSync, writeSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { platform } from "../../platform/src/index.js";

/**
 * A conversation of engine `open` (Phase 3A Increment 3A.9): what was said, in JUNO's own terms and no provider's, so that
 * the model, its provider and the provider's form can change within it. It is kept on the disk line by line as it
 * happens, so it goes on after a restart; what a provider is sent is made from it anew for each turn.
 */

/** One call the model made. */
const Call = z.strictObject({ id: z.string(), name: z.string(), input: z.record(z.string(), z.unknown()) });
export type Call = z.output<typeof Call>;

/** One file he attached, by the id the service keeps it under; `tokens`: what it weighs in a question, as near as can be told. */
const Held = z.strictObject({ id: z.string(), name: z.string(), tokens: z.int().min(0) });

const Message = z.discriminatedUnion("role", [
  z.strictObject({ role: z.literal("user"), text: z.string(), files: z.array(Held).optional() }),
  /** `by`: the provider and model that wrote it. `kept`: what they want back with it (a thought's signature); no other sees it. */
  z.strictObject({ role: z.literal("assistant"), text: z.string(), calls: z.array(Call), by: z.string(), kept: z.unknown().optional() }),
  z.strictObject({ role: z.literal("tool"), call: z.string(), name: z.string(), text: z.string(), failed: z.boolean() }),
]);
export type Message = z.output<typeof Message>;

const Line = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("message"), message: Message }),
  /** The first `messages` of those before it are no longer sent; `summary` stands for them (null: only long results went). */
  z.strictObject({ type: z.literal("shortened"), messages: z.int().min(0), summary: z.string().nullable(), cleared: z.array(z.int().min(0)) }),
  /** What a provider kept with the first `messages` no longer fits them: it is not sent back any more. */
  z.strictObject({ type: z.literal("unkept"), messages: z.int().min(0) }),
]);
type Line = z.output<typeof Line>;

/**
 * A call's name in a form every provider takes: some take only their own (Mistral's nine letters and digits, Anthropic's
 * alphabet), so a call another model made is sent under one that fits them all.
 */
const plainId = (id: string): string => createHash("sha256").update(id).digest("hex").slice(0, 9);

/** What the model is sent for a call whose result nobody has: JUNO ended while it ran. */
export type Words = { readonly interrupted: string; readonly cleared: string; readonly summary: string };

export class Conversation {
  readonly #messages: Message[] = [];
  readonly #file: string | null;
  readonly #words: Words;
  #from = 0;
  #summary: string | null = null;
  #unkept = 0;
  /** Whether the file's last line is known to be whole. */
  #whole = false;
  readonly #cleared = new Set<number>();

  /** `file`: where it is kept; null: only in memory (a trial's). */
  constructor(file: string | null, words: Words) {
    this.#file = file;
    this.#words = words;
    if (file === null || !existsSync(file)) return;
    for (const text of readFileSync(file, "utf8").split("\n")) {
      if (text === "") continue;
      let line: Line;
      try {
        line = Line.parse(JSON.parse(text));
      } catch {
        // The last line of a JUNO that ended while it wrote it.
        continue;
      }
      this.#take(line);
    }
    this.settle();
  }

  /** Destroys what is kept of conversation `id` in `folder` (D-794). */
  static forget(folder: string, id: string): void {
    rmSync(Conversation.fileIn(folder, id), { force: true });
  }

  /** The file of conversation `id` in `folder`, which nobody but this account enters. */
  static fileIn(folder: string, id: string): string {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!/^[A-Za-z0-9._-]{1,200}$/.test(id) || id.startsWith(".")) throw new Error(`${JSON.stringify(id)} is no conversation's name`);
    return join(folder, `${id}.jsonl`);
  }

  #take(line: Line): void {
    if (line.type === "message") this.#messages.push(line.message);
    else if (line.type === "unkept") this.#unkept = Math.min(line.messages, this.#messages.length);
    else {
      this.#from = Math.min(line.messages, this.#messages.length);
      if (line.summary !== null) this.#summary = line.summary;
      for (const index of line.cleared) this.#cleared.add(index);
    }
  }

  #write(line: Line): void {
    this.#take(line);
    if (this.#file === null) return;
    const fd = platform().files.open(this.#file, "add", 0o600);
    try {
      // A line that was cut off by the end of an earlier JUNO is closed first, so this one is read whole.
      const cut = !this.#whole && fstatSync(fd).size > 0 && !readFileSync(this.#file).subarray(-1).equals(Buffer.from("\n"));
      writeSync(fd, `${cut ? "\n" : ""}${JSON.stringify(line)}\n`);
      fsyncSync(fd);
      this.#whole = true;
    } finally {
      closeSync(fd);
    }
  }

  get length(): number {
    return this.#messages.length;
  }

  add(message: Message): void {
    this.#write({ type: "message", message });
  }

  /** Every call has a result, or no provider takes the conversation: one that never came is said to be missing. */
  settle(): void {
    const last = this.#messages.findLastIndex((message) => message.role === "assistant");
    const asked = this.#messages[last];
    if (asked?.role !== "assistant") return;
    const answered = new Set(this.#messages.slice(last + 1).flatMap((message) => (message.role === "tool" ? [message.call] : [])));
    for (const call of asked.calls) if (!answered.has(call.id)) this.add({ role: "tool", call: call.id, name: call.name, text: this.#words.interrupted, failed: true });
  }

  shorten(change: { readonly messages: number; readonly summary: string | null; readonly cleared: readonly number[] }): void {
    this.#write({ type: "shortened", messages: change.messages, summary: change.summary, cleared: [...change.cleared] });
    // A provider binds what it keeps with an answer to all that stood before it, and that has just changed.
    this.unkeep();
  }

  /** What the providers kept with the answers so far is not sent back any more; whether there was any. */
  unkeep(): boolean {
    const some = this.#messages.slice(Math.max(this.#from, this.#unkept)).some((message) => message.role === "assistant" && message.kept !== undefined);
    if (some) this.#write({ type: "unkept", messages: this.#messages.length });
    return some;
  }

  /** What stands in the place of the messages no longer sent. */
  get summary(): string | null {
    return this.#summary;
  }

  /** The messages still sent, each with its place in the whole. */
  sent(): readonly { readonly at: number; readonly message: Message }[] {
    return this.#messages.slice(this.#from).map((message, index) => {
      const at = this.#from + index;
      return { at, message: message.role === "tool" && this.#cleared.has(at) ? { ...message, text: this.#words.cleared } : message };
    });
  }

  /** What the model `by` (its provider and name) is sent. */
  messages(by: string): readonly Message[] {
    const foreign = new Set<string>();
    const messages = this.sent().map(({ at, message }): Message => {
      if (message.role === "assistant") {
        const own = message.by === by;
        foreign.clear();
        if (!own) for (const { id } of message.calls) foreign.add(id);
        const { kept, ...said } = message;
        return { ...said, calls: own ? said.calls : said.calls.map((call) => ({ ...call, id: plainId(call.id) })), ...(own && at >= this.#unkept && kept !== undefined ? { kept } : {}) };
      }
      return message.role === "tool" && foreign.has(message.call) ? { ...message, call: plainId(message.call) } : message;
    });
    return this.#summary === null ? messages : [{ role: "user", text: this.#words.summary.replace("{summary}", () => this.#summary ?? "") }, ...messages];
  }
}
