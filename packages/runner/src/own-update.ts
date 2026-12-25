import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { defineParameter } from "../../config/src/index.js";
import type { ProgramResult } from "../../mediated/src/index.js";
import type { PlatformPlaces, PlatformSetup } from "../../platform/src/index.js";
import { claudeNamed, fetchClaude } from "./own-claude.js";
import { type Net, type Patience, ToldToEnd, alone, download, fetchText, fetchingEnded, forgetOthers } from "./own-download.js";
import { remember, remembered } from "./own-memory.js";
import { base } from "./own-setup.js";
import { freeRoom, platform, roomRefusal } from "../../platform/src/index.js";

/**
 * How a JUNO installed for one person brings itself up to date (Phase 3A Increment 3A.7; D-734). While JUNO is open, a
 * program of its own asks, at most once in `update.check_hours`, whether there is a newer JUNO where this one came from,
 * and fetches it beside the one that runs: nothing waits for it. The next time JUNO is opened and no AI is at work, the
 * `juno` command has the newer JUNO put itself in place (`juno setup --update`). A download is used only when it is whole
 * and exactly what its list names.
 */

export const UPDATE_AUTOMATIC = defineParameter({
  id: "update.automatic",
  type: "boolean",
  default: true,
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "Whether JUNO looks for a newer JUNO by itself and puts it in place the next time it is opened. When off, `juno update` does it when you ask.",
});
export const UPDATE_CHECK_HOURS = defineParameter({
  id: "update.check_hours",
  type: "integer",
  range: { min: 1, max: 8_760 },
  default: 24,
  unit: "hours",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "How long JUNO waits, after it looked for a newer JUNO, before it looks again by itself.",
});
export const UPDATE_PARAMETERS = Object.freeze([UPDATE_AUTOMATIC, UPDATE_CHECK_HOURS]);

/** `release.json` in a packed JUNO: which JUNO it is, and where newer ones are. A JUNO built by hand has none, and never updates itself. */
export const Release = z.strictObject({ version: z.string().regex(/^[0-9a-f]{40}$/), from: z.url({ protocol: /^https$/ }) });
/** `juno.json` where JUNO is published: the newest version, and its download for each kind of machine. */
export const Published = z.object({ version: z.string().regex(/^[0-9a-f]{40}$/), targets: z.record(z.string(), z.object({ file: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/), sha256: z.string().regex(/^[0-9a-f]{64}$/), /** How many bytes fetching it and putting it in place take, at most; a list from before D-750 has none. */ room: z.int().positive().optional() })) });

/** Which JUNO lies in `app`; null for one built by hand. */
export function releaseOf(app: string): z.output<typeof Release> | null {
  const file = join(app, "release.json");
  return existsSync(file) ? Release.parse(JSON.parse(readFileSync(file, "utf8"))) : null;
}

/** An update that is put in place is not fetched again when it did not start: only the one after it is. */
export function rememberTried(at: PlatformPlaces, app: string): void {
  const release = releaseOf(app);
  if (release !== null) remember(at, { tried: release.version });
}

export type UpdateIo = {
  readonly places: PlatformPlaces;
  readonly setup: PlatformSetup;
  readonly net: () => Promise<Net>;
  readonly patience: () => Promise<Patience>;
  run(program: string, argv: readonly string[]): Promise<ProgramResult>;
  readonly now: () => number;
  /** How many bytes are free where `path` is or would be made. */
  room?(path: string): number;
};

/** Whether it is time to look again. */
export function updateDue(at: PlatformPlaces, hours: number, now: number): boolean {
  const { checked } = remembered(at);
  return releaseOf(at.code) !== null && !existsSync(join(base(at), "next")) && (checked === undefined || now - Date.parse(checked) >= hours * 3_600_000);
}

