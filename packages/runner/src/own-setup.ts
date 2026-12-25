import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { ProgramResult } from "../../mediated/src/index.js";
import { type FoundConfinement, type PlatformPlaces, type PlatformSetup, type SetupFile, folderRemoved, freeRoom, roomRefusal, sealedFolderRemoved, platform, type OpensIn } from "../../platform/src/index.js";
import { withApprovalKey } from "./approval-key.js";
import type { Talk } from "./own-desk.js";
import { makeOwnFolders } from "./own-service.js";
import { rememberTried } from "./own-update.js";

/**
 * `juno setup` (Phase 3A Increment 3A.7; D-733): sets JUNO up, or a newer JUNO in its place, for one person, on every
 * system the same way. The one file the person starts brings a folder `next` with the new JUNO, its Node.js and OpenCode,
 * and runs this from there. It asks one question, and an update asks none. Everything it writes is in JUNO's own folder,
 * but the files that start JUNO. A newer JUNO that does not start is taken back, and the one before it goes on.
 */

/** The parts the download brings, each swapped as a whole, in the order that fails first while another window uses one. */
const PARTS = ["node", "app", "opencode"] as const;

export type SetupIo = {
  readonly places: PlatformPlaces;
  readonly setup: PlatformSetup;
  /** The folder this JUNO runs from: the download's, or JUNO's own when setup is run again. */
  readonly from: string;
  readonly talk: Talk;
  run(program: string, argv: readonly string[]): Promise<ProgramResult>;
  /** What this machine holds an AI's program with now, tried with the parts in `parts`. */
  confinement(parts: string): Promise<FoundConfinement>;
  /** Asks JUNO's running service to stop, and waits; whether none runs any more. */
  stop(): Promise<boolean>;
  /** Whether an AI is at work now. */
  busy(): Promise<boolean>;
  /** approval.method, as the operator's settings say. */
  approvalSetting(): Promise<string>;
  keptKeyLine(): string;
  /** Whether Claude Code is signed in; its own sign-in, whose exit code it answers. */
  signedIn(): Promise<boolean>;
  signIn(): Promise<number>;
  /** Offers to bring over what an earlier JUNO on this computer holds (own-move.ts); null where there is none. */
  readonly move: (() => Promise<unknown>) | null;
  /** How many bytes are free where `path` is or would be made. */
  room?(path: string): number;
  now(): Date;
};

class SetupStopped extends Error {}

export const base = (at: PlatformPlaces): string => dirname(at.code);
/** Where Anthropic's own programs lie, once they were fetched. */
export const claudeFolder = (at: PlatformPlaces): string => join(base(at), "claude-code");
const JUNO = join("dist", "runner", "src", "juno.js");

export async function runSetup(args: readonly string[], io: SetupIo): Promise<number> {
  const update = args.length === 1 && args[0] === "--update";
  const { talk } = io;
  if (args.length > 0 && !update) {
    talk.say("usage: juno setup");
    return 2;
  }
  try {
    const refused = io.setup.refusal();
    if (refused !== null) throw new SetupStopped(`${refused}. Nothing was changed.`);
    return await (update ? updated(io) : settled(io));
  } catch (error: unknown) {
    if (!(error instanceof SetupStopped)) throw error;
    talk.say(error.message);
    return 1;
  }
}

/** What Claude's programs take at most while they come (measured 2026-12-25: 680 MB unpacked, and 200 MB as they are fetched). */
const CLAUDE_BYTES = 900e6;

/** How much a folder holds, in bytes. */
const held = (folder: string): number => readdirSync(folder, { recursive: true, withFileTypes: true }).reduce((sum, each) => sum + (each.isFile() ? statSync(join(each.parentPath, each.name)).size : 0), 0);

