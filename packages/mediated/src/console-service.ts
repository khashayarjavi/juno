import { chmodSync, closeSync, constants, fchmodSync, fstatSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { type Server, type Socket, connect, createServer } from "node:net";
import { z } from "zod";
import { listenError, nothingAnswers } from "./hook-service.js";
import { type DecisionQueue, JournalRead, NO_PARK, type ParkPresentation, type OverrideHolder, QueueError, SessionLayer, SurfaceError, Surfaces, acceptOverride } from "../../enforcement/src/index.js";
import type { SideEffect, Surface } from "../../contracts/src/index.js";
import { readTrajectory } from "../../journal/src/index.js";

/**
 * This service holds no task an Override could resume: its records are Claude Code sessions (or, read from the journal,
 * tasks another process runs), so for it the one decision offers no Override, and no screen it serves shows one (D-326,
 * D-334).
 */
const CONSOLE_HOLDER: OverrideHolder = { applies: false, why: "this service holds no task an Override could resume (D-326)", remedy: "nothing on this screen: it is decided where the task runs" };

/**
 * The console's control socket (Slice 2 Increment 1; D-276, D-277, D-300). A Unix-domain socket owned by the runner,
 * mode 0600, in a folder no one else can write: never a listening port. One connection is one console surface (§3.6):
 * it opens when the connection proves the runner's own uid, and closes when the connection ends, when the service stops,
 * or after 24 hours, whichever comes first (D-278).
 *
 * **The peer check (D-300).** Node gives no way to read a Unix socket's peer credentials, and JUNO may start programs only
 * by `execFile`, which cannot hand a socket to one (CLAUDE.md rule 8; the lint rule is never loosened). So, besides the
 * socket's own mode, every connection must answer a challenge only the runner's uid can read: the service writes a
 * fresh random secret to a new file beside the socket, mode 0600, owned by the runner, and names the file; the peer must
 * send the secret back within 10 seconds, on the same connection. The file is removed once answered, refused or
 * timed out. Anything else (no answer, a wrong one, a second request first) ends the connection with nothing opened.
 *
 * The protocol, one JSON line each way:
 *   service → `{ "challenge": "<absolute file path>" }`; peer → `{ "answer": "<hex>" }`;
 *   service → `{ "surface": <Surface> }` (or `{ "refused": "<why>" }` and the end);
 *   then, per request, `{ "view": "tasks" }` | `{ "view": "parks" }` | `{ "view": "trajectory", "record": "<id>",
 *   "from"?: n, "limit"?: n }` | `{ "close": true }`, each answered with the surface as it now is, and the view or an
 *   `error`.
 */

const MAX_LINE_BYTES = 64 * 1024;
export const CHALLENGE_TIMEOUT_MS = 10_000;

/**
 * The clock a challenge's time limit runs on: calls `fire` once `ms` have passed, and returns a cancel. The service uses a
 * real timer that never keeps the process alive; a test may inject its own and fire it by hand (D-465), as a scan's
 * deadline clock is (D-456 item 7).
 */
export type ChallengeTimer = (fire: () => void, ms: number) => () => void;

/** The real challenge clock. */
export const realChallengeTimer: ChallengeTimer = (fire, ms) => {
  const handle = setTimeout(fire, ms);
  handle.unref();
  return () => {
    clearTimeout(handle);
  };
};
const CHALLENGE_PREFIX = ".juno-console-challenge-";

/** The principal of every console surface: whoever proves the runner's uid on the control socket is the principal (D-277). */
export const CONSOLE_PRINCIPAL = "operator";

const Answer = z.strictObject({ answer: z.string().regex(/^[0-9a-f]{64}$/) });
const Request = z.union([
  z.strictObject({ view: z.literal("tasks") }),
  z.strictObject({ view: z.literal("parks") }),
  z.strictObject({ view: z.literal("trajectory"), record: z.string().min(1).max(256), from: z.number().int().min(0).optional(), limit: z.number().int().min(1).optional() }),
  z.strictObject({ view: z.literal("queue") }),
  z.strictObject({ view: z.literal("present"), record: z.string().min(1).max(256), park_seq: z.number().int().min(0) }),
  z.strictObject({ override: z.strictObject({ record: z.string().min(1).max(256), park_seq: z.number().int().min(0), risk_hash: z.string().min(1).max(100), justification: z.string().max(4000) }) }),
  // §7.8: a steer sent for any record this service holds is refused: its records are Claude Code and gateway sessions,
  // whose steer_capability is none. It is read only so the refusal can be journalled.
  z.strictObject({ steer: z.strictObject({ target_task: z.string().min(1).max(256) }).passthrough() }),
  z.strictObject({ review: z.string().min(1).max(64) }),
  z.strictObject({ clear: z.array(z.string().min(1).max(300)).min(1).max(100) }),
  z.strictObject({ close: z.literal(true) }),
]);

/** Writes the challenge file: new, 0600, the runner's own, never through a link (D-300). Answers the secret. */
function writeChallenge(path: string, uid: number): Buffer {
  const secret = randomBytes(32);
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    // A default ACL on the folder could add a named reader; mode 0600 sets the ACL mask to none (D-300).
    fchmodSync(fd, 0o600);
    const facts = fstatSync(fd);
    if (facts.uid !== uid || (facts.mode & 0o077) !== 0) throw new Error("the console challenge file is not the runner's own, mode 0600");
    writeSync(fd, secret.toString("hex"));
  } finally {
    closeSync(fd);
  }
  return secret;
}

function removeQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone.
  }
}

/**
 * D-454 (operator ruling): the own loop the hook service hosts on its own journal, as the console asks it. The runner is
 * behind it: for a record it holds, its presentation, its Override and its steer are the runner's own decisions.
 */
export type OwnLoopHost = {
  readonly holds: (record: string) => boolean;
  readonly present: (record: string, parkSeq: number) => ParkPresentation;
  readonly override: (surfaces: Surfaces, surfaceId: string, request: { readonly record: string; readonly park_seq: number; readonly risk_hash: string; readonly justification: string }) => Promise<unknown>;
  readonly steer: (surfaces: Surfaces, surfaceId: string, request: unknown) => Promise<{ readonly steer: { readonly id: string; readonly intent: string }; readonly seq: number }>;
};

/** D-454: what the hook service holds of the own loop it hosts: the console's side, its side effects, its daily tick. */
export type HostedOwnLoop = {
  readonly console: OwnLoopHost;
  /** A capability's side effect, from the own loop's registry; null for one it does not register. */
  readonly sideEffect: (capability: string) => SideEffect | null;
  /** Called every minute; runs the estate's recovery once each local day, at its start (§9.1 step 4, D-448). */
  readonly tick: (now: number) => Promise<void>;
  readonly close: () => void;
};

export class ConsoleService {
  readonly #layer: SessionLayer;
  readonly #surfaces: Surfaces;
  readonly #read: JournalRead;
  readonly #server: Server;
  readonly #connections = new Map<Socket, string | null>();
  #path: string | null = null;
  readonly #uid: number;
  readonly #challengeMs: number;
  readonly #challengeTimer: ChallengeTimer;
  readonly #queue: DecisionQueue | null;
  readonly #sideEffect: (capability: string) => string | null;
  readonly #ownLoop: OwnLoopHost | null;

