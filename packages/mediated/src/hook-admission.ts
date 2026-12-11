import { chmodSync } from "node:fs";
import { join } from "node:path";
import { type Server, type Socket, connect, createServer } from "node:net";
import { z } from "zod";
import { listenError, nothingAnswers } from "./hook-service.js";
import { GrantStore, SessionLayer } from "../../enforcement/src/index.js";
import { displayLine, JOURNAL_KEY_PUBLIC_FILE, operatorPath, operatorText } from "../../journal/src/index.js";
import type { MediatedSessions } from "./session.js";
import { HookSessionFile } from "./hook-session-file.js";

/**
 * The hook service's admission socket (plan Increment 6; DECISIONS.md D-196): a Unix-domain socket only the runner can
 * reach (0600), local IPC like the hook's own socket (D-144). `askAdmission` is `juno hook admit`'s side of it.
 */

const MAX_REQUEST_BYTES = 64 * 1024;

/**
 * D-457: a second start of the one service, refused by the journal's one-writer lock, asks this service (which holds the
 * journal) to record it: the modes that start asked for, and why it was refused. Only the runner reaches this socket.
 */
const RefusedStart = z.strictObject({ start_refused: z.strictObject({ modes: z.array(z.string().max(32)).max(8), why: z.string().max(4_000) }) });

/**
 * The admission socket's service: one request line `{ "admit": "<absolute session file path>" }`, one answer line
 * `{ "admitted": true, "task_id": … }` or `{ "admitted": false, "failures": [ … ] }`. Or, from a refused second start
 * (D-457), `{ "start_refused": { "modes": [ … ], "why": "…" } }`, answered `{ "journalled": true }` once it is journalled. It reads the file itself, through the
 * hook layer's own rules, and admits through the hook sessions, which admit through the shared session layer.
 */
export class HookAdmissionService {
  readonly #sessions: MediatedSessions;
  readonly #layer: SessionLayer;
  readonly #server: Server;
  #queue: Promise<void> = Promise.resolve();