/** Stops before anything is changed when the drive has no room for it (D-750). All of it is written in JUNO's own folder. */
function roomChecked(io: SetupIo, claude: boolean): void {
  const root = base(io.places);
  const parts = io.from === root ? 0 : PARTS.filter((part) => existsSync(join(io.from, part))).reduce((sum, part) => sum + held(join(io.from, part)), 0);
  const refused = roomRefusal([{ path: root, bytes: parts + (claude ? CLAUDE_BYTES : 0) }], io.room ?? freeRoom);
  if (refused !== null) throw new SetupStopped(`${refused}. Nothing was changed. Make room there, then open JUNO Setup again.`);
}

/** Puts a downloaded update in place. Exit 1: not now, and the JUNO that is there goes on. */
async function updated(io: SetupIo): Promise<number> {
  if (await io.busy()) {
    io.talk.say("A newer JUNO is ready. JUNO puts it in place the next time you open it and no AI is at work.");
    return 1;
  }
  roomChecked(io, claudeWanted(io, false) !== null);
  io.talk.say("Putting the newer JUNO in place...");
  // Whatever comes of it, this download is not tried again.
  rememberTried(io.places, join(io.from, "app"));
  rmSync(join(io.from, "ready"), { force: true });
  await placed(io, null);
  return 0;
}

async function settled(io: SetupIo): Promise<number> {
  const { places: at, setup, talk } = io;
  const fresh = !existsSync(at.engines);
  const hasClaude = claudeIn(claudeFolder(at)) !== null;
  talk.say(fresh ? `JUNO Setup installs JUNO for you alone, in ${base(at)}.` : `JUNO Setup brings your JUNO in ${base(at)} up to date and keeps everything you have.`);
  if (fresh) for (const paragraph of setup.before) talk.say(`\n${paragraph}`);
  let held = await io.confinement(join(io.from, "app", "parts"));
  const administrator = held.level === "strong" ? null : setup.administrator({ ...at, code: join(io.from, "app") });
  if (administrator !== null) talk.say(`\nThis computer does not yet let a person's own programs make a sandbox, and without one JUNO starts no AI. An administrator allows it once, and you are asked for the password. ${administrator.says}`);
  if (!hasClaude) talk.say("\nJUNO can also run Claude on your own Claude plan. That needs two programs of Anthropic's, the Claude Agent SDK and Claude Code, under Anthropic's terms (https://www.anthropic.com/legal/consumer-terms). JUNO fetches them from Anthropic only if you say yes, and you then sign in to Claude in your browser.");
  let claude = hasClaude;
  if (fresh || !hasClaude || administrator !== null) {
    talk.say(hasClaude ? "\nType yes to go on, or press Enter to stop." : "\nType yes for JUNO with Claude, no for JUNO without it, or press Enter to stop.");
    const answer = await answered(talk, hasClaude ? ["yes"] : ["yes", "no"]);
    if (answer === null) throw new SetupStopped("Nothing was changed.");
    claude = answer === "yes";
  }
  roomChecked(io, claudeWanted(io, claude) !== null);
  if (administrator !== null) {
    for (const [program = "", ...argv] of administrator.steps) {
      const ran = await io.run(program, argv);
      if (ran.code !== 0) {
        talk.say(`That did not work: ${lastLines(ran)}`);
        break;
      }
    }
    held = await io.confinement(join(io.from, "app", "parts"));
  }
  const opens = await placed(io, claude);
  talk.say(held.level === "strong" ? `\nYour AIs are held at level Strong: ${held.how}.` : `\nJUNO is installed, but starts no AI on this computer: nothing here holds an AI's program (level Basic${held.why === null ? "" : `: ${held.why}`}).`);
  if (claudeIn(claudeFolder(at)) !== null && held.level === "strong" && !(await io.signedIn())) {
    talk.say("\nNow sign in to Claude, in Claude Code's own words. JUNO passes them on, and reads and keeps none of it.");
    if ((await io.signIn()) !== 0) talk.say("Claude is not signed in yet. `juno claude-login` asks again.");
  }
  // An earlier JUNO's keys bring AIs with them, and its own end is tried there.
  if (io.move !== null && held.level === "strong") await io.move();
  else if (held.level === "strong") await tried(io);
  talk.say(`\nJUNO is set up. From now on, ${setup.opens[opens]}.${opens === "terminal" ? " In JUNO, /add brings a project in and /keys adds an AI's key." : ""}`);
  return 0;
}