  constructor(layer: unknown, options: { readonly uid?: number; readonly challengeTimeoutMs?: number; readonly challengeTimer?: ChallengeTimer; readonly queue?: DecisionQueue; readonly sideEffect?: (capability: string) => string | null; readonly ownLoop?: OwnLoopHost } = {}) {
    // D-194: only on a hook layer the shared start-up check opened.
    this.#layer = SessionLayer.require(layer, "hook");
    this.#surfaces = new Surfaces(this.#layer);
    this.#read = new JournalRead(this.#layer, this.#surfaces);
    this.#uid = options.uid ?? process.getuid?.() ?? -1;
    this.#queue = options.queue ?? null;
    this.#sideEffect = options.sideEffect ?? (() => null);
    this.#ownLoop = options.ownLoop ?? null;
    this.#challengeMs = Math.min(options.challengeTimeoutMs ?? CHALLENGE_TIMEOUT_MS, CHALLENGE_TIMEOUT_MS);
    this.#challengeTimer = options.challengeTimer ?? realChallengeTimer;
    // D-278: a surface that closes (expired, or the service stopping) ends its connection.
    this.#surfaces.onClose((surface) => {
      for (const [socket, id] of this.#connections) if (id === surface.id) socket.end(`${JSON.stringify({ closed: true, surface })}\n`);
    });
    this.#server = createServer((socket) => {
      this.#serve(socket);
    });
  }

  /** The surfaces this service holds: the tests read them, and the phone surface is held among them (D-299, D-435). */
  get surfaces(): Surfaces {
    return this.#surfaces;
  }

  /** Listens on a socket the start-up check judged, mode 0600: the runner alone may connect (D-276). */
  listen(path: string): Promise<void> {
    try {
      this.#layer.requireSocket(path, 0o600);
    } catch (error: unknown) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    this.#path = path;
    return this.#layer.clearStaleSocket(path, nothingAnswers).then(() => new Promise<void>((resolve, reject) => {
      const failed = (error: Error): void => reject(listenError(error, path));
      this.#server.once("error", failed);
      this.#server.listen(path, () => {
        this.#server.off("error", failed);
        try {
          // The socket gets 0600 once it listens: the runner alone (D-276).
          chmodSync(path, 0o600);
        } catch (error: unknown) {
          this.#server.close();
          reject(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        resolve();
      });
    }));
  }

  /** Stops: every surface closes, journalled (D-278), and every connection ends. */
  close(): Promise<void> {
    this.#surfaces.closeAll();
    for (const socket of this.#connections.keys()) socket.destroy();
    return new Promise((resolve) => this.#server.close(() => resolve()));
  }

  #serve(socket: Socket): void {
    const path = this.#path;
    if (path === null) {
      socket.destroy();
      return;
    }
    this.#connections.set(socket, null);
    const challengePath = join(dirname(path), `${CHALLENGE_PREFIX}${randomBytes(16).toString("hex")}`);
    let secret: Buffer | null;
    try {
      secret = writeChallenge(challengePath, this.#uid);
    } catch {
      removeQuietly(challengePath);
      socket.end(`${JSON.stringify({ refused: "JUNO could not write the console's challenge, so no surface is opened (D-300)" })}\n`);
      this.#connections.delete(socket);
      return;
    }
    const cancelTimer = this.#challengeTimer(() => {
      removeQuietly(challengePath);
      secret = null;
      socket.end(`${JSON.stringify({ refused: "the challenge was not answered in time, so no surface is opened (D-300)" })}\n`);
    }, this.#challengeMs);
    socket.write(`${JSON.stringify({ challenge: challengePath })}\n`);

    let buffered = "";
    let replies: Promise<void> = Promise.resolve();
    socket.on("data", (chunk: Buffer) => {
      buffered += chunk.toString("utf8");
      if (Buffer.byteLength(buffered, "utf8") > MAX_LINE_BYTES) {
        socket.destroy();
        return;
      }
      for (;;) {
        const newline = buffered.indexOf("\n");
        if (newline === -1) return;
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        const surfaceId = this.#connections.get(socket) ?? null;
        if (surfaceId === null) {
          // The first line must be the answer; nothing else is read before it.
          cancelTimer();
          removeQuietly(challengePath);
          const expected = secret;
          secret = null;
          if (expected === null || !answers(line, expected)) {
            socket.end(`${JSON.stringify({ refused: "the challenge was not answered by the runner's own user, so no surface is opened (D-300)" })}\n`);
            return;
          }
          const surface = this.#surfaces.open("console", CONSOLE_PRINCIPAL, { journal_read: true });
          this.#connections.set(socket, surface.id);
          socket.write(`${JSON.stringify({ surface })}\n`);
          continue;
        }
        // D-454: an own-loop Override is the runner's, and asynchronous; answers are written in the order asked.
        const answer = this.#answer(surfaceId, line);
        replies = replies.then(async () => {
          const settled = await answer;
          // A close (asked for, or the surface's life over) has already sent its closing line and ended the connection.
          if (!socket.writableEnded) socket.write(`${JSON.stringify(settled)}\n`);
          if (this.#surfaces.get(surfaceId) === null && !socket.writableEnded) socket.end();
        });
        if (this.#surfaces.get(surfaceId) === null) return;
      }
    });
    const ended = (): void => {
      cancelTimer();
      removeQuietly(challengePath);
      const id = this.#connections.get(socket) ?? null;
      this.#connections.delete(socket);
      // D-278: a surface lives until it is closed; its connection ending closes it.
      if (id !== null) this.#surfaces.close(id, "closed");
    };
    socket.on("close", ended);
    socket.on("error", () => socket.destroy());
  }

  /** D-454: the hosted own loop, when it holds this record; otherwise null. */
  #ownLoopFor(record: string): OwnLoopHost | null {
    return this.#ownLoop !== null && this.#ownLoop.holds(record) ? this.#ownLoop : null;
  }

  #answer(surfaceId: string, line: string): Record<string, unknown> | Promise<Record<string, unknown>> {
    let request: z.infer<typeof Request>;
    try {
      const parsed = Request.safeParse(JSON.parse(line));
      if (!parsed.success) return { surface: this.#surfaces.get(surfaceId), error: "JUNO could not read the request" };
      request = parsed.data;
    } catch {
      return { surface: this.#surfaces.get(surfaceId), error: "JUNO could not read the request" };
    }
    try {
      if ("close" in request) {
        const surface = this.#surfaces.get(surfaceId);
        this.#surfaces.close(surfaceId, "closed");
        return { closed: true, surface };
      }
      if ("view" in request && request.view === "present") {
        // §11.1: the presentation of one park; it shows content, so the surface's floor falls to it first (§7.5, D-315).
        // D-334: its Override section comes from the one decision, for this service, which holds no task to resume.
        // D-454: for a task the hosted own loop holds, the presentation is the runner's own.
        return { ...this.#read.present(surfaceId, request.record, request.park_seq, CONSOLE_HOLDER, this.#sideEffect, this.#ownLoopFor(request.record)?.present) };
      }
      if ("override" in request) {
        // §8.2, §8.3, D-306, D-326: a decision is checked against the one rule wherever it arrives. This service holds no
        // own-loop task (its parks are hook or gateway parks, which offer no Override), so every Override it receives is
        // refused, and the refusal is journalled in the park's record.
        const { record, park_seq: parkSeq } = request.override;
        // D-454: an Override of a task the hosted own loop holds is decided by the runner, the one decision there (it
        // checks the surface, the screen's code and §8.3 itself, and journals a refusal); the read is accounted first.
        const ownLoop = this.#ownLoopFor(record);
        if (ownLoop !== null) {
          const read = this.#read.present(surfaceId, record, parkSeq, CONSOLE_HOLDER, this.#sideEffect, ownLoop.present);
          return ownLoop.override(this.#surfaces, surfaceId, request.override).then(
            (outcome) => ({ surface: this.#surfaces.get(surfaceId) ?? read.surface, outcome }),
            // The runner's own refusal (its shared decision's words, journalled by it), relayed as it is.
            (error: unknown) => ({ surface: this.#surfaces.get(surfaceId) ?? read.surface, error: error instanceof Error ? error.message : String(error) }),
          );
        }
        const shown = this.#read.present(surfaceId, record, parkSeq, CONSOLE_HOLDER, this.#sideEffect);
        const section = shown.presentation.override;
        // D-334, D-341, D-342: accepted or refused by the one decision the screen was built from, in its own words. This
        // service applies none (CONSOLE_HOLDER), so the decision never accepts one here; if it ever did, that is a
        // fault, not a decision, and nothing is applied.
        const decision = acceptOverride(section, shown.surface, request.override);
        if (decision.accepted) throw new Error("the console service's holder never applies an Override (D-326), yet one was accepted");
        // D-332: a refusal is journalled only against a park; an entry that is not one is refused without a journal note.
        if (!section.offered && section.why === NO_PARK) return { surface: shown.surface, error: `the Override is refused: ${decision.why}` };
        this.#layer.append(record, "note", { sensitivity: "internal", integrity: "derived" }, { type: "override_refused", park_seq: parkSeq, surface: surfaceId, why: decision.why }, { actor: "juno.console" });
        return { surface: shown.surface, error: `the Override is refused: ${decision.why}` };
      }
      if ("steer" in request) {
        // §7.8: no surface offers a steer control for a session JUNO sees only the calls of (steer_capability none); a
        // steer sent anyway is refused, and the refusal journalled in the record it named, if the journal holds it.
        const record = request.steer.target_task;
        // D-454: a steer for a task the hosted own loop holds is the runner's to receive or refuse (§7.4 to §7.8); it
        // journals both itself.
        const ownLoop = this.#ownLoopFor(record);
        if (ownLoop !== null) {
          // D-456: the runner's steer waits for its payload's scan (in a worker, within its deadline).
          return ownLoop.steer(this.#surfaces, surfaceId, request.steer).then(
            (received) => ({ surface: this.#surfaces.get(surfaceId), steer: { id: received.steer.id, intent: received.steer.intent, seq: received.seq } }),
            (error: unknown) => ({ surface: this.#surfaces.get(surfaceId), error: `the steer is refused: ${error instanceof Error ? error.message : String(error)}` }),
          );
        }
        const why = "this service's records are Claude Code and gateway sessions, whose steer_capability is none: no steer reaches them (§7.8)";
        let held = false;
        try {
          // A record of JUNO's own (its name starts with `juno.`) takes no note from a steer (D-299).
          held = !record.startsWith("juno.") && readTrajectory(this.#layer.root, record).length > 0;
        } catch {
          held = false;
        }
        if (held) this.#layer.append(record, "note", { sensitivity: "internal", integrity: "derived" }, { type: "steer_refused", surface: surfaceId, why }, { actor: "juno.console" });
        return { surface: this.#surfaces.get(surfaceId), error: `the steer is refused: ${why}` };
      }
      if ("review" in request) {
        if (this.#queue === null) return { surface: this.#surfaces.get(surfaceId), error: "this service holds no decision queue" };
        return { surface: this.#surfaces.get(surfaceId), addressed: this.#queue.addressReview(this.#surfaces, surfaceId, request.review) };
      }
      if ("clear" in request) {
        // §12: queue.clear is the principal's; the queue checks the surface itself (D-277, D-316).
        if (this.#queue === null) return { surface: this.#surfaces.get(surfaceId), error: "this service holds no decision queue" };
        return { surface: this.#surfaces.get(surfaceId), cleared: this.#queue.clear(this.#surfaces, surfaceId, request.clear) };
      }
      if (request.view === "queue") {
        if (this.#queue === null) return { surface: this.#surfaces.get(surfaceId), error: "this service holds no decision queue" };
        // JUNO's own words only (ids, reasons, kinds, times): it changes nothing (D-298).
        if (this.#surfaces.get(surfaceId)?.journal_read !== true) return { surface: this.#surfaces.get(surfaceId), error: "this surface has no journal_read, so it reads nothing (§3.4.1)" };
        return { surface: this.#surfaces.get(surfaceId), queue: this.#queue.view(this.#layer.now()), presentations: this.#queue.sent().slice(-20), reviews: this.#queue.reviews() };
      }
      if (request.view === "tasks") return { ...this.#read.tasks(surfaceId) };
      if (request.view === "parks") return { ...this.#read.parks(surfaceId) };
      return { ...this.#read.trajectory(surfaceId, request.record, { ...(request.from === undefined ? {} : { from: request.from }), ...(request.limit === undefined ? {} : { limit: request.limit }) }) };
    } catch (error: unknown) {
      const surface: Surface | null = this.#surfaces.get(surfaceId);
      return { surface, error: error instanceof SurfaceError || error instanceof QueueError ? error.message : `JUNO could not answer: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
}

function answers(line: string, expected: Buffer): boolean {
  try {
    const parsed = Answer.safeParse(JSON.parse(line));
    if (!parsed.success) return false;
    const given = Buffer.from(parsed.data.answer, "hex");
    return given.length === expected.length && timingSafeEqual(given, expected);
  } catch {
    return false;
  }
}


/**
 * The console reads only a file that is a challenge (D-300): beside the socket it connected to, named with the challenge
 * prefix, a regular file of this user's own, mode 0600, holding exactly 64 hex digits. A socket someone else serves can
 * therefore never make the console read and send back any other file.
 */
export function readChallenge(socketPath: string, challenge: string): string {
  if (dirname(challenge) !== dirname(socketPath) || !basename(challenge).startsWith(CHALLENGE_PREFIX) || !/^[0-9a-f]{32}$/.test(basename(challenge).slice(CHALLENGE_PREFIX.length))) throw new Error("the service named a file that is not a console challenge beside its socket, so the console read nothing (D-300)");
  const fd = openSync(challenge, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const facts = fstatSync(fd);
    if (!facts.isFile() || facts.uid !== (process.getuid?.() ?? -1) || (facts.mode & 0o777) !== 0o600 || facts.size !== 64) throw new Error("the challenge is not a 0600 file of this user's own holding a challenge, so the console read nothing (D-300)");
    const text = readFileSync(fd, "utf8");
    if (!/^[0-9a-f]{64}$/.test(text)) throw new Error("the challenge file does not hold a challenge, so the console sent nothing (D-300)");
    return text;
  } finally {
    closeSync(fd);
  }
}

/**
 * The console's side of the socket: connects, answers the challenge by reading the file it names (which only the
 * runner's own uid can read), and answers the open surface and a function that sends one request and resolves with its
 * answer. Used by `juno console`.
 */
export function connectConsole(socketPath: string): Promise<{ readonly surface: Surface; readonly ask: (request: unknown) => Promise<Record<string, unknown>>; readonly close: () => void }> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    let buffered = "";
    let opened = false;
    const waiting: ((answer: Record<string, unknown>) => void)[] = [];
    socket.setTimeout(30_000, () => socket.destroy(new Error("the service did not answer")));
    socket.on("error", (error) => {
      if (!opened) reject(error);
    });
    socket.on("close", () => {
      if (!opened) reject(new Error("the service closed the connection"));
      for (const waiter of waiting.splice(0)) waiter({ error: "the service closed the connection", closed: true });
    });
    socket.on("data", (chunk: Buffer) => {
      buffered += chunk.toString("utf8");
      for (;;) {
        const newline = buffered.indexOf("\n");
        if (newline === -1) return;
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(line) as Record<string, unknown>;
        } catch {
          socket.destroy(new Error("the service's answer could not be read"));
          return;
        }
        if (!opened && typeof message["challenge"] === "string") {
          let answer: string;
          try {
            answer = readChallenge(socketPath, message["challenge"]);
          } catch (error: unknown) {
            socket.destroy(new Error(`the console could not read the service's challenge: ${error instanceof Error ? error.message : String(error)}`));
            return;
          }
          socket.write(`${JSON.stringify({ answer })}\n`);
          continue;
        }
        if (!opened) {
          if (typeof message["refused"] === "string") {
            reject(new Error(message["refused"]));
            socket.destroy();
            return;
          }
          opened = true;
          socket.setTimeout(0);
          resolve({
            surface: message["surface"] as Surface,
            ask: (request) => new Promise((answer) => {
              waiting.push(answer);
              socket.write(`${JSON.stringify(request)}\n`);
            }),
            close: () => socket.end(),
          });
          continue;
        }
        waiting.shift()?.(message);
      }
    });
  });
}
