import { platform } from "../../platform/src/index.js";
import { closeSync, fchmodSync, fstatSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { basename, dirname } from "node:path";
import { z } from "zod";

/**
 * The control socket's challenge (spec §3.6; D-276, D-277, D-300), THE one implementation every socket of the runner's
 * uses: the console's and the Service API's (Phase 1 Increment 1.2, D-514). Moved here unchanged from the console's
 * service, so that one function decides whether a connection proved the runner's own uid (D-413).
 *
 * Node gives no way to read a Unix socket's peer credentials, and JUNO starts programs only by `execFile` (CLAUDE.md
 * rule 8), so besides the socket's own mode every connection must answer a challenge only the runner's uid can read: the
 * service writes a fresh random secret to a new file beside the socket, mode 0600, owned by the runner, and names the
 * file; the peer must send the secret back within 10 seconds, on the same connection.
 */

/** §3.6: "within 10 seconds". The specification's number, not a tunable: a service may shorten it, never lengthen it. */
export const CHALLENGE_TIMEOUT_MS = 10_000;

/**
 * The clock a challenge's time limit runs on: calls `fire` once `ms` have passed, and returns a cancel. The service uses a
 * real timer that never keeps the process alive; a test may inject its own and fire it by hand (D-465).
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

const Answer = z.strictObject({ answer: z.string().regex(/^[0-9a-f]{64}$/) });

/** Writes a challenge file: new, 0600, the runner's own, never through a link (D-300). Answers the secret. */
export function writeChallenge(path: string, uid: number): Buffer {
  const secret = randomBytes(32);
  const fd = platform().files.open(path, "make", 0o600);
  try {
    // A default ACL on the folder could add a named reader; mode 0600 sets the ACL mask to none (D-300).
    fchmodSync(fd, 0o600);
    const facts = platform().files.holder(path, fstatSync(fd));
    if (facts.uid !== uid || (facts.mode & 0o077) !== 0) throw new Error("the challenge file is not the runner's own, mode 0600");
    writeSync(fd, secret.toString("hex"));
  } finally {
    closeSync(fd);
  }
  return secret;
}

/** Removes a challenge file that may already be gone. */
export function removeChallenge(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone.
  }
}

/** Whether `line` is the answer `{ "answer": "<hex>" }` holding exactly `expected`, compared in constant time. */
export function answersChallenge(line: string, expected: Buffer): boolean {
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
 * The client reads only a file that is a challenge (D-300): beside the socket it connected to, named with `prefix` and 32
 * hex digits, a regular file of this user's own, mode 0600, holding exactly 64 hex digits. A socket someone else serves
 * can therefore never make the client read and send back any other file. `what` names the client in its refusals.
 */
export function readChallengeFile(socketPath: string, challenge: string, prefix: string, what: string): string {
  if (dirname(challenge) !== dirname(socketPath) || !basename(challenge).startsWith(prefix) || !/^[0-9a-f]{32}$/.test(basename(challenge).slice(prefix.length))) throw new Error(`the service named a file that is not a ${what} challenge beside its socket, so the ${what} read nothing (D-300)`);
  const fd = platform().files.open(challenge, "read");
  try {
    const facts = fstatSync(fd);
    const holder = platform().files.holder(challenge, facts);
    if (!facts.isFile() || holder.uid !== platform().accounts.self.started || (holder.mode & 0o777) !== 0o600 || facts.size !== 64) throw new Error(`the challenge is not a 0600 file of this user's own holding a challenge, so the ${what} read nothing (D-300)`);
    const text = readFileSync(fd, "utf8");
    if (!/^[0-9a-f]{64}$/.test(text)) throw new Error(`the challenge file does not hold a challenge, so the ${what} sent nothing (D-300)`);
    return text;
  } finally {
    closeSync(fd);
  }
}

/**
 * Whether nothing answers on the Unix socket at `socketPath`: a connection to it is refused (D-243). Any other outcome
 * (it answers, or the attempt fails for another reason) is "something may": the file is then never removed.
 */
export function nothingAnswers(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = platform().channels.connect(socketPath);
    probe.once("connect", () => {
      probe.destroy();
      resolve(false);
    });
    probe.once("error", (error: Error) => {
      probe.destroy();
      resolve(platform().channels.left(error));
    });
  });
}