/** The person's answer, one of `words`; null when he presses Enter or there is no one to ask. */
async function answered(talk: Talk, words: readonly string[]): Promise<string | null> {
  for (;;) {
    const typed = (await talk.answer())?.trim().toLowerCase() ?? "";
    if (typed === "" || words.includes(typed)) return typed === "" ? null : typed;
    talk.say(`Type ${words.join(" or ")}, or press Enter to stop.`);
  }
}

/** Puts the programs in place, writes what is missing and starts JUNO; `claude`: whether he wants it, null for an update. Answers how JUNO opens from now on. */
async function placed(io: SetupIo, claude: boolean | null): Promise<OpensIn> {
  const { places: at, talk } = io;
  const root = base(at);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!(await io.stop())) throw new SetupStopped("JUNO's service is still stopping, so nothing was changed. Open JUNO Setup again in a minute.");
  const swapped: string[] = [];
  const back = (): void => {
    for (const part of swapped.reverse()) {
      rmSync(join(root, part), { recursive: true, force: true });
      if (existsSync(join(root, `${part}.previous`))) platform().files.replace(join(root, `${part}.previous`), join(root, part));
    }
  };
  if (io.from !== root) {
    talk.say("\nPutting JUNO in place...");
    try {
      for (const part of PARTS) if (existsSync(join(io.from, part))) swapped.push(swap(root, part, join(io.from, part)));
    } catch (error: unknown) {
      back();
      await started(io);
      throw new SetupStopped(`JUNO could not replace its own files (${error instanceof Error ? error.message : String(error)}). Close every other JUNO window and open JUNO Setup again. The JUNO you had is as it was.`);
    }
  }
  makeOwnFolders(at);
  if (claude !== false) await fetchClaude(io, claude === true);
  await settingsWritten(io);
  const opens = await opensIn(io);
  const files = io.setup.files(at, opens);
  for (const file of files) written(file);
  // What opened JUNO another way goes, so that it stands among his programs once.
  for (const path of io.setup.outside(at)) if (!files.some((file) => file.path.startsWith(path))) rmSync(path, { recursive: true, force: true });
  const menu = io.setup.menu(at, opens);
  if (menu !== null) {
    const [program = "", ...argv] = menu.add;
    if ((await io.run(program, argv)).code !== 0) for (const file of menu.instead) written(file);
  }
  talk.say("Starting JUNO...");
  const said = await started(io);
  if (said !== null) {
    const before = swapped.length > 0 && existsSync(join(root, "app.previous"));
    back();
    const again = before ? await started(io) : null;
    throw new SetupStopped(`The new JUNO did not start: ${said}\n${before ? (again === null ? "The JUNO you had is back, and runs." : "The JUNO you had is back.") : "Your files were not touched."}`);
  }
  // Windows keeps a program's file while another JUNO window still runs from it. Then the next update, or the uninstall, takes it.
  for (const part of swapped) await folderRemoved(join(root, `${part}.previous`));
  return opens;
}

/** THE answer to how JUNO opens here (D-1021): in its window where the JUNO in place has one and this system can show it. */
async function opensIn({ places: at, setup, run }: SetupIo): Promise<OpensIn> {
  const window = setup.window(at.code);
  return existsSync(window) && (await run(window, ["--check"])).code === 0 ? "window" : "terminal";
}