  constructor(sessions: MediatedSessions, grants: GrantStore) {
    // D-194: only on a hook layer the shared start-up check opened, whose verified anchor checks these grants.
    this.#layer = SessionLayer.require(sessions.layer, "hook");
    this.#layer.requireGrants(grants);
    this.#sessions = sessions;
    this.#server = createServer((socket) => {
      this.#serve(socket);
    });
  }

  /** Listens on a socket the start-up check judged, with mode 0600: the runner alone may ask for an admission. */
  listen(path: string): Promise<void> {
    try {
      this.#layer.requireSocket(path, 0o600);
    } catch (error: unknown) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    // D-243: a socket file left by a service killed without a stop is removed first, under the journal's lock.
    return this.#layer.clearStaleSocket(path, nothingAnswers).then(() => new Promise<void>((resolve, reject) => {
      // D-247: a socket already in use is named by its real path, with a remedy that works.
      const failed = (error: Error): void => reject(listenError(error, path));
      this.#server.once("error", failed);
      this.#server.listen(path, () => {
        this.#server.off("error", failed);
        try {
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

  close(): Promise<void> {
    return new Promise((resolve) => this.#server.close(() => resolve()));
  }

  /** Admits the session the file names, or says every reason why not, with no descriptor path in any reason (D-247). */
  async admitFile(path: string): ReturnType<HookAdmissionService["admitOrRefuse"]> {
    const answer = await this.admitOrRefuse(path);
    // D-249: each failure as it is printed (`juno hook admit` prints what this service says, as it says it).
    return answer.admitted ? answer : { admitted: false, failures: answer.failures.map((failure) => displayLine(operatorText(failure))) };
  }

  private async admitOrRefuse(path: string): Promise<{ readonly admitted: true; readonly task_id: string; readonly check?: { readonly journal: string; readonly anchors: string; readonly key: string } } | { readonly admitted: false; readonly failures: readonly string[] }> {
    const refusals = this.#layer.fileRefusals("the session file", path);
    if (refusals.length > 0) return { admitted: false, failures: refusals };
    let file: z.output<typeof HookSessionFile>;
    try {
      const parsed = HookSessionFile.safeParse(JSON.parse(this.#layer.readFile(path)));
      if (!parsed.success) return { admitted: false, failures: [`the session file ${path} is not a hook session file: ${parsed.error.message}`] };
      file = parsed.data;
    } catch (error: unknown) {
      return { admitted: false, failures: [`the session file ${path} cannot be read as JSON: ${error instanceof Error ? error.message : String(error)}`] };
    }
    const failures: string[] = [];
    for (const grantFile of file.grants) {
      // D-196: read under the start-up check's rules, and stored only once its operator signature is verified.
      const loaded = this.#sessions.loadGrant(grantFile);
      if (!loaded.ok) failures.push(...loaded.failures);
    }
    if (failures.length > 0) {
      // D-198 (autopilot ruling): a refusal for its grant files is journalled under the session, like any refused admission.
      await this.#sessions.refuse(file.session, failures);
      return { admitted: false, failures };
    }
    const admitted = await this.#sessions.admit(file.session, { grantFiles: file.grants });
    if (!admitted.admitted) return admitted;
    // The operator's check of this session's journal against the anchors (§3.4.1, D-198): the paths this service uses.
    const at = (what: string): string | undefined => this.#layer.spec.state.find((item) => item.what === what)?.path;
    const keys = at("the journal key folder");
    const anchors = at("the anchor repository clone");
    return keys === undefined || anchors === undefined ? admitted : { ...admitted, check: { journal: operatorPath(this.#layer.path), anchors: operatorPath(anchors), key: join(operatorPath(keys), JOURNAL_KEY_PUBLIC_FILE) } };
  }

  #serve(socket: Socket): void {
    const chunks: Buffer[] = [];
    let size = 0;
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_REQUEST_BYTES) {
        socket.destroy();
        return;
      }
      chunks.push(chunk);
      const text = Buffer.concat(chunks).toString("utf8");
      const newline = text.indexOf("\n");
      if (newline === -1) return;
      socket.pause();
      this.#queue = this.#queue.then(async () => {
        let answer: unknown;
        try {
          const line: unknown = JSON.parse(text.slice(0, newline));
          const refusedStart = RefusedStart.safeParse(line);
          if (refusedStart.success) {
            this.#layer.noteRefusedStart(refusedStart.data.start_refused.modes, refusedStart.data.start_refused.why);
            answer = { journalled: true };
          } else {
            const request = z.strictObject({ admit: z.string() }).safeParse(line);
            answer = request.success ? await this.admitFile(request.data.admit) : { admitted: false, failures: ["JUNO could not read the admission request"] };
          }
        } catch (error: unknown) {
          answer = { admitted: false, failures: [`JUNO could not admit the session: ${error instanceof Error ? error.message : String(error)}`] };
        }
        socket.end(`${JSON.stringify(answer)}\n`);
      });
    });
  }
}


/** `juno hook admit`'s request: asks the service on `socketPath` to admit the session file; resolves with its answer. */
export function askAdmission(socketPath: string, file: string): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    const socket = connect(socketPath);
    let text = "";
    socket.setTimeout(30_000, () => socket.destroy(new Error("the hook service did not answer")));
    socket.on("connect", () => socket.write(`${JSON.stringify({ admit: file })}\n`));
    socket.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
    socket.on("error", reject);
    socket.on("end", () => {
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error("the hook service's answer could not be read"));
      }
    });
  });
}

/**
 * D-457: a refused second start's request to the running service, on its runner-only admission socket, to journal the
 * refusal. Answers null once the service says it is journalled, otherwise why it could not be (nothing answered there,
 * or something else holds the journal, such as a checkpoint restore).
 */
export function tellRefusedStart(socketPath: string, modes: readonly string[], why: string): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    if (!socketPath.startsWith("/")) {
      resolve("the admission socket is not an absolute path");
      return;
    }
    const socket = connect(socketPath);
    let text = "";
    socket.setTimeout(10_000, () => socket.destroy(new Error("the running service did not answer")));
    socket.on("connect", () => socket.write(`${JSON.stringify({ start_refused: { modes, why: why.slice(0, 4_000) } })}\n`));
    socket.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
    socket.on("error", (error: Error) => resolve(`nothing answered on ${socketPath}: ${error.message}`));
    socket.on("end", () => {
      try {
        resolve(z.strictObject({ journalled: z.literal(true) }).safeParse(JSON.parse(text)).success ? null : "the running service did not say it journalled the refusal");
      } catch {
        resolve("the running service's answer could not be read");
      }
    });
  });
}
