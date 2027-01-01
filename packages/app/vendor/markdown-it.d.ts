/**
 * The part of markdown-it JUNO uses (D-801): the reading of a text into tokens. Its HTML renderer is never called.
 */
export type Token = {
  type: string;
  tag: string;
  nesting: -1 | 0 | 1;
  level: number;
  attrs: [string, string][] | null;
  map: [number, number] | null;
  children: Token[] | null;
  content: string;
  markup: string;
  info: string;
  hidden: boolean;
};

export type BlockState = { line: number; readonly bMarks: readonly number[]; readonly eMarks: readonly number[]; readonly src: string; push(type: string, tag: string, nesting: -1 | 0 | 1): Token };
export type BlockRule = (state: BlockState, startLine: number, endLine: number, silent: boolean) => boolean;

export type Markdown = {
  parse(text: string, env: object): Token[];
  parseInline(text: string, env: object): Token[];
  disable(rule: string): Markdown;
  validateLink: (address: string) => boolean;
  normalizeLinkText: (address: string) => string;
  readonly linkify: { set(options: { fuzzyLink: boolean; fuzzyEmail: boolean; fuzzyIP: boolean }): void; add(scheme: string, rule: null): void };
  readonly block: { readonly ruler: { at(name: string, rule: BlockRule): void; __find__(name: string): number; readonly __rules__: readonly { readonly fn: BlockRule }[] } };
};

declare const markdownIt: (preset: "default", options: { html: false; linkify: boolean; breaks: false; typographer: false; maxNesting: number }) => Markdown;
export default markdownIt;