/** The part of JUNO at `next` takes its place, and the one before it stands beside it until the new one has started. */
function swap(root: string, part: string, next: string): string {
  const [path, previous, coming] = [join(root, part), join(root, `${part}.previous`), join(root, `${part}.coming`)];
  for (const left of [previous, coming]) rmSync(left, { recursive: true, force: true });
  // Setup itself runs from the download, so nothing of it is moved away.
  cpSync(next, coming, { recursive: true, verbatimSymlinks: true });
  if (existsSync(path)) platform().files.replace(path, previous);
  try {
    platform().files.replace(coming, path);
  } catch (error: unknown) {
    if (existsSync(previous)) platform().files.replace(previous, path);
    throw error;
  }
  return part;
}

/** Starts JUNO's service as the JUNO in place does it; null once it answers, or why it does not. */
export async function started({ places: at, run }: Pick<SetupIo, "places" | "run">): Promise<string | null> {
  if (!existsSync(join(at.code, JUNO))) return "there was no JUNO before";
  const ran = await run(at.node, [join(at.code, JUNO), "up"]);
  return ran.code === 0 ? null : lastLines(ran);
}

const lastLines = ({ stdout, stderr }: ProgramResult): string => `${stdout}\n${stderr}`.trim().split(/\r?\n/).slice(-8).join("\n");

/** THE Claude Agent SDK and Claude Code in `folder`, as npm laid them out; null when they are not whole. */
export function claudeIn(folder: string): { readonly sdk: string; readonly program: string } | null {
  const vendor = join(folder, "node_modules", "@anthropic-ai");
  const sdk = join(vendor, "claude-agent-sdk", "sdk.mjs");
  if (!existsSync(sdk)) return null;
  // npm fetches the one program made for this machine.
  const [program] = readdirSync(vendor).filter((name) => name.startsWith("claude-code-")).flatMap((name) => ["claude", "claude.exe"].map((file) => join(vendor, name, file))).filter((path) => existsSync(path));
  return program === undefined ? null : { sdk, program };
}

const LOCK = "package-lock.json";

/** Where the JUNO that is coming names the versions of Claude's programs, when they are to be fetched; null when not: he wants none and has none, or has these. */
function claudeWanted({ places: at, from }: SetupIo, wanted: boolean): string | null {
  const folder = claudeFolder(at);
  const named = join(from, "app", "dist", "claude-sdk", "program");
  const had = claudeIn(folder) !== null;
  if ((!wanted && !had) || !existsSync(named)) return null;
  return had && readFileSync(join(folder, LOCK), "utf8") === readFileSync(join(named, LOCK), "utf8") ? null : named;
}

/** Fetches Claude's programs at the versions this JUNO names, when they are wanted or were there; what is there stays until then. */
async function fetchClaude(io: SetupIo, wanted: boolean): Promise<void> {
  const { places: at, talk } = io;
  const folder = claudeFolder(at);
  const named = claudeWanted(io, wanted);
  if (named === null) return;
  const had = claudeIn(folder) !== null;
  talk.say("Fetching Claude's programs from Anthropic (about 300 MB)...");
  const coming = `${folder}.coming`;
  rmSync(coming, { recursive: true, force: true });
  mkdirSync(coming, { mode: 0o700 });
  for (const file of ["package.json", LOCK]) cpSync(join(named, file), join(coming, file));
  const ran = await io.run(at.node, [join(dirname(at.node), "node_modules", "npm", "bin", "npm-cli.js"), "ci", "--prefix", coming, "--cache", join(coming, "cache"), "--ignore-scripts", "--no-audit", "--no-fund"]);
  if (ran.code !== 0 || claudeIn(coming) === null) {
    rmSync(coming, { recursive: true, force: true });
    talk.say(`Claude's programs could not be fetched: ${lastLines(ran)}\n${had ? "Claude stays as it was." : "JUNO goes on without Claude. Run `juno setup` to try again."}`);
    return;
  }
  rmSync(join(coming, "cache"), { recursive: true, force: true });
  // The SDK brings a second Claude Code of its own, which JUNO never starts.
  const vendor = join(coming, "node_modules", "@anthropic-ai");
  for (const name of readdirSync(vendor)) if (name.startsWith("claude-agent-sdk-")) rmSync(join(vendor, name), { recursive: true, force: true });
  rmSync(folder, { recursive: true, force: true });
  platform().files.replace(coming, folder);
}

