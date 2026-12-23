import { platform } from "../../platform/src/index.js";
import { closeSync, fstatSync, lstatSync, readFileSync, readSync } from "node:fs";
import { type Socket } from "node:net";
import { basename, dirname, resolve } from "node:path";
import { PHONE_CHALLENGE_PREFIX } from "./phone-service.js";
import { type RelayAnswer, type RelayMessage, TELEGRAM_API, TelegramRelay } from "./telegram-relay.js";

/**
 * The relay's end of the phone link (Slice 2 Increment 5; D-286, D-435, D-436), and the `juno telegram relay` command.
 * The relay runs as its own Linux user; it reads the bot token from a file only that user and root can read (checked
 * before anything else, D-286), connects to the service's phone socket, proves itself with the challenge, and then
 * carries the service's messages out and Telegram's updates in, deciding nothing.
 */

export type TokenFileFacts = { readonly uid: number; readonly gid: number; readonly mode: number; readonly file: boolean; readonly link: boolean };

export type TokenFileIo = {
  /** The file's own facts, never through a link. */
  readonly stat: (path: string) => TokenFileFacts;
  /** The relay process's own user and group. */
  readonly uid: number;
  readonly gid: number;
  /** /etc/passwd and /etc/group, as text. */
  readonly passwd: string;
  readonly group: string;
};

/** Users who must never read the bot token (D-286). */
const NEVER_READERS = new Set([platform().places.runner, platform().places.agent]);

/**
 * D-286: the token file must be root's, a regular file (never a link), and readable by root and the relay's own user
 * only: no write but root's, nothing for others, and group read only in the relay's own private group (a group no one is
 * a member of, and no other user's primary group). The relay's own user must not be `juno-runner` or `juno-agent`.
 * Answers every refusal; empty when the file may be read.
 */
export function tokenFileRefusals(path: string, io: TokenFileIo): string[] {
  const refusals: string[] = [];
  let facts: TokenFileFacts;
  try {
    facts = io.stat(path);
  } catch {
    return [`the token file ${path} cannot be read (D-286)`];
  }
  const users = io.passwd.split("\n").filter((line) => line.includes(":")).map((line) => line.split(":"));
  const self = users.find((fields) => Number(fields[2]) === io.uid)?.[0];
  if (self === undefined || NEVER_READERS.has(self) || io.uid === 0) refusals.push(`the relay must run as its own user, never ${io.uid === 0 ? "root" : (self ?? "an unknown user")} (D-286, D-438)`);
  if (facts.link || !facts.file) refusals.push(`the token file ${path} must be a regular file, not a link (D-286)`);
  if (facts.uid !== 0) refusals.push(`the token file ${path} must belong to root (D-286)`);
  if ((facts.mode & 0o137) !== 0) refusals.push(`the token file ${path} must be writable by root alone and readable by nobody else but the relay's own group: mode 0640 or 0600 (D-286)`);
  if ((facts.mode & 0o040) !== 0) {
    const members = io.group.split("\n").map((line) => line.split(":")).find((fields) => Number(fields[2]) === facts.gid)?.[3] ?? "";
    const sharing = users.filter((fields) => Number(fields[3]) === facts.gid && Number(fields[2]) !== io.uid);
    if (facts.gid !== io.gid || members.trim() !== "" || sharing.length > 0) refusals.push(`the token file ${path} is readable by a group other than the relay's own private group (D-286)`);
  }
  return refusals;
}

/** The token file's facts as the system has them. */
export function systemTokenFileIo(): TokenFileIo {
  const lists = platform().accounts.lists();
  if (lists.accounts === null || lists.groups === null) throw new Error("the system's lists of accounts cannot be read, so who may read the token file cannot be told");
  return {
    stat: (path) => {
      const facts = lstatSync(path);
      return { uid: facts.uid, gid: facts.gid, mode: facts.mode & 0o7777, file: facts.isFile(), link: facts.isSymbolicLink() };
    },
    uid: platform().accounts.self.started,
    gid: platform().accounts.self.group,
    passwd: lists.accounts,
    group: lists.groups,
  };
}

