import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { parseJsonc } from "../../config/src/index.js";
import type { ProgramResult } from "../../mediated/src/index.js";
import { type EarlierJuno, type PlatformPlaces, displayLine, platform, temporaryFolder } from "../../platform/src/index.js";
import type { ServiceClient } from "../../service/src/index.js";
import type { DeskAnswer, DeskRequest, Talk } from "./own-desk.js";

/**
 * `juno move` (Phase 3A Increment 3A.7 item 5; D-736): brings over what an earlier JUNO on this computer holds, the one
 * inside WSL. Each project is added where it lies on Windows, at the trust level it had, after his yes to its grant; what
 * JUNO did in its copy goes back there first, as a branch, and what no commit held lands in a folder beside. His settings,
 * models, provider keys and packages come over by themselves. The journal comes over as a closed book: a conversation that
 * names places inside WSL cannot go on here. The earlier JUNO is only read, until he says that it may go; that is asked
 * only when everything came over and an AI has done its real task here. It may be run again: what is done is not done twice.
 */

const Files = z.array(z.object({ path: z.string(), base64: z.base64() }));
const Held = z.object({
  projects: z.array(z.object({ id: z.string().regex(/^[a-z][a-z0-9-]{0,59}$/), trust: z.string().nullable(), git: z.boolean(), head: z.string().nullable(), loose: Files.nullable() })),
  packages: z.array(z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,99}$/i), title: z.string(), everywhere: z.boolean(), projects: z.array(z.string()), files: Files })),
  settings: z.string().nullable(), models: z.string().nullable(), providers: z.string().nullable(),
  keys: z.array(z.object({ variable: z.string(), path: z.string(), key: z.string() })),
});
type Held = z.output<typeof Held>;
type HeldFiles = z.output<typeof Files>;
const Origins = z.record(z.string(), z.looseObject({ windows: z.string(), start: z.string().optional() }));
const SentBack = z.object({ status: z.string(), text: z.string() });
/** What came over already, by name. */
const Moved = z.object({ projects: z.array(z.string()), packages: z.array(z.string()), rest: z.boolean() });
type Moved = z.output<typeof Moved>;

export type MoveIo = {
  readonly places: PlatformPlaces;
  readonly earlier: EarlierJuno | null;
  readonly talk: Talk;
  run(program: string, argv: readonly string[]): Promise<ProgramResult>;
  /** Runs `program` with `input` on its standard input. */
  give(program: string, argv: readonly string[], input: string): Promise<ProgramResult>;
  connect(): Promise<ServiceClient>;
  /** What JUNO's own window does for a request (own-desk.ts). */
  desk(request: DeskRequest): Promise<DeskAnswer>;
  take(kind: string, place: string): Promise<string>;
  /** Why JUNO refuses the settings that are in place now; null when it takes them. */
  settingsRefused(): Promise<string | null>;
  /** Starts JUNO's service anew; why it did not start, or null. */
  restart(): Promise<string | null>;
  /** One real task on each AI that is set up; whether there is one and each did it. */
  tried(): Promise<boolean>;
  /** Where the person finds the files that no commit held. */
  readonly home: string;
};

export async function runMove(args: readonly string[], io: MoveIo): Promise<number> {
  const { earlier, talk } = io;
  if (args.length > 0) {
    talk.say("usage: juno move");
    return 2;
  }
  if (earlier === null) {
    talk.say("There is no earlier JUNO on this computer to bring anything over from.");
    return 1;
  }
  talk.say(`There is a JUNO in ${earlier.where} on this computer. JUNO can bring over its projects, settings, AI keys, packages and journal. You approve each project once more; nothing in ${earlier.where} is changed.\nType yes to bring them over, or press Enter to leave them (\`juno move\` asks again).`);
  if (((await talk.answer()) ?? "").trim().toLowerCase() !== "yes") return 1;
  try {
    return await move(io, earlier);
  } catch (error: unknown) {
    talk.say(`Not everything came over: ${error instanceof Error ? error.message : String(error)}\nThe JUNO in ${earlier.where} is as it was. \`juno move\` goes on from here.`);
    return 1;
  }
}

const memory = (at: PlatformPlaces): string => join(at.state, "moved.json");

