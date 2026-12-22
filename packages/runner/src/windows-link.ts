import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { EffectiveParameters, ParameterRegistry, defineParameter } from "../../config/src/index.js";
import { ID } from "../../service/src/index.js";

/**
 * The link between JUNO's window and the Windows app behind the JUNO shortcut (the director's ruling of 2026-12-22,
 * D-591, D-592). JUNO's window (`juno app open --window <token>`) stays open while Windows does what the operator asked
 * there; the Windows app (scripts/windows/juno-app.ps1) waits for each request with `juno app wait <token>` and gives
 * each result back with `juno app answer <token> <id>`.
 *
 * Whether JUNO's window is open is said by JUNO's own side only: the folder `<token>` holds the process of `juno app
 * open` (its id and its start time, as the kernel gives them), and an `ended` mark once it left in order. No terminal
 * program's process is ever asked: Windows Terminal hands a window to another process and returns at once.
 *
 *   <folder>/<token>/window.json    the process that is JUNO's window
 *   <folder>/<token>/request.json   what the operator asked, until the Windows app takes it (it is then removed)
 *   <folder>/<token>/waiting.json   the one request JUNO's window waits for now; no other's result is taken
 *   <folder>/<token>/answer.json    what came of the request it names
 *   <folder>/<token>/ended          JUNO's window was left in order
 */

/** D-592: how long each side waits for the other before it says so. */
export const APP_LINK_SECONDS = defineParameter({
  id: "app.windows_link_seconds",
  type: "integer",
  range: { min: 5, max: 600 },
  default: 60,
  unit: "seconds",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "How long the Windows app waits for JUNO's window to open, and JUNO's window for the Windows app to take up a request, before saying that it did not.",
});

/** D-592: how often each side looks. */
export const APP_LINK_POLL_MS = defineParameter({
  id: "app.windows_link_poll_ms",
  type: "integer",
  range: { min: 20, max: 5_000 },
  default: 200,
  unit: "milliseconds",
  scope: ["operator"],
  governance: "operator",
  hot: false,
  owner: "runner",
  doc: "How often JUNO's window and the Windows app look for each other's requests and results.",
});

export const APP_LINK_PARAMETERS = Object.freeze([APP_LINK_SECONDS, APP_LINK_POLL_MS]);

export const WINDOW_TOKEN = /^[0-9a-f]{32}$/;
const REQUEST_ID = /^[0-9a-f]{16}$/;
const TEXT_MAX = 65_536;

/**
 * What came of a Windows action: done, cancelled by the operator, or a problem; its words, the project it is about, and
 * for a picked package the id its files arrived under (`juno extensions receive`, Phase 2 Increment 2.1).
 */
export type WindowsAnswer = { readonly status: "done" | "cancelled" | "problem"; readonly text: string; readonly project: string | null; readonly upload: string | null };

export type WindowsRequest = Readonly<Record<string, string>>;

/** What the Windows app is told: a request to do, JUNO's window has ended, or it never opened. */
export type WindowsNews = (WindowsRequest & { readonly id: string }) | { readonly ended: true } | { readonly missing: true };

export type LinkIo = {
  /** The folder the links live in (INSTALL_LAYOUT.appWindows). */
  readonly folder: string;
  readonly now: () => number;
  readonly pause: (milliseconds: number) => Promise<void>;
  /** The kernel's start time of a process, or null when there is no such process. */
  readonly started: (pid: number) => string | null;
  readonly pid: number;
};

/** The start time the kernel gives a process (proc(5), /proc/<pid>/stat field 22), so a reused id is not taken for it. */
export function processStarted(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
    // The second field is the program's name in brackets, which may hold spaces: the fields after it are counted from the last ")".
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
  } catch {
    return null;
  }
}

export function systemLinkIo(folder: string): LinkIo {
  return { folder, now: () => Date.now(), pause: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)), started: processStarted, pid: process.pid };
}

function settings(): { readonly waitMs: number; readonly pollMs: number; readonly seconds: number } {
  const effective = EffectiveParameters.defaults(new ParameterRegistry(APP_LINK_PARAMETERS));
  const seconds = effective.read(APP_LINK_SECONDS);
  return { seconds, waitMs: seconds * 1000, pollMs: effective.read(APP_LINK_POLL_MS) };
}

