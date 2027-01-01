/**
 * The page reader's driver: whatever turns one address into what was asked of it. Blood Browser is one (blood.ts);
 * another takes its place behind this and nothing else changes (spec/north-star.md §4).
 */
export type Format = "markdown" | "text" | "html" | "links" | "data" | "screenshot" | "pdf";

export type Asked = { readonly url: string; readonly format: Format; /** For data: the selectors, as JSON. */ readonly spec?: string; readonly seconds: number; readonly bytes: number; readonly signal: AbortSignal };

/** `url`: where the browser ended up. `text` for every format but a picture and a PDF, which are `file`. */
export type Got = { readonly url: string; readonly status: number; readonly text: string; readonly file?: Uint8Array };

export class DriverFailed extends Error {
  override readonly name = "DriverFailed";
}

export interface PageDriver {
  /** Why it cannot run here; null when it can. */
  readonly unavailable: string | null;
  read(asked: Asked): Promise<Got>;
}