const MAX_LINE_BYTES = 64 * 1024;

/**
 * D-437 (review round 1 of PR #81, F1): the challenge's secret, read only from a challenge file as D-436 makes it: beside
 * the socket, named with the challenge prefix, a regular file opened without following a link, exactly 64 bytes, holding
 * 64 hexadecimal characters. Anything else is no challenge: the relay, which can read the bot token, sends back nothing
 * else, so whoever is at the socket's end can never have it read a file of its choosing. Null when it is not one.
 */
export function challengeSecret(socketPath: string, named: unknown): string | null {
  if (typeof named !== "string") return null;
  const path = resolve(named);
  if (dirname(path) !== dirname(resolve(socketPath)) || !basename(path).startsWith(PHONE_CHALLENGE_PREFIX) || path !== named) return null;
  let fd: number;
  try {
    // Without blocking (D-439): a FIFO with the challenge's name could otherwise hang the relay; it is refused below.
    fd = platform().files.open(path, "read-at-once");
  } catch {
    return null;
  }
  try {
    const facts = fstatSync(fd);
    if (!facts.isFile() || facts.size !== 64) return null;
    const bytes = Buffer.alloc(64);
    if (readSync(fd, bytes, 0, 64, 0) !== 64) return null;
    const secret = bytes.toString("latin1");
    return /^[0-9a-f]{64}$/.test(secret) ? secret : null;
  } finally {
    closeSync(fd);
  }
}

/** D-440: a message from the service, shaped as the phone desk makes one (plain text, rows of buttons), or null. */
export function relayMessageOf(value: unknown): RelayMessage | null {
  if (typeof value !== "object" || value === null) return null;
  const { text, buttons } = value as { text?: unknown; buttons?: unknown };
  if (typeof text !== "string" || text.length === 0 || text.length > 4096 || !Array.isArray(buttons) || buttons.length > 100) return null;
  for (const row of buttons) {
    if (!Array.isArray(row) || row.length === 0 || row.length > 8) return null;
    for (const button of row) {
      const { text: label, data } = (typeof button === "object" && button !== null ? button : {}) as { text?: unknown; data?: unknown };
      if (typeof label !== "string" || label.length === 0 || label.length > 64 || typeof data !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(data)) return null;
    }
  }
  return { text, buttons: buttons as RelayMessage["buttons"] };
}

/**
 * A linked relay: connected to the service's phone socket and past its challenge. `onMessage` is told of each message
 * the service sends; `ask` hands one update to the service and resolves with its answer, in order.
 */
export type RelayLink = {
  readonly ask: (update: unknown) => Promise<RelayAnswer>;
  readonly closed: Promise<void>;
  readonly close: () => void;
};

export function linkRelay(socketPath: string, onMessage: (message: RelayMessage) => void): Promise<RelayLink> {
  return new Promise((resolve, reject) => {
    const socket: Socket = platform().channels.connect(socketPath);
    socket.setEncoding("utf8");
    let buffered = "";
    let linked = false;
    const waiting: ((answer: RelayAnswer) => void)[] = [];
    let closedResolve: () => void = () => undefined;
    const closed = new Promise<void>((done) => {
      closedResolve = done;
    });
    socket.on("data", (chunk: string) => {
      buffered += chunk;
      if (Buffer.byteLength(buffered) > MAX_LINE_BYTES && !buffered.includes("\n")) {
        socket.destroy();
        return;
      }
      let end = buffered.indexOf("\n");
      while (end >= 0) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        let value: Record<string, unknown> | null;
        try {
          const parsed: unknown = JSON.parse(line);
          value = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
        } catch {
          value = null;
        }
        if (value === null) {
          socket.destroy();
          return;
        }
        if ("challenge" in value && !linked) {
          const secret = challengeSecret(socketPath, value["challenge"]);
          if (secret === null) {
            socket.destroy();
            reject(new Error("the phone socket's challenge is not one D-436 makes, so the relay answered nothing (D-437)"));
            return;
          }
          socket.write(`${JSON.stringify({ answer: secret })}\n`);
        } else if (value["linked"] === true && !linked) {
          linked = true;
          resolve({
            ask: (update) =>
              new Promise((answered) => {
                // D-438: an update too large for the link's line is not handed over (it would end the link); it is
                // confirmed with nothing answered, so it never returns after a restart either.
                const line = `${JSON.stringify({ update })}\n`;
                if (Buffer.byteLength(line) > MAX_LINE_BYTES) {
                  answered(null);
                  return;
                }
                waiting.push(answered);
                socket.write(line);
              }),
            closed,
            close: () => socket.end(),
          });
        } else if (linked && "send" in value) {
          // D-440: only a message shaped as the desk makes one is taken; any other line is dropped, never thrown on.
          const message = relayMessageOf(value["send"]);
          if (message !== null) onMessage(message);
        } else if (linked && "answer" in value) {
          waiting.shift()?.((value["answer"] ?? null) as RelayAnswer);
        } else {
          socket.destroy();
          return;
        }
        end = buffered.indexOf("\n");
      }
    });
    const ended = (): void => {
      for (const answered of waiting.splice(0)) answered(null);
      if (!linked) reject(new Error("the phone socket refused or ended the link (D-436)"));
      closedResolve();
    };
    socket.on("close", ended);
    socket.on("error", ended);
  });
}

