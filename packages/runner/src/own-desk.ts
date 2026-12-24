import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import { runMachineProgram } from "../../mediated/src/index.js";
import { displayLine, platform, temporaryFolder } from "../../platform/src/index.js";
import { type ApprovalMethod, type DraftAnswer, type ServiceClient, approvalWords, connectService } from "../../service/src/index.js";
import { runExtensionsCommand } from "./extensions.js";
import { signKept } from "./kept-key.js";
import { INSTALL_LAYOUT } from "./layout.js";
import { operatorSettings } from "./settings.js";

/**
 * What the person does outside a conversation (add a project, approve a grant, pick a package), in JUNO's own window,
 * (Phase 3A Increment 3A.7; D-732). It is a thin client of the Service API: the service writes each draft and its words,
 * and verifies each signature.
 */

/** What the terminal app asks for: its action, and what that one needs. */
export type DeskRequest = Readonly<Record<string, string>>;
/** What came of it; `upload`: the id a package's files arrived in JUNO under. */
export type DeskAnswer = { readonly status: "done" | "cancelled" | "problem"; readonly text: string; readonly project: string | null; readonly upload: string | null };

/** JUNO's window, as the desk uses it. */
export type Talk = {
  say(line: string): void;
  /** The person's next line; an empty one goes back. */
  answer(): Promise<string | null>;
};

export type Signed = { readonly signature: string } | { readonly declined: true };
export type DeskIo = {
  connect(): Promise<ServiceClient>;
  /** Signs with the person's key, as `method` lets him; a failure is thrown, in words he can act on. */
  sign(method: ApprovalMethod, bytes: Buffer, draft: DraftAnswer): Promise<Signed>;
  /** Puts a folder or zip file in the packages' inbox; the id it arrived under. */
  take(kind: string, place: string): Promise<string>;
  /** Whether a backslash parts folders here (Windows), and is no mark before a strange character. */
  readonly backslashParts: boolean;
  readonly home: string;
  /** The folder JUNO was opened in. */
  readonly cwd: string;
};

/** What the approver's program answers when he did not allow it. */
const DECLINED = 11;

type Level = { readonly name: string; readonly says: readonly string[] };
type Listed = { readonly id: string; readonly path: string };

/** What was asked could not be done, or was not wanted: the answer to give. */
class Ends extends Error {
  constructor(readonly status: "cancelled" | "problem", text: string) {
    super(text);
  }
}

