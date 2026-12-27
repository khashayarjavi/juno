import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseAtBoundary } from "../../contracts/src/index.js";

/** Everything engine `open` says to a model or to the user, and what it offers a model, as data (North Star §4 rule 6; architecture §5.5). */
export const LOOP_PROMPTS_FILE = new URL("../prompts/loop.json", import.meta.url);

const Text = z.string().min(1);
const Offer = z.strictObject({ name: Text, description: Text, input: z.record(z.string(), z.unknown()) });
const File = z.strictObject({
  system: z.array(Text),
  who: Text,
  own_shell: Text,
  resume: Text,
  /** What he answered to a call that was held for him. */
  answered: z.strictObject({ allowed: Text, declined: Text, that_call: Text }),
  /** A conversation whose own record is gone: JUNO's record of it, before his words (D-766). */
  earlier: Text,
  /** What a model reads in the place of something: a result nobody has, one cleared away, the start of a long conversation. */
  conversation: z.strictObject({ interrupted: Text, cleared: Text, summary: Text }),
  summarise: Text,
  /** What a model is told of a call that did not run, or how it ended. */
  calls: z.record(z.string(), Text),
  /** What the user is told while a turn goes on. */
  notices: z.record(z.string(), Text),
  tools: z.array(Offer),
  /** Other names models use for a tool and its fields. */
  aliases: z.strictObject({ tools: z.record(z.string(), Text), fields: z.record(z.string(), z.record(z.string(), Text)) }),
  /** Words by which a provider says that the conversation is too long for the model. */
  overflow: z.array(Text),
  /** Words by which a provider says that a model takes tools only with its reasoning turned off (D-782). */
  effort_with_tools: z.array(Text),
  /** The one small real question that shows whether a model works (D-779), and what he is told of how it went. */
  trial: z.strictObject({ system: Text, say: Text, tool: Offer, works: Text, no_tool: Text, failed: z.record(z.string(), Text) }),
});

export const WORDS = parseAtBoundary(`engine open's prompts ${fileURLToPath(LOOP_PROMPTS_FILE)}`, File, JSON.parse(readFileSync(LOOP_PROMPTS_FILE, "utf8")));

/** `words` with each `{name}` replaced by its value, once: a value is never read for names again. */
export function filled(words: string, values: Readonly<Record<string, string | number>> = {}): string {
  return words.replace(/\{([a-z_]+)\}/g, (whole, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : whole));
}
/** What a model is told of a call. */
export const ofCall = (name: string, values?: Readonly<Record<string, string | number>>): string => filled(WORDS.calls[name] ?? name, values);
/** What the user is told. */
export const notice = (name: string, values?: Readonly<Record<string, string | number>>): string => filled(WORDS.notices[name] ?? name, values);