/**
 * Runs the relay until the link ends or `signal` aborts: messages from the service are sent (one a second, D-302's
 * retries), and every update Telegram gives is handed to the service, its answer given back to Telegram.
 */
export async function runRelay(options: { readonly socket: string; readonly relay: (now: () => number) => TelegramRelay; readonly signal: AbortSignal }): Promise<void> {
  const relay = options.relay(() => Date.now());
  let flushing: Promise<void> = Promise.resolve();
  const link = await linkRelay(options.socket, (message) => {
    relay.deliver(message);
    flushing = flushing.then(() => relay.flush());
  });
  options.signal.addEventListener("abort", () => link.close());
  let open = true;
  void link.closed.then(() => {
    open = false;
  });
  while (open && !options.signal.aborted) await relay.poll((update) => link.ask(update));
  await flushing;
}

/** `juno telegram relay --socket <path> --token-file <file> --chat <id> [--api <origin>]`. */
export async function runTelegramRelayCli(args: readonly string[], io: { readonly out: (text: string) => void; readonly err: (text: string) => void; readonly tokenFile?: TokenFileIo; readonly signal?: AbortSignal }): Promise<number> {
  const options = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    const value = args[index + 1];
    if (name === undefined || value === undefined || !["--socket", "--token-file", "--chat", "--api"].includes(name) || options.has(name)) {
      io.err("juno telegram relay: usage: juno telegram relay --socket <path> --token-file <file> --chat <id> [--api <origin>]\n");
      return 2;
    }
    options.set(name, value);
  }
  const socket = options.get("--socket");
  const tokenFile = options.get("--token-file");
  const chat = Number(options.get("--chat"));
  if (socket === undefined || tokenFile === undefined || !Number.isSafeInteger(chat)) {
    io.err("juno telegram relay: --socket, --token-file and an integer --chat are required\n");
    return 2;
  }
  const refusals = tokenFileRefusals(tokenFile, io.tokenFile ?? systemTokenFileIo());
  if (refusals.length > 0) {
    for (const why of refusals) io.err(`juno telegram relay: refused: ${why}\n`);
    return 1;
  }
  const token = readFileSync(tokenFile, "utf8").trim();
  const signal = io.signal ?? new AbortController().signal;
  try {
    await runRelay({ socket, signal, relay: (now) => new TelegramRelay({ api: options.get("--api") ?? TELEGRAM_API, token, chatId: chat, now, sleep: (ms) => new Promise((done) => setTimeout(done, ms)) }) });
  } catch (error: unknown) {
    io.err(`juno telegram relay: ${error instanceof Error ? error.message : "the link failed"}\n`);
    return 1;
  }
  io.out("juno telegram relay: the link ended.\n");
  return 0;
}
