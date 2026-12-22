/**
 * THE rule for hidden characters in a package (plan item 4; D-413): invisible and direction-changing characters can hide
 * instructions from the operator that a model still reads, so a file or a file name holding one is refused.
 *
 * The exceptions are the places where a person's own writing needs such a character and where it shows: the joiners
 * inside a word of a script that joins its letters (Persian and Arabic, the Indic scripts) and inside a joined emoji, the
 * style mark right after an emoji, the visible Arabic number signs, and a byte-order mark at the very start of a file.
 */
const HIDDEN = /\p{Cf}|\p{Default_Ignorable_Code_Point}|[\uFFF0-\uFFF8]|\p{Variation_Selector}|[\u034F\u115F\u1160\u2028\u2029\u3164\uFFA0]/gu;

const JOINING = /^[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}]$/u;
const NUMBER_SIGN = /^[\u0600-\u0605\u06DD\u070F\u0890\u0891\u08E2]$/u;
const PICTOGRAPH = /^\p{Extended_Pictographic}$/u;
const PICTOGRAPH_END = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F]$/u;
const LETTER = /^[\p{L}\p{M}]$/u;

function before(text: string, at: number): string {
  if (at === 0) return "";
  const low = text.charCodeAt(at - 1);
  return low >= 0xdc00 && low <= 0xdfff ? text.slice(Math.max(0, at - 2), at) : text.slice(at - 1, at);
}

function after(text: string, at: number): string {
  const point = text.codePointAt(at);
  return point === undefined ? "" : String.fromCodePoint(point);
}

function belongs(text: string, char: string, at: number): boolean {
  if (char === "\uFEFF") return at === 0;
  if (NUMBER_SIGN.test(char)) return true;
  const previous = before(text, at);
  const next = after(text, at + char.length);
  if (char === "\uFE0F" || char === "\uFE0E") return PICTOGRAPH.test(previous) || (/^[0-9#*]$/.test(previous) && next === "\u20E3");
  if (char === "\u200D" && PICTOGRAPH_END.test(previous) && PICTOGRAPH.test(next)) return true;
  if (char === "\u200C" || char === "\u200D") return JOINING.test(previous) && LETTER.test(previous) && JOINING.test(next) && LETTER.test(next);
  return false;
}

export type Hidden = { readonly character: string; readonly line: number };

/** The first hidden character of a text, by its code point and line, or null. */
export function hiddenCharacter(text: string): Hidden | null {
  for (const found of text.matchAll(HIDDEN)) {
    if (belongs(text, found[0], found.index)) continue;
    return { character: `U+${(found[0].codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`, line: text.slice(0, found.index).split("\n").length };
  }
  return null;
}

/** Whether a text may be shown on one line of the operator's screen: nothing hidden, no control character. */
export function plainLine(text: string): boolean {
  return !/\p{Cc}/u.test(text) && hiddenCharacter(text) === null;
}