/** The program of engine open in JUNO's own folder; null when this JUNO brings none (R1). */
const openCodeIn = (at: PlatformPlaces): string | null => ["opencode", "opencode.exe"].map((name) => join(at.openCodePrefix, name)).find((path) => existsSync(path)) ?? null;

/** Writes the settings that are missing, the engines as they are now, and the approval key. What the person set stays. */
async function settingsWritten(io: SetupIo): Promise<void> {
  const { places: at } = io;
  const make = (path: string, text: string): void => {
    if (!existsSync(path)) writeFileSync(path, text, { mode: 0o600, flag: "wx" });
  };
  const program = openCodeIn(at);
  const claude = claudeIn(claudeFolder(at));
  const engines = {
    ...(program === null ? {} : { open: { program, providers: at.providers } }),
    ...(claude === null ? {} : { "claude-sdk": { ...claude, home: at.agentHome } }),
  };
  writeFileSync(at.engines, `// JUNO's engines. JUNO Setup writes this file.\n${JSON.stringify({ schema: 1, exchange: at.exchange, engines }, null, 2)}\n`, { mode: 0o600 });
  make(at.operatorConfig, '// Your JUNO settings. JUNO made this file once and never changes it.\n{\n  "schema": 1,\n  "parameters": {}\n}\n');
  make(at.models, '// Your model catalogue: /keys in JUNO adds its entries here.\n{ "schema": 1, "models": {} }\n');
  make(at.providers, '// Your providers: /keys in JUNO writes this file.\n{ "schema": 1, "providers": {}, "keys": {} }\n');
  make(at.anchorPin, `${JSON.stringify({ url: null, journals: [{ path: at.journal, recovery_epoch: io.now().toISOString() }] })}\n`);
  await approvalKeyMade(io);
}

/** The key the person approves with: the system's own where it has one and he allows it, else the one JUNO keeps (D-732). */
async function approvalKeyMade(io: SetupIo): Promise<void> {
  const { places: at, talk } = io;
  const there = existsSync(at.operatorKey) ? readFileSync(at.operatorKey, "utf8") : "";
  const setting = await io.approvalSetting();
  const approver = setting === "kept" ? null : io.setup.approver(at);
  let line: string | null = null;
  if (approver !== null) {
    if (there === "") talk.say("The key you approve with is made now. If a window asks for it, allow it (with your PIN, fingerprint or face, or with OK; leave \"Require a password with this key\" empty).");
    const [program = "", ...argv] = approver.key(setting);
    const ran = await io.run(program, argv);
    if (ran.code === 0) line = (JSON.parse(ran.stdout) as { line: string }).line;
    else if (there === "") talk.say(`Your computer's own key was not made (${ran.stderr.trim() || "it was not allowed"}), so JUNO keeps one in your account and asks for your yes in its own window. \`juno setup\` tries again.`);
    // A key that is there already goes on: a screen that is locked for a moment changes nothing.
    else return;
  }
  const next = withApprovalKey(there, line ?? io.keptKeyLine());
  if (next !== there) writeFileSync(at.operatorKey, next, { mode: 0o600 });
}

function written(file: SetupFile): void {
  const { path, mode } = file;
  if ("text" in file && existsSync(path) && readFileSync(path, "utf8") === file.text) return;
  mkdirSync(dirname(path), { recursive: true });
  // Put in the old one's place, never written into it: a shell may be reading it.
  const coming = join(dirname(path), `.${basename(path)}.coming`);
  if ("text" in file) writeFileSync(coming, file.text, { mode });
  else {
    copyFileSync(file.from, coming);
    chmodSync(coming, mode);
  }
  platform().files.replace(coming, path);
}