async function move(io: MoveIo, earlier: EarlierJuno): Promise<number> {
  const { places: at, talk } = io;
  const moved: Moved = existsSync(memory(at)) ? Moved.parse(JSON.parse(readFileSync(memory(at), "utf8"))) : { projects: [], packages: [], rest: false };
  const remember = (): void => writeFileSync(memory(at), JSON.stringify(moved), { mode: 0o600 });
  talk.say(`Asking the JUNO in ${earlier.where} what it holds. This can take a minute...`);
  const [start = "", ...starting] = earlier.start;
  must(await io.run(start, starting), "it did not start");
  const [reader = "", ...reading] = earlier.read.argv;
  const held = Held.parse(JSON.parse(must(await io.give(reader, reading, readFileSync(earlier.read.input, "utf8")), "it could not be read")));
  const origins = existsSync(earlier.projects) ? Origins.parse(JSON.parse(readFileSync(earlier.projects, "utf8").replace(/^\uFEFF/, ""))) : {};
  /** What did not come over, in words: while there is any, the earlier JUNO is not offered to go. */
  const stays: string[] = [];

  if (!moved.rest) {
    await settingsMoved(io, held);
    mkdirSync(join(at.state, "from-earlier"), { recursive: true, mode: 0o700 });
    const [program = "", ...argv] = earlier.journal(join(at.state, "from-earlier", "journal.tar.gz"));
    must(await io.run(program, argv), "its journal could not be read");
    talk.say("Its journal is kept as it was, to look things up in. Its conversations do not go on here: start new ones.");
    moved.rest = true;
    remember();
  }
  const refused = await io.restart();
  if (refused !== null) throw new Error(`JUNO did not start again: ${refused}`);

  for (const project of held.projects.filter(({ id }) => !moved.projects.includes(id))) {
    const why = await projectMoved(io, earlier, project, origins[project.id]);
    if (why === null) {
      moved.projects.push(project.id);
      remember();
    } else {
      stays.push(`project ${project.id}`);
      talk.say(`Project ${project.id} did not come over: ${why}`);
    }
  }
  const client = await io.connect();
  try {
    for (const each of held.packages.filter(({ name }) => !moved.packages.includes(name))) {
      const why = await packageMoved(io, client, each, moved.projects);
      if (why === null) {
        moved.packages.push(each.name);
        remember();
      } else {
        stays.push(each.title);
        talk.say(`${displayLine(each.title)} did not come over: ${why}`);
      }
    }
  } finally {
    client.close();
  }
  if (held.packages.length > 0) talk.say("Packages with tools of their own ask for their keys, and for your approval, once more: /extensions in JUNO.");

  if (!(await io.tried())) {
    talk.say(`The JUNO in ${earlier.where} stays until an AI has done its real task here. Then \`juno move\` offers to take it away.`);
    return 0;
  }
  if (stays.length > 0) {
    talk.say(`The JUNO in ${earlier.where} stays, because this is still only there: ${stays.join(", ")}. \`juno move\` tries again.`);
    return 1;
  }
  return leave(io, earlier);
}

/** His settings, models, providers and their keys, where he set none here yet. A key is never shown. */
async function settingsMoved({ places: at, talk, settingsRefused }: MoveIo, held: Held): Promise<void> {
  const set = (path: string, field: string): boolean => {
    const read = existsSync(path) ? parseJsonc(readFileSync(path, "utf8")) : null;
    return read?.ok === true && Object.keys((read.value as Record<string, object | undefined>)[field] ?? {}).length > 0;
  };
  const put = (path: string, text: string): void => writeFileSync(path, text, { mode: 0o600 });
  if (held.settings !== null && !set(at.operatorConfig, "parameters")) {
    const before = existsSync(at.operatorConfig) ? readFileSync(at.operatorConfig, "utf8") : null;
    put(at.operatorConfig, held.settings);
    const why = await settingsRefused();
    if (why === null) talk.say("Your settings came over.");
    else {
      if (before === null) rmSync(at.operatorConfig);
      else put(at.operatorConfig, before);
      const kept = join(at.etc, "settings-of-the-earlier-juno.jsonc");
      put(kept, held.settings);
      talk.say(`Your settings did not come over, because this JUNO does not take them as they are (${why}). They are kept in ${kept}.`);
    }
  }
  if (held.models !== null && !set(at.models, "models")) put(at.models, held.models);
  if (held.providers !== null && !set(at.providers, "providers")) {
    const read = parseJsonc(held.providers);
    if (!read.ok) throw new Error(`its list of AI providers does not read: ${read.reason}`);
    mkdirSync(at.providerKeys, { recursive: true, mode: 0o700 });
    const keys = Object.fromEntries(held.keys.map(({ variable, path, key }) => {
      const file = join(at.providerKeys, basename(path.replaceAll("\\", "/")));
      put(file, key);
      return [variable, file];
    }));
    put(at.providers, `${JSON.stringify({ ...(read.value as object), keys }, null, 2)}\n`);
    if (held.keys.length > 0) talk.say(`Your AI keys came over (${String(held.keys.length)}).`);
  }
}