/** Written whole or not at all: the other side never reads half a file. */
function put(path: string, value: unknown): void {
  const next = `${path}.${randomBytes(4).toString("hex")}.new`;
  writeFileSync(next, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  renameSync(next, path);
}

function take(path: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** THE one judgement of whether JUNO's window is open (D-413, D-591). */
function windowOpen(io: LinkIo, place: string): boolean {
  if (existsSync(join(place, "ended"))) return false;
  const held = take(join(place, "window.json"));
  return held !== null && typeof held["pid"] === "number" && typeof held["started"] === "string" && io.started(held["pid"]) === held["started"];
}

function wellFormed(request: Record<string, unknown> | null): request is Record<string, string> & { id: string } {
  return request !== null && Object.values(request).every((value) => typeof value === "string" && /^[a-z0-9-]{1,63}$/.test(value)) && REQUEST_ID.test(String(request["id"]));
}

/** JUNO's window's side. */
export class WindowsLink {
  readonly #io: LinkIo;
  readonly #place: string;

  private constructor(io: LinkIo, place: string) {
    this.#io = io;
    this.#place = place;
  }

  /** Opens the link named by the token the Windows app gave; links whose window is gone are cleared away. */
  static open(io: LinkIo, token: string): WindowsLink {
    mkdirSync(io.folder, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(io.folder)) if (!windowOpen(io, join(io.folder, name))) rmSync(join(io.folder, name), { recursive: true, force: true });
    // Made under another name and renamed, so another window opening now never clears it away half made.
    const place = join(io.folder, token);
    const made = `${io.folder}.${token}`;
    mkdirSync(made, { mode: 0o700 });
    put(join(made, "window.json"), { pid: io.pid, started: io.started(io.pid) });
    renameSync(made, place);
    return new WindowsLink(io, place);
  }

  /** Asks Windows for one action and waits for what comes of it. `signal` stops the waiting; the action itself may go on. */
  async ask(request: WindowsRequest, signal: AbortSignal): Promise<WindowsAnswer> {
    const { waitMs, pollMs, seconds } = settings();
    const id = randomBytes(8).toString("hex");
    // Said here: the Windows app drops what is not well formed, and this side would wait for nobody.
    const strange = Object.values(request).find((value) => !wellFormed({ value, id }));
    if (strange !== undefined) return { status: "problem", text: `JUNO does not take ${JSON.stringify(strange)} here: use small letters, digits and - only.`, project: null, upload: null };
    const asked = join(this.#place, "request.json");
    const answered = join(this.#place, "answer.json");
    const waiting = join(this.#place, "waiting.json");
    rmSync(answered, { force: true });
    put(waiting, { id });
    put(asked, { ...request, id });
    const since = this.#io.now();
    for (;;) {
      const answer = take(answered);
      if (answer !== null && answer["id"] === id) {
        rmSync(answered, { force: true });
        rmSync(waiting, { force: true });
        return { status: answer["status"] as WindowsAnswer["status"], text: String(answer["text"]), project: (answer["project"] as string | null | undefined) ?? null, upload: (answer["upload"] as string | null | undefined) ?? null };
      }
      if (signal.aborted) {
        rmSync(asked, { force: true });
        rmSync(waiting, { force: true });
        return { status: "cancelled", text: "", project: null, upload: null };
      }
      if (existsSync(asked) && this.#io.now() - since >= waitMs) {
        rmSync(asked, { force: true });
        rmSync(waiting, { force: true });
        return { status: "problem", text: `JUNO's Windows side did not take this up in ${String(seconds)} seconds (the parameter ${APP_LINK_SECONDS.id}).\nIf one of JUNO's windows is still open in Windows, finish it and try again. Otherwise close JUNO and open it again from the JUNO shortcut.`, project: null, upload: null };
      }
      await this.#io.pause(pollMs);
    }
  }

  /** JUNO's window is left in order. */
  end(): void {
    if (existsSync(this.#place)) writeFileSync(join(this.#place, "ended"), "", { mode: 0o600 });
  }
}

/**
 * The Windows app's side: waits until JUNO's window asks for something (given once) or has ended. `opened`: its window
 * was open before (its link gone then means it ended); otherwise it is given `app.windows_link_seconds` to open.
 */
export async function nextNews(io: LinkIo, token: string, opened: boolean): Promise<WindowsNews> {
  const { waitMs, pollMs } = settings();
  const place = join(io.folder, token);
  const since = io.now();
  let seen = opened;
  for (;;) {
    if (existsSync(join(place, "window.json"))) {
      seen = true;
      if (!windowOpen(io, place)) {
        rmSync(place, { recursive: true, force: true });
        return { ended: true };
      }
      const path = join(place, "request.json");
      const request = take(path);
      if (request !== null) {
        rmSync(path, { force: true });
        if (wellFormed(request)) return request;
      }
    } else if (seen) return { ended: true };
    else if (io.now() - since >= waitMs) return { missing: true };
    await io.pause(pollMs);
  }
}

/** The Windows app's result for a request; false when JUNO's window no longer waits for it (the app then shows it itself). */
export function giveAnswer(io: LinkIo, token: string, id: string, text: string): boolean {
  let read: unknown;
  try {
    read = JSON.parse(text);
  } catch {
    throw new Error("the answer is not JSON");
  }
  const answer = (typeof read === "object" && read !== null ? read : {}) as Record<string, unknown>;
  const project = answer["project"] ?? null;
  const upload = answer["upload"] ?? null;
  const named = (value: unknown): boolean => value === null || (typeof value === "string" && ID.test(value));
  if (!["done", "cancelled", "problem"].includes(String(answer["status"])) || typeof answer["text"] !== "string" || answer["text"].length > TEXT_MAX || !named(project) || !named(upload)) throw new Error('an answer is {"status": "done" | "cancelled" | "problem", "text": "...", "project": "<name>" or null, "upload": "<id>" or null}');
  const place = join(io.folder, token);
  if (!windowOpen(io, place) || take(join(place, "waiting.json"))?.["id"] !== id) return false;
  put(join(place, "answer.json"), { id, status: answer["status"], text: answer["text"], project, upload });
  return true;
}

export function requestId(text: string): boolean {
  return REQUEST_ID.test(text);
}
