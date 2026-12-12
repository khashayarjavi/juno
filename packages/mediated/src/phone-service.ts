import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, chownSync, closeSync, constants, fchmodSync, fchownSync, fstatSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";
import { type Server, type Socket, createServer } from "node:net";
import { dirname, join } from "node:path";
import { type Notifier, PhoneDesk, type Presentation, SessionLayer } from "../../enforcement/src/index.js";
import { type ChallengeTimer, type ConsoleService, realChallengeTimer } from "./console-service.js";
import { listenError, nothingAnswers } from "./hook-service.js";

/**
 * The service's end of the phone link (Slice 2 Increment 5; D-435, D-436). The service holds the phone desk and listens
 * on a Unix socket, never a port; the Telegram relay, a separate process under its own user, connects to it (it listens
 * on nothing, D-286). Whoever holds the link receives the button tokens, so the link is guarded as the console is:
 *
 * - **Who can reach it:** the socket's folder is the service's own, writable by nobody else; the socket is mode 0660 in
 *   one configured group (`juno-phone`), whose only members are the relay's user and the service's.
 * - **The peer check (D-300's, D-436):** every connection must send back, within 10 seconds, a fresh secret the service
 *   wrote to a new file beside the socket, mode 0640 in that group; anything else ends the connection with nothing sent.
 * - **One relay at a time;** a second connection while one is linked is refused.
 *
 * The protocol, one JSON line each way, each at most 64 KiB: service → `{ "challenge": "<path>" }`; relay →
 * `{ "answer": "<hex>" }`; service → `{ "linked": true }`; then service → `{ "send": <message> }` for each message the
 * desk made, and relay → `{ "update": <anything> }` for each update Telegram gave it, answered `{ "answer": <answer> }`.
 *
 * It is also the decision queue's notifier: each presentation becomes the desk's message (its tokens minted and
 * journalled) and goes to the linked relay. With no relay linked, nothing is kept back: the presentation counted as one
 * interruption, and its item waits in the queue, visible at the console (D-302, D-436).
 */

const MAX_LINE_BYTES = 64 * 1024;
export const PHONE_CHALLENGE_TIMEOUT_MS = 10_000;
/** Every challenge file's name begins so, beside the socket (D-436); the relay reads no other file (D-437). */
export const PHONE_CHALLENGE_PREFIX = ".juno-phone-challenge-";
const CHALLENGE_PREFIX = PHONE_CHALLENGE_PREFIX;

export type PhoneServiceOptions = {
  /** The one chat and the one user the phone answers (D-434), and the principal of its surface. */
  readonly chatId: number;
  readonly userId: number;
  readonly principal: string;
  /** The console's service: the phone surface is held among its surfaces, the only maker of surfaces (D-299, D-435). */
  readonly console: ConsoleService;
  /** The group of the socket and the challenge files: the relay's user and the service's, and no one else (D-436). */
  readonly group: number;
  readonly now: () => number;
  readonly challengeTimeoutMs?: number;
  /** The clock the challenge's time limit runs on (D-465); a real timer when absent. */
  readonly challengeTimer?: ChallengeTimer;
  /** What the service reports (counts and fixed words only). */
  readonly said?: (line: string) => void;
};

export class PhoneService implements Notifier {
  readonly #options: PhoneServiceOptions;
  readonly #layer: SessionLayer;
  readonly #desk: PhoneDesk;
  readonly #server: Server;
  #path: string | null = null;
  #linked: Socket | null = null;
  #counter = 0;
  /** Messages made while no relay was linked: counted only. */
  #unlinked = 0;
  /** Messages written to a linked relay (D-465: a count a test waits on, as it does `unlinked`). */
  #written = 0;

  constructor(layer: unknown, options: PhoneServiceOptions) {
    // D-194: only on a hook layer the shared start-up check opened.
    const held = SessionLayer.require(layer, "hook");
    this.#layer = held;
    this.#options = options;
    this.#desk = new PhoneDesk(held, options.console.surfaces, { chatId: options.chatId, userId: options.userId, principal: options.principal });
    this.#server = createServer((socket) => this.#connection(socket));
  }

  /** The phone desk this service holds (D-435). */
  get desk(): PhoneDesk {
    return this.#desk;
  }

  get linked(): boolean {
    return this.#linked !== null;
  }

  get unlinked(): number {
    return this.#unlinked;
  }

  /** How many messages this service has written to a linked relay (D-465). */
  get written(): number {
    return this.#written;
  }

