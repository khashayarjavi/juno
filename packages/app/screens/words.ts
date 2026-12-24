import type { Language } from "../src/bridge.js";
import { type Child, h } from "./dom.js";

/**
 * THE one way a screen speaks (D-1005): by the key of a word in the language files. A value put into a sentence is held
 * apart from it (`bdi`), so a name written from left to right cannot turn a Persian sentence around, nor the reverse.
 */
export type Values = Readonly<Record<string, string | number | Node>>;

export class Words {
  readonly language: Language;
  readonly #english: Language;
  readonly #plural: Intl.PluralRules;
  readonly #number: Intl.NumberFormat;

  constructor(languages: readonly Language[], chosen: string, system: readonly string[]) {
    const english = languages.find(({ code }) => code === "en");
    if (english === undefined) throw new Error("the app has no English words");
    const wanted = chosen === "system" ? system.map((tag) => tag.toLowerCase().split("-")[0]) : [chosen];
    this.#english = english;
    this.language = wanted.map((code) => languages.find((language) => language.code === code)).find((language) => language !== undefined) ?? english;
    this.#plural = new Intl.PluralRules(this.language.code);
    this.#number = new Intl.NumberFormat(this.language.code);
  }

  has(key: string): boolean {
    return this.language.words[key] !== undefined || this.#english.words[key] !== undefined;
  }

  number(value: number): string {
    return this.#number.format(value);
  }

  /** A large number, short: 12 thousand, 1.2 million. */
  short(value: number): string {
    return new Intl.NumberFormat(this.language.code, { notation: "compact", maximumFractionDigits: 1 }).format(value);
  }

  percent(value: number): string {
    return new Intl.NumberFormat(this.language.code, { style: "percent" }).format(value);
  }

  #sentence(key: string, count: number | null): string {
    const found = (words: Language["words"]): string | undefined => (count === null ? words[key] : (words[`${key}.${this.#plural.select(count)}`] ?? words[`${key}.other`]));
    return found(this.language.words) ?? found(this.#english.words) ?? key;
  }

  /** A sentence as text, for a label or a title. */
  text(key: string, values: Readonly<Record<string, string | number>> = {}, count: number | null = null): string {
    return this.#sentence(key, count).replace(/\{([a-z_]+)\}/g, (_whole, name: string) => {
      const value = values[name];
      return typeof value === "number" ? this.number(value) : (value ?? "");
    });
  }

  /** A sentence as nodes, each value held apart. */
  say(key: string, values: Values = {}, count: number | null = null): Child[] {
    return this.#sentence(key, count)
      .split(/(\{[a-z_]+\})/)
      .map((part) => {
        if (!part.startsWith("{")) return part;
        const value = values[part.slice(1, -1)];
        return value === undefined ? "" : value instanceof Node ? value : h("bdi", {}, typeof value === "number" ? this.number(value) : value);
      });
  }

  /** How many, with its noun: `key.one`, `key.other`. */
  count(key: string, count: number, values: Values = {}): Child[] {
    return this.say(key, { ...values, count }, count);
  }
}
