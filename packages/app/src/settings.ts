import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { CONFIG_SCHEMA_VERSION, type LayerInput, ParameterRegistry, ParameterStore, parseConfigText, refusalText } from "../../config/src/index.js";
import type { AppSettings, Place } from "./bridge.js";
import { APP_APPROVAL_PAUSE_SECONDS, APP_LANGUAGE, APP_OPENS_ON, APP_PARAMETERS, APP_PROJECT_TRUST, APP_RECONNECT_SECONDS, APP_TEXT_SCALE, APP_THEME, APP_VIEW } from "./parameters.js";

/**
 * The app's own settings and where he was (D-1006). The settings are parameters in a configuration file of the app's,
 * read and checked by THE configuration reader; a file that does not read is refused whole, the app says so and opens on
 * the defaults, and the file is left as it is until he changes a setting. Where he was is not a setting: it is kept
 * beside them, and one that does not read is nowhere.
 */

/** Reads a file (null: not there; one that cannot be read throws) and replaces one whole. */
export type AppFiles = { readonly read: (path: string) => string | null; readonly write: (path: string, text: string) => void };

export const diskFiles: AppFiles = {
  read: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  },
  write: (path, text) => {
    const made = `${path}.new`;
    writeFileSync(made, text, { mode: 0o600 });
    renameSync(made, path);
  },
};

const REGISTRY = new ParameterRegistry(APP_PARAMETERS);
const Kept = z.strictObject({ project: z.string().max(64).nullable(), session: z.string().max(64).nullable() });
const NOWHERE: Place = { project: null, session: null };

export class Settings {
  readonly #paths: { readonly settings: string; readonly place: string };
  readonly #files: AppFiles;
  readonly #store: ParameterStore;
  #values: Readonly<Record<string, unknown>>;
  /** The text of a file that was refused, until it is kept beside the new one; null when there is none. */
  #before: string | null = null;
  /** Why the file could not be read at all, or null: it is then never replaced. */
  readonly #closed: string | null;
  /** Why the settings file was not used, or null. */
  readonly refused: string | null;

  constructor(paths: { readonly settings: string; readonly place: string }, files: AppFiles = diskFiles) {
    this.#paths = paths;
    this.#files = files;
    let text: string | null = null;
    let closed: string | null = null;
    try {
      text = files.read(paths.settings);
    } catch (error) {
      closed = `${paths.settings} cannot be read: ${error instanceof Error ? error.message : String(error)}`;
    }
    this.#closed = closed;
    const read = text === null ? null : parseConfigText(text, { layer: "operator", source: paths.settings }, REGISTRY);
    const store = new ParameterStore(REGISTRY, []);
    const applied = read?.ok === true ? store.apply([read.input]) : null;
    this.#store = store;
    this.#values = applied?.ok === true && read?.ok === true ? (read.input.values ?? {}) : {};
    const refusals = read?.ok === false ? read.refusals : applied?.ok === false ? applied.refusals : [];
    this.refused = closed ?? (refusals.length === 0 ? null : refusals.map(refusalText).join("; "));
    if (refusals.length > 0) this.#before = text;
  }

  get shown(): AppSettings {
    const now = this.#store.current;
    return { language: now.read(APP_LANGUAGE), theme: now.read(APP_THEME) as AppSettings["theme"], view: now.read(APP_VIEW) as AppSettings["view"], opens_on: now.read(APP_OPENS_ON) as AppSettings["opens_on"], text_scale: now.read(APP_TEXT_SCALE), project_trust: now.read(APP_PROJECT_TRUST) };
  }

  get reconnectSeconds(): number {
    return this.#store.current.read(APP_RECONNECT_SECONDS);
  }

  get approvalPauseSeconds(): number {
    return this.#store.current.read(APP_APPROVAL_PAUSE_SECONDS);
  }

  /**
   * Sets one parameter for the page and keeps the file. One that only he may set is refused: he does that in the file, where
   * no page reaches. Throws, in plain words, when the registry refuses it or the file cannot be
   * kept, and nothing is changed then. A file that was refused is kept beside the new one, as `.before`.
   */
  set(id: string, value: unknown): AppSettings {
    if (this.#closed !== null) throw new Error(this.#closed);
    if (APP_PARAMETERS.some((parameter) => parameter.id === id && parameter.governance !== "free")) throw new Error(`${id} is changed in ${this.#paths.settings} alone`);
    const input = (values: Readonly<Record<string, unknown>>): LayerInput => ({ layer: "operator", source: this.#paths.settings, values });
    const values = { ...this.#values, [id]: value };
    const applied = this.#store.apply([input(values)]);
    if (!applied.ok) throw new Error(applied.refusals.map(refusalText).join("; "));
    try {
      this.#keep(values);
    } catch (error) {
      this.#store.apply([input(this.#values)]);
      throw error;
    }
    this.#values = values;
    return this.shown;
  }

  #keep(values: Readonly<Record<string, unknown>>): void {
    if (this.#before !== null) this.#files.write(`${this.#paths.settings}.before`, this.#before);
    this.#before = null;
    this.#files.write(this.#paths.settings, `// The settings of JUNO's app. Change them in the app, or here while it is closed.\n${JSON.stringify({ schema: CONFIG_SCHEMA_VERSION, parameters: values }, null, 2)}\n`);
  }

  get place(): Place {
    try {
      return Kept.parse(JSON.parse(this.#files.read(this.#paths.place) ?? "null"));
    } catch {
      return NOWHERE;
    }
  }

  remember(place: unknown): Place {
    const kept = Kept.parse(place);
    this.#files.write(this.#paths.place, `${JSON.stringify(kept)}\n`);
    return kept;
  }
}
