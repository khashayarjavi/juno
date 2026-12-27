import { framedText, notGivenWords, shownWords, whyNotGiven } from "./words.js";

/**
 * THE judgement of what a model is given of one attached file (D-413, D-783), for every engine. A picture or a PDF goes
 * as it is to a model that takes it; else its text does; a file that may go to one provider alone goes nowhere else; and
 * what is not given is said, never left out in silence.
 */
export type Givable = {
  readonly id: string;
  readonly kind: "picture" | "pdf" | "text";
  readonly media: string;
  readonly bytes: () => Uint8Array;
  readonly text: string | null;
  readonly cut: boolean;
  /** The one place it may go; null: anywhere. */
  readonly only: string | null;
};

export type GivenTo = {
  /** Where the words go (`destinationOf`). */
  readonly place: string;
  /** False: this model does not see pictures. */
  readonly sees: boolean;
  /** Its provider takes a PDF as it is. */
  readonly pdf: boolean;
};

/** A file that goes to the model as it is; `data`: its bytes in base64. */
export type Media = { readonly kind: "picture" | "pdf"; readonly media: string; readonly name: string; readonly data: string };

export function givenAs(name: string, file: Givable | null, to: GivenTo): { readonly words: string; readonly media: Media | null } {
  const not = (why: Parameters<typeof whyNotGiven>[0]) => ({ words: notGivenWords(name, whyNotGiven(why)), media: null });
  const whole = (kind: Media["kind"], given: Givable) => ({ words: shownWords(name), media: { kind, media: given.media, name, data: Buffer.from(given.bytes()).toString("base64") } });
  if (file === null) return not("gone");
  if (file.only !== null && file.only !== to.place) return not("elsewhere");
  if (file.kind === "picture") return to.sees ? whole("picture", file) : not("blind");
  if (file.kind === "pdf" && to.pdf) return whole("pdf", file);
  return file.text === null ? not("unreadable") : { words: framedText(file.id, name, file.text, file.cut), media: null };
}