  /** Listens at `path`: its folder must be the service's own and writable by no one else; the socket gets 0660 in the group. */
  listen(path: string): Promise<void> {
    const uid = process.getuid?.() ?? -1;
    try {
      // D-194: only a socket the shared start-up check judged, at most 0660 (D-173, D-436).
      this.#layer.requireSocket(path, 0o660);
      // D-437: juno-agent is never in the link's group (D-436), as a member or by its primary group.
      if (agentInGroup(this.#options.group, readFileSync("/etc/group", "utf8"), readFileSync("/etc/passwd", "utf8"))) throw new Error("the phone link's group holds juno-agent, which must never reach the link (D-436, D-437)");
      const folder = statSync(dirname(path));
      if (folder.uid !== uid || (folder.mode & 0o022) !== 0) throw new Error(`the phone socket's folder ${dirname(path)} must be the service's own and writable by no one else (D-436)`);
    } catch (error: unknown) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    return this.#layer.clearStaleSocket(path, nothingAnswers).then(() => new Promise<void>((resolve, reject) => {
      const failed = (error: Error): void => reject(listenError(error, path));
      this.#server.once("error", failed);
      this.#server.listen(path, () => {
        this.#server.off("error", failed);
        try {
          chownSync(path, uid, this.#options.group);
          chmodSync(path, 0o660);
        } catch (error: unknown) {
          this.#server.close();
          reject(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        this.#path = path;
        resolve();
      });
    }));
  }

  close(): Promise<void> {
    this.#linked?.destroy();
    this.#linked = null;
    return new Promise((resolve) => this.#server.close(() => resolve()));
  }

  /** The decision queue's notifier: the desk's message for this presentation, to the linked relay. */
  send(presentation: Presentation): void {
    const message = this.#desk.message(presentation, this.#options.now());
    if (message === null) return;
    const relay = this.#linked;
    if (relay === null) {
      this.#unlinked += 1;
      return;
    }
    relay.write(`${JSON.stringify({ send: message })}\n`);
    this.#written += 1;
  }

  #connection(socket: Socket): void {
    if (this.#linked !== null || this.#path === null) {
      socket.end(`${JSON.stringify({ refused: "a relay is already linked" })}\n`);
      return;
    }
    const challenge = join(dirname(this.#path), `${CHALLENGE_PREFIX}${String(process.pid)}-${String(++this.#counter)}`);
    let secret: Buffer | null;
    try {
      secret = this.#writeChallenge(challenge);
    } catch {
      socket.destroy();
      return;
    }
    const forget = (): void => {
      secret = null;
      try {
        unlinkSync(challenge);
      } catch {
        // Already gone.
      }
    };
    const cancelTimer = (this.#options.challengeTimer ?? realChallengeTimer)(() => {
      forget();
      socket.destroy();
    }, this.#options.challengeTimeoutMs ?? PHONE_CHALLENGE_TIMEOUT_MS);
    let buffered = "";
    let linked = false;
    socket.setEncoding("utf8");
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
        if (!linked) {
          const answer = readLine(line)?.["answer"];
          const expected = secret;
          forget();
          cancelTimer();
          const given = typeof answer === "string" && /^[0-9a-f]{64}$/.test(answer) ? Buffer.from(answer, "hex") : null;
          if (expected === null || given === null || !timingSafeEqual(given, expected) || this.#linked !== null) {
            socket.destroy();
            return;
          }
          linked = true;
          this.#linked = socket;
          socket.write(`${JSON.stringify({ linked: true })}\n`);
          this.#options.said?.("the Telegram relay is linked");
        } else {
          const message = readLine(line);
          if (message === null || !("update" in message)) {
            socket.destroy();
            return;
          }
          // Untrusted input, handed to the desk as it came (invariant 4); the desk's answer goes back as it is.
          const result = this.#desk.answer(message["update"], this.#options.now());
          socket.write(`${JSON.stringify({ answer: result.answer })}\n`);
        }
        end = buffered.indexOf("\n");
      }
    });
    const ended = (): void => {
      forget();
      cancelTimer();
      if (this.#linked === socket) {
        this.#linked = null;
        this.#options.said?.("the Telegram relay's link ended");
      }
    };
    socket.on("close", ended);
    socket.on("error", ended);
    socket.write(`${JSON.stringify({ challenge })}\n`);
  }

  /** The challenge file: new, 0640 in the link's group, the service's own, never through a link (D-300, D-436). */
  #writeChallenge(path: string): Buffer {
    const secret = randomBytes(32);
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      fchownSync(fd, process.getuid?.() ?? -1, this.#options.group);
      fchmodSync(fd, 0o640);
      const facts = fstatSync(fd);
      if (facts.gid !== this.#options.group || (facts.mode & 0o137) !== 0) throw new Error("the phone challenge file is not 0640 in the link's group");
      writeSync(fd, secret.toString("hex"));
    } finally {
      closeSync(fd);
    }
    return secret;
  }
}

/** D-437: whether juno-agent is in group `gid`, as a member (/etc/group) or by its primary group (/etc/passwd). */
export function agentInGroup(gid: number, group: string, passwd: string): boolean {
  const members = group.split("\n").map((line) => line.split(":")).find((fields) => Number(fields[2]) === gid)?.[3]?.split(",").map((name) => name.trim()) ?? [];
  const primary = passwd.split("\n").map((line) => line.split(":")).some((fields) => fields[0] === "juno-agent" && Number(fields[3]) === gid);
  return members.includes("juno-agent") || primary;
}

function readLine(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
