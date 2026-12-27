import type { Conversation, Message } from "./conversation.js";

/**
 * When and where a long conversation is shortened (Phase 3A Increment 3A.9): before the model's context overflows, first
 * the older tool results, then all but the newest messages behind a summary the model itself writes.
 */

/** Tokens, as near as can be told without the model's own count: most tokenizers give about one for three to four letters, and more for other alphabets. */
export const tokensOf = (text: string): number => Math.ceil(Buffer.byteLength(text) / 3.5);
export const sizeOf = (message: Message): number => tokensOf(message.role === "assistant" ? message.text + JSON.stringify(message.calls) + (message.kept === undefined ? "" : JSON.stringify(message.kept)) : message.text) + (message.role === "user" ? (message.files ?? []).reduce((sum, file) => sum + file.tokens, 0) : 0) + 8;

/** What a picture weighs in a question, as near as can be told: providers count about this for one of a screen's size, and their own count corrects it. */
export const PICTURE_TOKENS = 1600;

/** The tool results to be left out so that at most `keep` tokens of the newest stay whole; those already short stay too, and those the model has not answered yet. */
export function toClear(conversation: Conversation, keep: number, cleared: string): readonly number[] {
  let room = keep;
  const out: number[] = [];
  const answered = conversation.sent().findLast(({ message }) => message.role === "assistant")?.at ?? 0;
  for (const { at, message } of [...conversation.sent()].reverse()) {
    if (message.role !== "tool") continue;
    const size = sizeOf(message);
    room -= size;
    if (room < 0 && at < answered && message.text.length > cleared.length * 2) out.push(at);
  }
  return out;
}

/**
 * The message from which on everything stays: the newest within `keep` tokens, never between a call and its result, and
 * at least the last message with the results that follow it. Null: there is nothing before it.
 */
export function cutAt(conversation: Conversation, keep: number): number | null {
  const sent = conversation.sent();
  let room = keep;
  let cut = sent.length;
  for (let index = sent.length - 1; index >= 0; index -= 1) {
    const each = sent[index];
    if (each === undefined) break;
    room -= sizeOf(each.message);
    if (room < 0 && cut < sent.length) break;
    // A result needs its call before it.
    if (each.message.role !== "tool") cut = index;
  }
  const at = sent[cut]?.at ?? conversation.length;
  return cut === 0 ? null : at;
}
