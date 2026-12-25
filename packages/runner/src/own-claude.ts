import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { ProgramResult } from "../../mediated/src/index.js";
import { type PlatformPlaces, type PlatformSetup, platform } from "../../platform/src/index.js";
import { type Net, NotFetched, type Patience, ToldToEnd, download, forgetOthers } from "./own-download.js";
import { remembered } from "./own-memory.js";

/**
 * Claude's programs in one person's JUNO (R1; DECISIONS.md D-733, D-755): Anthropic's own, fetched from Anthropic after his
 * yes, at the versions JUNO names. They are a part of their own: JUNO is whole without them, and goes on fetching them by
 * itself when they do not come at once.
 */

/** Where they lie, once they are whole. */
export const claudeFolder = (at: PlatformPlaces): string => join(dirname(at.code), "claude-code");
const LOCK = "package-lock.json";
/** What they take at most while they come (measured 2026-12-25: 350 MB unpacked, 100 MB as they are fetched). */
export const CLAUDE_BYTES = 500e6;

/** THE Claude Agent SDK and Claude Code in `folder`; null when they are not whole. */
export function claudeIn(folder: string): { readonly sdk: string; readonly program: string } | null {
  const vendor = join(folder, "node_modules", "@anthropic-ai");
  const sdk = join(vendor, "claude-agent-sdk", "sdk.mjs");
  if (!existsSync(sdk)) return null;
  // Only the one program made for this machine is fetched.
  const [program] = readdirSync(vendor).filter((name) => name.startsWith("claude-code-")).flatMap((name) => ["claude", "claude.exe"].map((file) => join(vendor, name, file))).filter((path) => existsSync(path));
  return program === undefined ? null : { sdk, program };
}

const same = (one: string, other: string): boolean => existsSync(join(one, LOCK)) && readFileSync(join(one, LOCK), "utf8") === readFileSync(join(other, LOCK), "utf8");

/** Where the JUNO in `app` names the versions that are still to come; null when none are: he wants none and has none, or has these. `wants`: his word now; without it, his last. */
export function claudeNamed(at: PlatformPlaces, app: string, wants?: boolean): string | null {
  const folder = claudeFolder(at);
  const named = join(app, "dist", "claude-sdk", "program");
  const had = claudeIn(folder) !== null;
  if (!((wants ?? remembered(at).claude) === true || had) || !existsSync(named)) return null;
  return had && same(folder, named) ? null : named;
}

const Lock = z.object({ packages: z.record(z.string(), z.object({ resolved: z.url({ protocol: /^https$/ }).optional(), integrity: z.string().regex(/^sha512-[A-Za-z0-9+/=]+$/).optional(), os: z.array(z.string()).optional(), cpu: z.array(z.string()).optional(), dev: z.boolean().optional() })) });
export type ClaudePackage = { readonly place: string; readonly url: string; readonly sha512: string };

/** The packages of `named`'s list that this machine needs. The Agent SDK's second Claude Code, which JUNO never starts, is none. */
export function claudePackages(named: string, [system, cpu]: PlatformSetup["npm"]): readonly ClaudePackage[] {
  const { packages } = Lock.parse(JSON.parse(readFileSync(join(named, LOCK), "utf8")));
  return Object.entries(packages).flatMap(([place, each]) => {
    if (place === "" || each.dev === true || each.os?.includes(system) === false || each.cpu?.includes(cpu) === false || place.endsWith("-musl")) return [];
    if (each.os !== undefined && place.includes("/claude-agent-sdk-")) return [];
    if (each.resolved === undefined || each.integrity === undefined || !/^node_modules\/[A-Za-z0-9@._/-]+$/.test(place) || place.split("/").includes("..")) throw new Error(`the list of Claude's programs names ${place} without its place or its sum`);
    return [{ place, url: each.resolved, sha512: each.integrity.slice("sha512-".length) }];
  });
}

