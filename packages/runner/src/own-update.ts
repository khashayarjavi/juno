import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { defineParameter } from "../../config/src/index.js";
import type { ProgramResult } from "../../mediated/src/index.js";
import type { PlatformPlaces, PlatformSetup } from "../../platform/src/index.js";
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

const Remembered = z.object({ checked: z.iso.datetime().optional(), tried: z.string().optional() });
type Remembered = z.output<typeof Remembered>;
const memory = (at: PlatformPlaces): string => join(at.state, "update.json");
function remembered(at: PlatformPlaces): Remembered {
  try {
    return Remembered.parse(JSON.parse(readFileSync(memory(at), "utf8")));
  } catch {
    return {};
  }
}
const remember = (at: PlatformPlaces, more: Remembered): void => {
  writeFileSync(memory(at), `${JSON.stringify({ ...remembered(at), ...more })}\n`, { mode: 0o600 });
};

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
  readonly get: (url: string) => Promise<Response>;
  run(program: string, argv: readonly string[]): Promise<ProgramResult>;
  readonly now: () => number;
  readonly pid: number;
  /** How many bytes are free where `path` is or would be made. */
  room?(path: string): number;
};

/** The one place JUNO's update reaches the network: only the addresses under the release's own `from` are asked for (`fetchUpdate`). */
export const fromNetwork = (url: string): Promise<Response> => fetch(url);

/** Whether it is time to look again. */
export function updateDue(at: PlatformPlaces, hours: number, now: number): boolean {
  const { checked } = remembered(at);
  return releaseOf(at.code) !== null && !existsSync(join(base(at), "next")) && (checked === undefined || now - Date.parse(checked) >= hours * 3_600_000);
}

/** Looks for a newer JUNO and fetches it. `asked`: the person asked, so one that did not start before is tried again. */
export async function fetchUpdate(io: UpdateIo, asked: boolean): Promise<"none" | "ready"> {
  const { places: at, setup } = io;
  const here = releaseOf(at.code);
  if (here === null) throw new Error("this JUNO was built by hand and not installed by JUNO Setup, so it does not know where newer ones are");
  const next = join(base(at), "next");
  if (existsSync(join(next, "ready"))) return "ready";
  remember(at, { checked: new Date(io.now()).toISOString() });
  const published = Published.parse(await (await answered(io, `${here.from}/juno.json`)).json());
  if (published.version === here.version || (!asked && published.version === remembered(at).tried)) return "none";
  const target = published.targets[setup.target];
  if (target === undefined) throw new Error(`the newest JUNO has no download for this kind of computer (${setup.target})`);
  const refused = roomRefusal([{ path: next, bytes: target.room ?? 0 }], io.room ?? freeRoom);
  if (refused !== null) throw new Error(`${refused}. Nothing was changed`);
  const coming = `${next}.${String(io.pid)}`;
  const archive = `${coming}.tar.gz`;
  try {
    const { body } = await answered(io, `${here.from}/${target.file}`);
    if (body === null) throw new Error("the download was empty");
    const hash = createHash("sha256");
    const counted = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        hash.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(body), counted, createWriteStream(archive, { mode: 0o600 }));
    if (hash.digest("hex") !== target.sha256) throw new Error("the download is not what its list names, so JUNO does not use it. Try again in a minute");
    mkdirSync(coming, { mode: 0o700 });
    const [program = "", ...argv] = setup.unpack(archive, coming);
    const ran = await io.run(program, argv);
    if (ran.code !== 0) throw new Error(`the download could not be taken apart: ${ran.stderr.trim()}`);
    writeFileSync(join(coming, "ready"), "");
    // Another window's download may have come first: it is as good.
    if (!existsSync(next)) platform().files.replace(coming, next);
    return "ready";
  } finally {
    for (const left of [archive, coming]) rmSync(left, { recursive: true, force: true });
  }
}

async function answered(io: UpdateIo, url: string): Promise<Response> {
  const answer = await io.get(url);
  if (!answer.ok) throw new Error(`${new URL(url).host} answered ${String(answer.status)}`);
  return answer;
}

/** `juno update`: `--fetch` is JUNO's own, in the background, and says nothing to anybody. */
export async function runUpdate(args: readonly string[], io: UpdateIo, say: (text: string) => void): Promise<number> {
  const background = args.length === 1 && args[0] === "--fetch";
  if (args.length > 0 && !background) {
    say("usage: juno update");
    return 2;
  }
  try {
    const found = await fetchUpdate(io, !background);
    say(found === "none" ? "This is the newest JUNO." : "A newer JUNO is fetched. Close JUNO and open it again: it puts the newer one in place first.");
    return 0;
  } catch (error: unknown) {
    say(`juno update: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