/** THE name of a project from its folder's name: lower-case letters, digits and -, starting with a letter (D-413). */
export function projectNameOf(folder: string): string {
  const name = basename(folder.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return /^[a-z]/.test(name) ? name : `p-${name || "project"}`.slice(0, 60);
}

/** THE reading of a path a person typed, pasted or dragged into the window: quoted, escaped, or from his home folder. */
export function typedPath(typed: string, io: Pick<DeskIo, "backslashParts" | "home" | "cwd">): string {
  let text = typed.trim();
  // PowerShell's window writes `& 'path'` for a dragged file.
  text = text.replace(/^& (?=['"])/, "");
  const quoted = /^'(.*)'$|^"(.*)"$/.exec(text);
  if (quoted !== null) text = (quoted[1] ?? quoted[2] ?? "").replaceAll(`'\\''`, "'");
  else if (!io.backslashParts) text = text.replace(/\\(.)/g, "$1");
  if (text === "~" || /^~[\\/]/.test(text)) text = join(io.home, text.slice(1));
  return isAbsolute(text) ? text : resolve(io.cwd, text);
}

export function ownDesk(io: DeskIo): (request: DeskRequest, signal: AbortSignal, talk: Talk) => Promise<DeskAnswer> {
  return async (request, _signal, talk) => {
    let client: ServiceClient | null = null;
    try {
      client = await io.connect();
      return await answered(request, client, io, talk);
    } catch (error: unknown) {
      if (error instanceof Ends) return { status: error.status, text: error.message, project: null, upload: null };
      // A command he typed at a question is not an answer: the window takes it from here (D-702).
      if (error instanceof Error && error.name === "CommandTyped") throw error;
      return { status: "problem", text: error instanceof Error ? error.message : String(error), project: null, upload: null };
    } finally {
      client?.close();
    }
  };
}

const done = (text: string, project: string | null = null, upload: string | null = null): DeskAnswer => ({ status: "done", text, project, upload });

async function answered(request: DeskRequest, client: ServiceClient, io: DeskIo, talk: Talk): Promise<DeskAnswer> {
  const project = request["project"] ?? "";
  switch (request["action"]) {
    case "add":
      return add(request, client, io, talk);
    case "renew":
    case "trust": {
      const draft = await call<DraftAnswer>(client, "grants.draft", { project, ...(request["action"] === "trust" ? { trust: request["level"] } : {}) });
      await approve(client, io, talk, draft);
      return done(`Done: project ${project} is at trust level "${draft.trust}".`, project);
    }
    case "approve": {
      const draft = await call<DraftAnswer>(client, "grants.held", { draft: request["draft"] });
      await approve(client, io, talk, draft);
      return done("You approved it.", draft.project.id);
    }
    case "install": {
      const zip = request["kind"] === "zip";
      const place = await placeOf(io, talk, zip ? "Which zip file? Drag it into this window, or type where it is, and press Enter." : "Which folder is the skill or package in? Drag it into this window, or type where it is, and press Enter. JUNO copies and checks it; nothing in it is run.", !zip);
      const upload = await io.take(zip ? "zip" : "folder", place);
      return done(`JUNO has a copy of ${displayLine(place)}.`, null, upload);
    }
    case "sendback":
      return done("There is nothing to send back: JUNO works in this project's own folder, so its changes and commits are there already.");
    default:
      return { status: "problem", text: "JUNO's window asked for something this version does not know.", project: null, upload: null };
  }
}

async function add(request: DeskRequest, client: ServiceClient, io: DeskIo, talk: Talk): Promise<DeskAnswer> {
  const folder = request["place"] ?? await placeOf(io, talk, "Which folder should JUNO work on? Drag it into this window, or type where it is, and press Enter. JUNO works in that folder itself, and can undo what it changes there.", true);
  const projects = await call<readonly Listed[]>(client, "projects.list");
  const there = projects.find(({ path }) => path === folder);
  if (there !== undefined) return done(`${displayLine(folder)} is in JUNO already, as project ${there.id}.`, there.id);
  const levels = await call<readonly Level[]>(client, "grants.levels");
  const level = levels.find(({ name }) => name === request["level"]) ?? (await levelOf(talk, levels, folder));
  if (level === undefined) throw new Ends("cancelled", "You chose no trust level, so nothing was added.");
  const wanted = request["name"] ?? projectNameOf(folder);
  let name = wanted;
  for (let next = 2; projects.some(({ id }) => id === name); next += 1) name = `${wanted}-${String(next)}`;
  await approve(client, io, talk, await call<DraftAnswer>(client, "grants.draft", { name, path: folder, trust: level.name }));
  return done(`Project ${name} is in JUNO, at trust level "${level.name}".`, name);
}

/** The trust level he chooses for `folder`; undefined when he goes back. */
async function levelOf(talk: Talk, levels: readonly Level[], folder: string): Promise<Level | undefined> {
  talk.say(`How much may JUNO do in ${displayLine(folder)} without asking you?`);
  levels.forEach(({ name, says }, index) => {
    talk.say(`  ${String(index + 1)}. ${name}`);
    for (const line of says) talk.say(`       ${line}`);
  });
  return levels[await numbered(talk, levels.length)];
}

/** THE method he approves a draft with (D-413): thrown, in words he can act on, when this JUNO holds no key of his. */
export function methodOf({ approval }: Pick<DraftAnswer, "approval">): ApprovalMethod {
  if (approval === null || approval === "other") throw new Ends("problem", "This JUNO holds no key you can approve with. Run JUNO Setup again; it makes one.");
  return approval;
}

/** Shows a draft in the service's words, and has the person sign it or leave it. */
async function approve(client: ServiceClient, io: DeskIo, talk: Talk, draft: DraftAnswer): Promise<void> {
  const method = methodOf(draft);
  talk.say("What you approve:");
  for (const line of draft.says) talk.say(`  ${displayLine(line)}`);
  talk.say(`Type yes to approve it with ${approvalWords(method)}, or press Enter to leave it.`);
  const left = new Ends("cancelled", "You did not approve it, so nothing changed.");
  if (((await talk.answer()) ?? "").trim().toLowerCase() !== "yes") throw left;
  const signed = await io.sign(method, Buffer.from(draft.signing_bytes, "base64"), draft);
  if ("declined" in signed) throw left;
  await call(client, "grants.sign", { draft: draft.draft, signature: signed.signature });
}

/** The folder or file he names, by its real path; asked again until there is one. */
async function placeOf(io: DeskIo, talk: Talk, question: string, folder: boolean): Promise<string> {
  talk.say(question);
  for (;;) {
    const typed = (await talk.answer())?.trim() ?? "";
    if (typed === "") throw new Ends("cancelled", "You named none, so nothing changed.");
    const path = typedPath(typed, io);
    const found = statSync(path, { throwIfNoEntry: false });
    if (found !== undefined && (folder ? found.isDirectory() : found.isFile())) return realpathSync.native(path);
    talk.say(`There is no ${folder ? "folder" : "file"} at ${displayLine(path)}. Try again, or press Enter to go back.`);
  }
}

/** One of the numbers from 1 to `count`, as an index; -1 when he goes back. */
async function numbered(talk: Talk, count: number): Promise<number> {
  talk.say("Type its number, or press Enter to go back.");
  for (;;) {
    const typed = (await talk.answer())?.trim() ?? "";
    if (typed === "") return -1;
    if (/^[0-9]{1,6}$/.test(typed) && Number(typed) >= 1 && Number(typed) <= count) return Number(typed) - 1;
    talk.say(`Type a number from 1 to ${String(count)}, or press Enter to go back.`);
  }
}

async function call<T>(client: ServiceClient, op: string, args: Record<string, unknown> = {}): Promise<T> {
  const answer = await client.request(op, args);
  if (answer["ok"] !== true) throw new Error(displayLine((answer["error"] as { message?: string } | undefined)?.message ?? "JUNO's service refused"));
  return answer["result"] as T;
}

export function systemDeskIo(): DeskIo {
  return {
    connect: () => connectService(INSTALL_LAYOUT.apiSocket),
    sign: async (method, bytes) => {
      if (method === "kept") return { signature: signKept(INSTALL_LAYOUT, bytes) };
      const approver = platform().setup.approver(INSTALL_LAYOUT);
      if (approver === null) throw new Error(`This JUNO cannot use ${approvalWords(method)} here. Run JUNO Setup again.`);
      const folder = mkdtempSync(join(temporaryFolder(), "juno-approve-"));
      try {
        const request = join(folder, "request");
        writeFileSync(request, bytes, { mode: 0o600 });
        const [program = "", ...argv] = approver.sign(method, request);
        const ran = await runMachineProgram(program, argv);
        if (ran.code === DECLINED) return { declined: true };
        if (ran.code !== 0) throw new Error(ran.stderr.trim());
        return { signature: ran.stdout.trim() };
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
    take: async (kind, place) => {
      const said: string[] = [];
      const refused: string[] = [];
      const code = await runExtensionsCommand(["take", "--kind", kind, "--place", place], () => operatorSettings({ config: INSTALL_LAYOUT.operatorConfig, engines: INSTALL_LAYOUT.engines }), { out: (text) => said.push(text), err: (text) => refused.push(text) });
      if (code !== 0) throw new Error(refused.join("").trim());
      return (JSON.parse(said.join("")) as { upload: string }).upload;
    },
    backslashParts: sep === "\\",
    home: homedir(),
    cwd: process.cwd(),
  };
}