/** Looks for a newer JUNO and fetches it. `asked`: the person asked, so one that did not start before is tried again. */
export async function fetchUpdate(io: UpdateIo, asked: boolean, told: AbortSignal, say: (line: string) => void = () => undefined): Promise<"none" | "ready"> {
  const { places: at, setup } = io;
  const here = releaseOf(at.code);
  if (here === null) throw new Error("this JUNO was built by hand and not installed by JUNO Setup, so it does not know where newer ones are");
  const next = join(base(at), "next");
  if (existsSync(join(next, "ready"))) return "ready";
  remember(at, { checked: new Date(io.now()).toISOString() });
  const [net, patience] = [await io.net(), await io.patience()];
  const published = Published.parse(JSON.parse(await fetchText(`${here.from}/juno.json`, { net, patience, say, told })));
  if (published.version === here.version || (!asked && published.version === remembered(at).tried)) return "none";
  const target = published.targets[setup.target];
  if (target === undefined) throw new Error(`the newest JUNO has no download for this kind of computer (${setup.target})`);
  const refused = roomRefusal([{ path: next, bytes: target.room ?? 0 }], io.room ?? freeRoom);
  if (refused !== null) throw new Error(`${refused}. Nothing was changed`);
  const fetching = `${next}.fetching`;
  mkdirSync(fetching, { recursive: true, mode: 0o700 });
  forgetOthers(fetching, [target.file]);
  const archive = join(fetching, target.file);
  await download({ what: "The newer JUNO", url: `${here.from}/${target.file}`, to: archive, sum: { algorithm: "sha256", base64: Buffer.from(target.sha256, "hex").toString("base64") } }, { net, patience, say, told });
  const coming = `${next}.coming`;
  try {
    rmSync(coming, { recursive: true, force: true });
    mkdirSync(coming, { mode: 0o700 });
    const [program = "", ...argv] = setup.unpack(archive, coming);
    const ran = await io.run(program, argv);
    // What is right and yet cannot be taken apart is no use another time.
    if (ran.code !== 0) rmSync(fetching, { recursive: true, force: true });
    if (ran.code !== 0) throw new Error(`the download could not be taken apart: ${ran.stderr.trim()}`);
    told.throwIfAborted();
    writeFileSync(join(coming, "ready"), "");
    rmSync(next, { recursive: true, force: true });
    platform().files.replace(coming, next);
  } finally {
    rmSync(coming, { recursive: true, force: true });
  }
  rmSync(fetching, { recursive: true, force: true });
  return "ready";
}

/** Claude's programs for the JUNO that comes next, or for this one where they did not come at once: "none", when nothing is to come. */
export async function fetchClaudeToo(io: UpdateIo, told: AbortSignal, say: (line: string) => void): Promise<string | null | "none"> {
  const next = join(base(io.places), "next", "app");
  const named = claudeNamed(io.places, existsSync(join(dirname(next), "ready")) ? next : io.places.code);
  return named === null ? "none" : fetchClaude({ ...io, say }, named, told);
}

/** `juno update`: `--fetch` and `--claude` (Claude's programs alone) are JUNO's own, in the background, and say nothing to anybody. */
export async function runUpdate(args: readonly string[], io: UpdateIo, say: (text: string) => void): Promise<number> {
  const only = args[0];
  if (args.length > 1 || (only !== undefined && !["--fetch", "--claude"].includes(only))) {
    say("usage: juno update");
    return 2;
  }
  const juno = base(io.places);
  // What JUNO fetches by itself makes way for him: it ends, and this goes on from what it had.
  if (only === undefined && !(await fetchingEnded(juno))) {
    say("juno update: JUNO is still putting away what it fetched by itself. Try again in a minute.");
    return 1;
  }
  let code = 0;
  const tried = async (work: () => Promise<string | null>): Promise<void> => {
    try {
      const said = await work();
      if (said !== null) say(said);
    } catch (error: unknown) {
      if (error instanceof ToldToEnd) throw error;
      say(`juno update: ${error instanceof Error ? error.message : String(error)}`);
      code = 1;
    }
  };
  try {
    const came = await alone(juno, async (told) => {
      if (only !== "--claude") await tried(async () => ((await fetchUpdate(io, only === undefined, told, say)) === "none" ? "This is the newest JUNO." : "A newer JUNO is fetched. Close JUNO and open it again: it puts the newer one in place first."));
      // They come whether or not there is a newer JUNO, or an answer about one.
      await tried(async () => {
        const claude = await fetchClaudeToo(io, told, say);
        if (claude === "none") return null;
        if (claude !== null) throw new Error(claude);
        return "Claude's programs are here. JUNO puts them in place when you open it.";
      });
      return code;
    });
    if (came === null) say("juno update: another JUNO is fetching now");
    return came ?? 1;
  } catch (error: unknown) {
    if (!(error instanceof ToldToEnd)) throw error;
    say(`juno update: ${error.message}`);
    return 1;
  }
}
