/**
 * Some PDF writers keep right-to-left words as they stand on the page, in the shapes their letters take there (the
 * Unicode presentation forms): Chromium's printing does. Such a line is put back into the order it is read in, so that
 * a model gets Farsi and Arabic as written. A line without those shapes is left as it is.
 */
const SHAPED = /[\uFB50-\uFDFF\uFE70-\uFEFC]/u;
/** A run that is read left to right also inside a right-to-left line: Latin words and numbers, with what stands inside them. */
const LEFT_TO_RIGHT = /[A-Za-z0-9\u0660-\u0669\u06F0-\u06F9]+(?:[ .,:/@%_+-]+[A-Za-z0-9\u0660-\u0669\u06F0-\u06F9]+)*/gu;
/** A word's run of letters in their plain shapes: the reading library has put these into reading order already. */
const PLAIN_RUN = /[\u0621-\u065F\u0671-\u06D3]{2,}/gu;
const MIRRORED: Readonly<Record<string, string>> = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<", "«": "»", "»": "«" };

const reversed = (text: string): string => Array.from(text).reverse().join("");

export function readingOrder(line: string): string {
  if (!SHAPED.test(line)) return line;
  // The line is first made as it stands on the page again, and then read from its other end.
  const standing = line.replace(PLAIN_RUN, reversed);
  const turned = Array.from(standing, (character) => MIRRORED[character] ?? character).reverse().join("");
  // Reversed first, then taken apart: a joined pair of letters (lam and alef) is one character until here.
  return turned.replace(LEFT_TO_RIGHT, reversed).normalize("NFKC");
}