export type ClaudeIo = {
  readonly places: PlatformPlaces;
  readonly setup: PlatformSetup;
  run(program: string, argv: readonly string[]): Promise<ProgramResult>;
  readonly net: () => Promise<Net>;
  readonly patience: () => Promise<Patience>;
  readonly say: (line: string) => void;
};

const ready = (at: PlatformPlaces): string => `${claudeFolder(at)}.ready`;

/**
 * Fetches what `named` lists, and puts it together beside the folder it belongs in (`placeClaude` puts it there). Null when
 * it is ready; else why it is not, in words. What has come stays for the next time.
 */
export async function fetchClaude(io: ClaudeIo, named: string, told: AbortSignal): Promise<string | null> {
  const { places: at, setup, say } = io;
  if (claudeReady(at, dirname(dirname(dirname(named))))) return null;
  const fetching = `${claudeFolder(at)}.fetching`;
  const coming = `${claudeFolder(at)}.coming`;
  try {
    const packages = claudePackages(named, setup.npm);
    const file = ({ sha512 }: ClaudePackage): string => `${Buffer.from(sha512, "base64").toString("hex").slice(0, 32)}.tgz`;
    mkdirSync(fetching, { recursive: true, mode: 0o700 });
    forgetOthers(fetching, packages.map(file));
    const [net, patience] = [await io.net(), await io.patience()];
    for (const each of packages) await download({ what: "Claude's programs", url: each.url, to: join(fetching, file(each)), sum: { algorithm: "sha512", base64: each.sha512 } }, { net, patience, say, told });
    rmSync(coming, { recursive: true, force: true });
    // A package inside another's folder comes after it.
    for (const each of [...packages].sort((a, b) => a.place.length - b.place.length)) {
      told.throwIfAborted();
      const into = join(coming, ...each.place.split("/"));
      mkdirSync(into, { recursive: true, mode: 0o700 });
      const [program = "", ...argv] = setup.unpack(join(fetching, file(each)), into);
      // An npm package lies in one folder of its archive.
      const ran = await io.run(program, [...argv, "--strip-components=1"]);
      // It was right when it came: what was spoiled on the disk since comes anew.
      if (ran.code !== 0) rmSync(join(fetching, file(each)), { force: true });
      if (ran.code !== 0) throw new Error(`${each.place} could not be taken apart: ${ran.stderr.trim()}`);
    }
    const whole = claudeIn(coming);
    if (whole === null) throw new Error("the packages came, but not the programs JUNO starts");
    chmodSync(whole.program, 0o755);
    for (const name of ["package.json", LOCK]) copyFileSync(join(named, name), join(coming, name));
    told.throwIfAborted();
    rmSync(ready(at), { recursive: true, force: true });
    platform().files.replace(coming, ready(at));
    rmSync(fetching, { recursive: true, force: true });
    return null;
  } catch (error: unknown) {
    rmSync(coming, { recursive: true, force: true });
    if (error instanceof ToldToEnd) throw error;
    return error instanceof NotFetched ? error.message : `Claude's programs: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** He wants none of them: what has come and is not in place goes. */
export function forgetClaude(at: PlatformPlaces): void {
  for (const left of [ready(at), `${claudeFolder(at)}.fetching`]) rmSync(left, { recursive: true, force: true });
}

/** Puts what `fetchClaude` made ready for the JUNO in place where it belongs; whether there was anything. JUNO's service must not run then. */
export function placeClaude(at: PlatformPlaces): boolean {
  if (!claudeReady(at)) return false;
  rmSync(claudeFolder(at), { recursive: true, force: true });
  platform().files.replace(ready(at), claudeFolder(at));
  return true;
}
/** Whether Claude's programs lie ready for the JUNO in `app`. */
export const claudeReady = (at: PlatformPlaces, app: string = at.code): boolean => {
  const named = join(app, "dist", "claude-sdk", "program");
  return existsSync(named) && claudeIn(ready(at)) !== null && same(ready(at), named);
};