/** One small real task on each engine that is set up (D-667), by the JUNO in place; whether there is one and each did it. A failure is said, and stops nothing. */
export async function tried({ places: at, run, talk }: Pick<SetupIo, "places" | "run" | "talk">): Promise<boolean> {
  talk.say("\nTrying one small real task with each AI you have set up...");
  const ran = await run(at.node, [join(at.code, JUNO), "doctor", "--tasks"]);
  let tasks: readonly { readonly check: string; readonly passed: boolean | null; readonly says: string; readonly fix: string | null }[];
  try {
    tasks = JSON.parse(ran.stdout) as typeof tasks;
  } catch {
    talk.say(`JUNO could not try one: ${lastLines(ran)}`);
    return false;
  }
  const set = tasks.filter(({ passed }) => passed !== null);
  if (set.length === 0) talk.say("No AI is set up yet, so there was none to try. /keys in JUNO adds one.");
  for (const { check, passed, says, fix } of set) talk.say(passed === true ? `It works: ${says}.` : `Not yet: ${check}: ${says.replace(/\.$/, "")}.${fix === null ? "" : ` To fix it: ${fix}.`}`);
  return set.length > 0 && set.every(({ passed }) => passed === true);
}

/**
 * `juno uninstall`: takes JUNO away. The person says whether his history, settings and keys go too. His projects lie in
 * folders of his own, and are never touched. The last of it, the program that runs this, is taken away by the `juno`
 * command once this has ended.
 */
export async function runUninstall(args: readonly string[], io: SetupIo): Promise<number> {
  const { places: at, setup, talk } = io;
  if (args.length > 0) {
    talk.say("usage: juno uninstall");
    return 2;
  }
  const root = base(at);
  talk.say(`This takes JUNO away: its programs, its place in your menu, and Claude's sign-in in JUNO. Your projects are in your own folders and stay as they are.\nType keep to keep your JUNO history, settings, packages and AI keys in ${root} for another time, all to remove those too, or press Enter to go back.`);
  const answer = await answered(talk, ["keep", "all"]);
  if (answer === null) {
    talk.say("Nothing was changed.");
    return 1;
  }
  if (!(await io.stop())) {
    talk.say("JUNO's service is still stopping, so nothing was changed. Try again in a minute.");
    return 1;
  }
  const menu = setup.menu(at, "terminal");
  const programs = [...(menu === null ? [] : [menu.remove]), ...(answer === "all" ? [setup.approver(at)?.forget ?? []] : [])].filter((argv) => argv.length > 0);
  for (const [program = "", ...argv] of programs) await io.run(program, argv);
  // What runs this, and the command that called it, go last.
  const last = new Set([dirname(at.node), dirname(at.command)].map((path) => basename(path)));
  for (const path of [...setup.outside(at), ...(menu?.instead ?? []).map((file) => file.path)]) rmSync(path, { recursive: true, force: true });
  const kept = answer === "all" ? new Set<string>() : new Set([at.state, at.etc, at.extensions].map((path) => basename(path)));
  // A folder of projects that holds something is the person's, whatever was answered.
  if (existsSync(at.workspace) && readdirSync(at.workspace).length > 0) kept.add(basename(at.workspace));
  const stays: string[] = [];
  for (const name of readdirSync(root)) if (!last.has(name) && !kept.has(name) && !(await sealedFolderRemoved(join(root, name)))) stays.push(name);
  writeFileSync(join(root, "leave"), "");
  if (stays.length > 0) {
    talk.say(`JUNO is gone, but your computer did not let go of ${stays.map((name) => join(root, name)).join(", ")}: another program has a file there open. You can delete it once that program is closed.`);
    return 0;
  }
  talk.say(kept.size === 0 ? "JUNO is gone, and left nothing behind." : `JUNO is gone. What it kept for you is in ${root}: ${[...kept].filter((name) => existsSync(join(root, name)) && statSync(join(root, name)).isDirectory()).join(", ")}.`);
  return 0;
}
