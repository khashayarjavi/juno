import { readFileSync } from "node:fs";
import { z } from "zod";
import { parseJsonc } from "../../config/src/index.js";

/**
 * The app's look as data (D-1005): `design/tokens.jsonc` holds every colour (light and dark), type size, space, corner
 * and duration. This turns it into the style sheet's variables; no other file of the app names a colour, and a test
 * holds the style sheets to that (sizes still written there: B-1009).
 */
export const TOKENS_FILE = new URL("../design/tokens.jsonc", import.meta.url);

const Colour = z.string().regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/);
const Length = z.string().regex(/^[0-9.]+(?:rem|px|ch|em)?$/);
const Name = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);
const Size = z.strictObject({ width: z.number().int().min(320).max(4000), height: z.number().int().min(240).max(4000) });
const Tokens = z.strictObject({
  schema: z.literal(1),
  colours: z.record(Name, z.strictObject({ light: Colour, dark: Colour })),
  /** Pairs that must be readable: the text, what it stands on, and the least contrast (WCAG 2.2). */
  readable: z.array(z.strictObject({ text: Name, on: Name, least: z.number().min(1).max(21) })),
  type: z.record(Name, z.strictObject({ size: Length, line: Length, weight: z.number().int(), spacing: z.string().regex(/^-?[0-9.]+(?:em)?$/) })),
  families: z.record(Name, z.string().regex(/^[A-Za-z0-9 ,"-]+$/)),
  space: z.record(Name, Length),
  corner: z.record(Name, Length),
  shadow: z.record(Name, z.strictObject({ light: z.string().regex(/^[a-z0-9 #.,()-]+$/), dark: z.string().regex(/^[a-z0-9 #.,()-]+$/) })),
  time: z.record(Name, z.string().regex(/^[0-9]+ms$/)),
  windows: z.strictObject({ app: Size, least: Size, approval: Size }),
});
export type Tokens = z.infer<typeof Tokens>;

export function readTokens(text: string = readFileSync(TOKENS_FILE, "utf8")): Tokens {
  const read = parseJsonc(text);
  if (!read.ok) throw new Error(`the app's design does not read: ${read.reason}`);
  return Tokens.parse(read.value);
}

/** THE style sheet of the design's variables. */
export function tokensCss(tokens: Tokens): string {
  const of = (which: "light" | "dark"): string => [...Object.entries(tokens.colours).map(([name, value]) => `--${name}:${value[which]};`), ...Object.entries(tokens.shadow).map(([name, value]) => `--shadow-${name}:${value[which]};`)].join("");
  const rest = [
    ...Object.entries(tokens.type).flatMap(([name, { size, line, weight, spacing }]) => [`--type-${name}:${String(weight)} ${size}/${line} var(--family);`, `--track-${name}:${spacing};`]),
    ...Object.entries(tokens.families).map(([name, value]) => `--family-${name}:${value};`),
    ...Object.entries(tokens.space).map(([name, value]) => `--space-${name}:${value};`),
    ...Object.entries(tokens.corner).map(([name, value]) => `--corner-${name}:${value};`),
    ...Object.entries(tokens.time).map(([name, value]) => `--time-${name}:${value};`),
  ].join("");
  return `:root{color-scheme:light;${rest}${of("light")}}\n:root[data-theme="dark"]{color-scheme:dark;${of("dark")}}\n`;
}