/** Brings one project over; null when it is here, or why not. */
async function projectMoved(io: MoveIo, earlier: EarlierJuno, project: Held["projects"][number], origin: { readonly windows: string; readonly start?: string | undefined } | undefined): Promise<string | null> {
  if (origin === undefined) return "it did not come from a folder on this computer.";
  if (!existsSync(origin.windows)) return `the folder it came from, ${displayLine(origin.windows)}, is no longer there.`;
  if (project.loose === null) return "it holds more than 200 MB of files that no commit has. Commit them there, or take out what you do not need.";
  if (project.git && (origin.start === undefined || project.head !== origin.start)) {
    const [program = "", ...argv] = earlier.sendBack(project.id);
    const sent = SentBack.parse(JSON.parse(must(await io.run(program, argv), "its commits could not be sent back")));
    if (sent.status !== "done") return sent.text;
    io.talk.say(sent.text);
  }
  const loose = project.loose.filter(({ path, base64 }) => {
    const there = join(origin.windows, ...path.split("/"));
    return !named(path) || !existsSync(there) || !readFileSync(there).equals(Buffer.from(base64, "base64"));
  });
  if (loose.length > 0) {
    const folder = join(io.home, `JUNO from ${earlier.where}`, project.id);
    const left = put(folder, loose);
    io.talk.say(`JUNO had ${String(loose.length)} changed or new files there that no commit holds. They are in ${folder}, so that nothing of yours is overwritten: copy over what you want to keep.`);
    if (left.length > 0) return `this computer has no place for files with these names: ${left.map(displayLine).join(", ")}.`;
  }
  const answer = await io.desk({ action: "add", place: origin.windows, name: project.id, ...(project.trust === null ? {} : { level: project.trust }) });
  io.talk.say(answer.text);
  return answer.status === "done" ? null : "you did not approve it.";
}

/** Brings one package over, on where it was on; null when it is here, or why not. */
async function packageMoved(io: MoveIo, client: ServiceClient, each: Held["packages"][number], projects: readonly string[]): Promise<string | null> {
  const ask = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const answer = await client.request(op, args);
    if (answer["ok"] !== true) throw new Error((answer["error"] as { message?: string } | undefined)?.message ?? "JUNO's service refused it");
    return answer["result"] as Record<string, unknown>;
  };
  const folder = mkdtempSync(join(temporaryFolder(), "juno-move-"));
  try {
    const left = put(join(folder, each.name), each.files);
    if (left.length > 0) return `this computer has no place for files with these names: ${left.map(displayLine).join(", ")}.`;
    const made = await ask("extensions.install", { upload: await io.take("folder", join(folder, each.name)) });
    const { hash } = made["package"] as { hash: string };
    if (each.everywhere) await ask("extensions.enable", { package: each.name, hash });
    else for (const project of each.projects.filter((id) => projects.includes(id))) await ask("extensions.enable", { package: each.name, hash, project });
    io.talk.say(`${displayLine(each.title)} came over.`);
    return null;
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Whether a file of this name can lie in a folder here, and nowhere else: names from elsewhere are not trusted. */
const named = (path: string): boolean => path.split("/").every((part) => part !== "" && part !== "." && part !== ".." && !/[\\\0]/.test(part) && (platform().files.programMark || (!/[<>:"|?*]|[. ]$/.test(part) && [...part].every((sign) => sign >= " "))));

/** Writes `files` below `folder`; the ones whose names cannot be there. */
function put(folder: string, files: HeldFiles): string[] {
  const left: string[] = [];
  for (const { path, base64 } of files) {
    if (!named(path)) {
      left.push(path);
      continue;
    }
    const file = join(folder, ...path.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from(base64, "base64"));
  }
  return left;
}

/** Everything is here: he says whether the earlier JUNO goes. */
async function leave({ talk, give, run }: MoveIo, earlier: EarlierJuno): Promise<number> {
  talk.say(`\nEverything is here now, and works. The JUNO in ${earlier.where} is no longer needed.\nType remove to take it away: its programs, its accounts, its copies of your projects and its journal there. ${earlier.where} itself, and everything else in it, stays. Or press Enter to keep it for now.`);
  if (((await talk.answer()) ?? "").trim().toLowerCase() !== "remove") {
    talk.say("It stays. `juno move` asks again.");
    return 0;
  }
  const [remover = "", ...removing] = earlier.remove.argv;
  const { left } = z.object({ left: z.array(z.string()) }).parse(JSON.parse(must(await give(remover, removing, readFileSync(earlier.remove.input, "utf8")), "it could not be taken away")));
  if (left.length > 0) throw new Error(`these places of it are still there: ${left.join(", ")}`);
  const [program = "", ...argv] = earlier.forget;
  must(await run(program, argv), "what it set up beside itself could not be taken away");
  talk.say(`The JUNO in ${earlier.where} is gone.`);
  return 0;
}

/** What a program printed; one that failed is an error, in its own last words. */
function must({ code, stdout, stderr }: ProgramResult, failed: string): string {
  if (code !== 0) throw new Error(`${failed} (${(stderr.trim() === "" ? stdout : stderr).trim().split(/\r?\n/).slice(-3).join(" / ")})`);
  return stdout;
}
