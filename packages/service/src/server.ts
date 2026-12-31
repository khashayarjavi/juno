import { platform } from "../../platform/src/index.js";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { type Server, type Socket, createServer } from "node:net";
import { z } from "zod";
import type { EffectiveParameters } from "../../config/src/index.js";
import { GRANT_SIGNATURE_MAX, InternetHost } from "../../contracts/src/index.js";
import { SessionLayer } from "../../enforcement/src/index.js";
import { CHALLENGE_TIMEOUT_MS, type ChallengeTimer, answersChallenge, nothingAnswers, readChallengeFile, realChallengeTimer, removeChallenge, writeChallenge } from "./challenge.js";
import { API_LAYERS, ServiceError, type SessionManager } from "./manager.js";
import { Attachments } from "./attachments.js";
import type { ProjectServers } from "./project-servers.js";
import type { CustomProvider, ProviderControl } from "./providers.js";
import type { ExtensionControl, InstallFrom } from "./extensions.js";
import { SERVICE_API_MAX_REQUEST_BYTES, SERVICE_HISTORY_PAGE } from "./parameters.js";
import { ProjectFile, PACKAGE_HASH, PARK_DECISIONS, type ParkDecision } from "./records.js";
import type { EngineTasks } from "./tasks.js";
import { TOOL_CLASSES, type ToolClass } from "./tools.js";
import { SCREENS, type Screen } from "./view.js";

/**
 * The Service API, version 1 (layer L0; spec/architecture.md §3; Phase 1 Increment 1.2 item 1; D-514, D-515).
 *
 * The only way into the service for every surface (the TUI, the CLI) and for tests: a Unix control socket owned by the
 * runner, mode 0600, never a network port. Every connection must first answer the challenge of spec §3.6 (D-300): until
 * it has, nothing is read and nothing is answered but the refusal. A connection that answered is the principal's.
 *
 * The protocol, one JSON line each way:
 *   service → `{ "challenge": "<file>" }`; client → `{ "answer": "<hex>" }`;
 *   service → `{ "api": { "version": "1.0.0", "operations": [...] }, "principal": "operator" }` (or `{ "refused" }`);
 *   then per request `{ "v": 1, "id": <id>, "op": "<operation>", "args": { ... } }`, answered (in any order) by
 *   `{ "id": <id>, "ok": true, "result": ... }` or `{ "id": <id>, "ok": false, "error": { "code", "message" } }`;
 *   and, for each watch, `{ "stream": "<watch id>", "entry": { "seq", "note" }, "view": <view> }` for every note the session
 *   journals, with its view (`view.ts`, null for a note that shows nothing; version 1.1, D-534).
 *
 * Version 1.2 (Phase 1 Increment 1.6; D-545), additive: `sessions.create` may leave out its engine and model (the
 * project's defaults are used) and say whether the operator attends the session; `sessions.switch`; `models.list`.
 *
 * Version 1.3 (Phase 1 Increment 1.7; D-547), additive: `sessions.changes` (what each run of a session changed, and
 * what is undone) and `sessions.undo` (the last change, the last `count`, or one file's); `sessions.show`'s `next` says
 * whether the session may undo now.
 *
 * Version 1.4 (the director's ruling of 2026-12-22; D-586), additive: `grants.draft` says which approval method the
 * operator uses now, and `projects.show` says that and how the project's grant was approved (`approval`).
 *
 * Version 1.5 (the director's ruling of 2026-12-22 item 2; D-594), additive: `providers.*`, the operator's AI providers
 * and their keys, managed in JUNO. A key comes in one request (`providers.offer`) and is in no answer, note or error.
 *
 * Version 1.6 (Phase 2 Increment 2.1), additive: `extensions.*`, the installed packages: install (from an https git
 * address, files sent from the operator's machine, or a choice of several found), list, show, enable, disable, decide a
 * waiting upgrade, go back, and remove.
 *
 * Version 1.7 (Phase 2 Increment 2.2), additive: `skills.list` (the skills on in a project), `skills.found` (the ones in
 * the project's own folder that he has not turned on as they are now), `extensions.install` of one of those at the
 * content he was shown, and `sessions.send` with the `skill` the operator names; with one, `text` may be empty.
 *
 * Version 1.8 (Phase 2 Increment 2.3), additive: `agents.list` (the agents on in a project), `sessions.create` with the
 * `agent` the session works as, and `profiles.list` of a `project`, which adds the profiles of the packages on there.
 *
 * Version 1.9 (Phase 2 Increment 2.4), additive: `tools.*`, the tool servers on in a project: list them, look at one's
 * tools, keep or delete a key of its, and draft the operator's approval of its tools or of one call; `grants.held`, a
 * tool draft that waits for `grants.sign`. A key comes in one request (`tools.key`) and is in no answer, note or error.
 *
 * Version 1.10 (Phase 2 Increment 2.5), additive: a package's view has its `order` among the plugins, and a session's
 * history the views `plugin` (one that failed, and what JUNO did) and `plugin_words` (what one adds or shows).
 *
 * Version 1.11 (Phase 2 Increment 2.6), additive: a system is a package. Its view has its `parts`, its `documents` and
 * what is not active yet (`later`); an upgrade's changes name the parts that changed; and a session's history has the
 * view `document` (a reference document opened, given whole, or not read because the model has no room for it).
 *
 * Version 1.12 (Phase 2 Increment 2.8), additive: a package's view says whether the version before was ever on
 * (`before_was_on`); `extensions.back` to one that never was leaves the package off.
 *
 * Version 1.13 (Phase 2 Increment 2.9), additive: a failed turn's outcome says whether the session goes on (`goes_on`); a
 * provider's and `models.list`'s models say which are known to need payment (`paid`); `sessions.next` says what a new
 * session would start on; a tool call's view has its `target` (its file or command), and a call blocked by any guard
 * shows as a denied `decision`; a package's view has `asks_grouped`; `engines.check` has an engine do one real task
 * (read a file, edit it, undo it) in a scratch folder, and says what happened (`set_up` false: it has no model yet).
 *
 * Version 1.14 (Phase 3A Increment 3A.3), additive: `sessions.undo` answers what somebody else changed since (`since`)
 * instead of taking it away, and goes on when asked with `anyway`.
 *
 * Version 1.15 (Phase 3A Increment 3A.4), additive: `projects.show` says how strongly this machine holds an AI's program
 * (`protection`), and a draft's words say it before he signs.
 *
 * Version 1.16 (Phase 3A Increment 3A.5), additive: `projects.closed` names a project's files no AI may open (P3A-R3),
 * and `projects.serve`, `projects.served` and `projects.unserve` run its own web server in the sandbox for his browser.
 *
 * Version 1.17 (Phase 3A Increment 3A.6), additive: a package's view says what holds its programs here (`holds`), and
 * whether going back leaves it on anywhere (`before_stays`): a version turned on in one project is on in no other.
 *
 * Version 1.18 (Phase 3A Increment 3A.7), additive: `service.stop` asks the service to stop as it does at a signal, where
 * no service manager of the system's does (D-731). It answers with the number of its process, which ends after.
 *
 * Version 1.19 (Phase 3B, for the desktop app), additive: `sessions.watch` and `sessions.history` take the `screen` their
 * views are for (`page` keeps what Farsi needs; without it they are a terminal's, as before); `sessions.list` and
 * `sessions.show` give a session's `title` and what it `used`; `sessions.show` says what would allow a parked call as
 * facts (`fix`), beside the remedy's words.
 *
 * Version 1.20 (Phase 3B, for the desktop app), additive: `models.list` says which parameter picks the model behind an
 * engine's one name (`picks`); `sessions.create` and `sessions.switch` take `values` of the session's own layer, so a
 * session starts on that pick, and a switch to another pick goes on in a new session; a session that continues another
 * has its title.
 *
 * Version 1.21 (Phase 3B, for the desktop app), additive: `sessions.list` and `sessions.show` say what a session `wants` of
 * him, whether it is `at_work`, and on what (`doing`); a decision and a result name the tool as the model `called` it;
 * `sessions.changes` and `sessions.undo` answer with a mark of what they showed (`seen`), which an undo may name, and is
 * then refused when it is another by then; `projects.list`, `projects.show`, `projects.find`, `sessions.changes`,
 * `sessions.undo` and `sessions.show` take `screen` as `sessions.history` does: each path then has its words for that
 * screen beside it (`shown`). A tool whose name no request can carry is refused. A package's waiting
 * version says what would hold its own programs (`holds`).
 *
 * Version 1.22 (Phase 3A Increment 3A.9; D-757), additive: a watched session also says `{ "stream", "partial": [lines] }`, the
 * words so far of an answer that is still being written, empty once they stand in the conversation; `sessions.show`'s `next`
 * says whether he may write while the model works (`steer`), which `sessions.send` then takes; a session's history has the
 * views `notice` (what the engine tells him while it works) and `todos` (the model's list of steps).
 *
 * A version is `MAJOR.MINOR.PATCH`: a request names the major it speaks (`v`), and another major is refused. A change a
 * client written for this version could fail is a new major.
 *
 * Version 1.23 (the operator's first use, fault 1; D-764), additive: what a session is parked on may be allowed `always` in its project
 * (`tools.draft_call`), or declined, so that the work goes on without it (`queue.decide`); `fix` says which.
 *
 * Version 1.24 (D-769), additive: `grants.draft` takes `hosts`, the whole list of addresses he adds to those a project's
 * installing commands may reach; a grant's status says whether it is `older` than that.
 *
 * Version 1.25 (D-770), additive: `grants.draft` takes `server_files`, the whole list of secret files a project's own web
 * server may read, and a server's view names them (`files`).
 *
 * Version 1.26 (D-777 to D-782), additive: `providers.custom`, a provider he describes; `providers.offer` takes the
 * `account` ID some need; `providers.test` asks a model one small real question with a tool call and takes its `model`;
 * a provider's view says its `cost`, `note`, what it `needs` and, for one of his, where it is (`own`).
 *
 * Version 1.27 (D-783), additive: `attachments.*`, the files he attaches, sent in pieces; `sessions.send` takes `files`,
 * and `secrets` for those in which JUNO saw a secret, with which he says they may go to this model's provider;
 * `models.list` says which models take `files`, see pictures (`sees`, null where it is not known) and take a PDF.
 *
 * Version 1.28 (D-786), additive: the service answers before its engines are proven. `engines.list` takes `proven`,
 * which waits for the proofs.
 * Version 1.30 (the director's point 6; D-799), additive: `providers.key_add`, `key_use`, `key_rename` and `key_remove`,
 * and each provider's `keys` in `providers.list`: several keys, the one in use, and which reached its limit.
 *
 * Version 1.29 (the director's point 4; D-794 to D-796), additive: `sessions.delete` deletes conversations for good (one,
 * several, or all of a project's), and `sessions.rename` names one.
 * After `service.stop` every other request is refused with the code `ending`.
 */
export const SERVICE_API_VERSION = "1.30.0";
const MAJOR = 1;

/** The principal of every connection that answered the challenge (spec §3.6, D-277). */
export const API_PRINCIPAL = "operator";
const CHALLENGE_PREFIX = ".juno-api-challenge-";

const Id = z.string().min(1).max(64);
const SCREEN_NAMES = Object.keys(SCREENS) as [Screen, ...Screen[]];
const OnScreen = z.enum(SCREEN_NAMES).optional();
const Text = z.string().min(1).max(256);
/** Values of a session's own layer, by parameter; each is judged as `parameters.set` judges one. */
const Values = z.record(Text, z.unknown());

/**
 * THE operations of Service API 1 (D-514): each with the arguments it takes. One table, read by the server's dispatch
 * and published to every client in the greeting.
 */
const OPERATIONS = {
  "projects.add": z.strictObject({ name: Text, path: z.string().min(1).max(4096) }),
  "projects.list": z.strictObject({ screen: OnScreen }),
  "projects.show": z.strictObject({ project: Id, screen: OnScreen }),
  "projects.closed": z.strictObject({ project: Id }),
  "projects.serve": z.strictObject({ project: Id, script: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]*$/, "the name of a script").max(128).optional() }),
  "projects.served": z.strictObject({ project: Id }),
  "projects.unserve": z.strictObject({ project: Id }),
  "projects.find": z.strictObject({ path: z.string().min(1).max(4096), screen: OnScreen }),
  "profiles.list": z.strictObject({ project: Id.optional() }),
  "grants.levels": z.strictObject({}),
  "grants.draft": z.union([z.strictObject({ project: Id.optional(), name: Text.optional(), path: z.string().min(1).max(4096).optional(), trust: Id.optional() }), z.strictObject({ project: Id, hosts: z.array(InternetHost).max(64) }), z.strictObject({ project: Id, server_files: z.array(ProjectFile).max(16) })]),
  "grants.sign": z.strictObject({ draft: Id, signature: z.string().min(1).max(GRANT_SIGNATURE_MAX) }),
  "sessions.create": z.strictObject({ project: Id, engine: Text.optional(), model: Text.optional(), profile: Text.optional(), agent: Id.optional(), attended: z.boolean().optional(), values: Values.optional() }),
  "sessions.next": z.strictObject({ project: Id, engine: Text.optional(), model: Text.optional(), profile: Text.optional(), agent: Id.optional() }),
  "sessions.switch": z.strictObject({ session: Id, engine: Text.optional(), model: Text, values: Values.optional() }),
  "sessions.list": z.strictObject({ project: Id.optional() }),
  "sessions.show": z.strictObject({ session: Id, screen: OnScreen }),
  "sessions.send": z.union([z.strictObject({ session: Id, text: z.string().min(1) }), z.strictObject({ session: Id, text: z.string(), skill: Id }), z.strictObject({ session: Id, text: z.string(), skill: Id.optional(), files: z.array(Id).min(1).max(100), secrets: z.array(Id).max(100).optional() })]),
  "attachments.start": z.strictObject({ project: Id, name: z.string().min(1).max(1024), size: z.number().int().min(0) }),
  "attachments.add": z.strictObject({ file: Id, data: z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/) }),
  "attachments.finish": z.strictObject({ file: Id }),
  "attachments.drop": z.strictObject({ file: Id }),
  "sessions.watch": z.strictObject({ session: Id, screen: OnScreen }),
  "sessions.unwatch": z.strictObject({ watch: Id }),
  "sessions.stop": z.strictObject({ session: Id }),
  "sessions.delete": z.union([z.strictObject({ sessions: z.array(Id).min(1).max(1000) }), z.strictObject({ project: Id })]),
  "sessions.rename": z.strictObject({ session: Id, title: z.string().min(1).max(500) }),
  "sessions.resume": z.strictObject({ session: Id, grants: z.array(Text).max(100).optional() }),
  "sessions.changes": z.strictObject({ session: Id, screen: OnScreen }),
  "sessions.undo": z.strictObject({ session: Id, count: z.number().int().min(1).max(1000).optional(), file: z.string().min(1).max(4096).optional(), anyway: z.literal(true).optional(), seen: Id.optional(), screen: OnScreen }),
  "sessions.history": z.strictObject({ session: Id, from: z.number().int().min(0).optional(), limit: z.number().int().min(1).optional(), screen: OnScreen }),
  "engines.list": z.strictObject({ proven: z.boolean().optional() }),
  "models.list": z.strictObject({ project: Id.optional() }),
  "providers.list": z.strictObject({ project: Id.optional() }),
  "providers.offer": z.strictObject({ provider: Id, key: z.string().min(1).max(4096).optional(), account: z.string().min(1).max(128).optional() }),
  "providers.custom": z.strictObject({ provider: Id.optional(), title: z.string().min(1).max(60), address: z.string().min(1).max(2048), key: z.string().min(1).max(4096).optional(), form: Id.optional(), model: z.string().min(1).max(200).optional() }),
  "providers.add": z.strictObject({ offer: Id, models: z.array(Text).min(1).max(1000) }),
  "providers.test": z.strictObject({ provider: Id, model: z.string().min(1).max(200).optional() }),
  "providers.remove": z.strictObject({ provider: Id }),
  "providers.key_add": z.strictObject({ provider: Id, name: z.string().min(1).max(40), key: z.string().min(1).max(4096) }),
  "providers.key_use": z.strictObject({ provider: Id, id: z.int().min(1).max(999999) }),
  "providers.key_rename": z.strictObject({ provider: Id, id: z.int().min(1).max(999999), name: z.string().min(1).max(40) }),
  "providers.key_remove": z.strictObject({ provider: Id, id: z.int().min(1).max(999999) }),
  "service.stop": z.strictObject({}),
  "engines.check": z.strictObject({ engine: Id, model: Text.optional(), seconds: z.int().min(1).max(3600) }),
  "extensions.list": z.strictObject({ project: Id.optional() }),
  "extensions.show": z.strictObject({ package: Id, project: Id.optional() }),
  "extensions.install": z.union([z.strictObject({ address: z.string().min(1).max(2048) }), z.strictObject({ upload: Id }), z.strictObject({ offer: Id, path: z.string().max(4096) }), z.strictObject({ project: Id, path: z.string().min(1).max(4096), hash: z.string().regex(PACKAGE_HASH) })]),
  "extensions.enable": z.strictObject({ package: Id, hash: z.string().regex(PACKAGE_HASH), project: Id.optional() }),
  "extensions.disable": z.strictObject({ package: Id, project: Id.optional() }),
  "extensions.decide": z.strictObject({ package: Id, hash: z.string().regex(PACKAGE_HASH), decision: z.enum(["accept", "refuse"]) }),
  "extensions.back": z.strictObject({ package: Id }),
  "extensions.remove": z.strictObject({ package: Id }),
  "agents.list": z.strictObject({ project: Id }),
  "skills.list": z.strictObject({ project: Id }),
  "skills.found": z.strictObject({ project: Id }),
  "tools.list": z.strictObject({ project: Id }),
  "tools.look": z.strictObject({ project: Id, package: Id }),
  "tools.key": z.strictObject({ project: Id, package: Id, key: Text, value: z.string().min(1).max(4096).nullable() }),
  "tools.draft": z.strictObject({ project: Id, package: Id, seen: Id, classes: z.record(z.string().min(1).max(128), z.enum([...TOOL_CLASSES, "off"])) }),
  "tools.draft_call": z.strictObject({ session: Id, always: z.literal(true).optional() }),
  "grants.held": z.strictObject({ draft: Id }),
  "parameters.schema": z.strictObject({}),
  "parameters.effective": z.strictObject({ scope: z.enum(["service", ...API_LAYERS]), target: Id.optional() }),
  "parameters.set": z.strictObject({ scope: Text, target: Id, id: Text, value: z.unknown() }),
  "queue.list": z.strictObject({}),
  "queue.decide": z.strictObject({ session: Id, decision: z.enum(PARK_DECISIONS), grants: z.array(Text).max(100).optional() }),
} as const;
export type Operation = keyof typeof OPERATIONS;
export const SERVICE_OPERATIONS = Object.freeze(Object.keys(OPERATIONS).sort()) as readonly Operation[];

const Request = z.strictObject({ v: z.number().int(), id: z.union([z.string().min(1).max(64), z.number().int()]), op: z.string().min(1).max(64), args: z.record(z.string(), z.unknown()).optional() });

export type ServiceApiOptions = {
  readonly manager: SessionManager;
  /** The service's effective parameters now (read on every use: the API's parameters are hot). */
  readonly parameters: () => EffectiveParameters;
  /** The operator's providers and their keys (D-594), when an engine the service hosts has them. */
  readonly providers?: ProviderControl;
  /** The projects' own web servers (Phase 3A Increment 3A.5), where the system's sandbox holds a program. */
  readonly servers?: ProjectServers;
  /** The installed packages (Phase 2 Increment 2.1), when the extensions package is part of this service. */
  readonly extensions?: ExtensionControl;
  /** Runs one real task on an engine (Phase 2 Increment 2.9 item 3), when the service hosts engines. */
  readonly tasks?: EngineTasks;
  /** Stops the service, as a signal does, once this answer is on its way (3A.7). */
  readonly stop?: () => void;
  /** Settles once every listed engine is proven or taken off the list (D-786). */
  readonly proven?: () => Promise<void>;
  readonly uid?: number;
  readonly challengeTimeoutMs?: number;
  readonly challengeTimer?: ChallengeTimer;
};

type Connection = { authenticated: boolean; readonly watches: Map<string, () => void> };

export class ServiceApiServer {
  #ending = false;
  readonly #layer: SessionLayer;
  readonly #options: ServiceApiOptions;
  readonly #server: Server;
  readonly #connections = new Map<Socket, Connection>();
  #path: string | null = null;

  constructor(layer: unknown, options: ServiceApiOptions) {
    // D-194: only on the one service's layer, which the shared start-up check opened (D-518).
    this.#layer = SessionLayer.require(layer, "hook");
    this.#options = options;
    this.#server = createServer((socket) => {
      this.#serve(socket);
    });
  }

  /** Listens on a socket the start-up check judged, then makes it 0600: the runner alone may connect (D-276). */
  async listen(path: string): Promise<void> {
    this.#layer.requireSocket(path, 0o600);
    await this.#layer.clearStaleSocket(path, nothingAnswers);
    this.#path = path;
    await platform().channels.listen(this.#server, path, 0o600);
  }

  close(): Promise<void> {
    this.#options.servers?.close();
    for (const [socket, connection] of this.#connections) {
      for (const stop of connection.watches.values()) stop();
      socket.destroy();
    }
    return new Promise((resolve) => this.#server.close(() => resolve()));
  }

  #serve(socket: Socket): void {
    const path = this.#path;
    if (path === null) {
      socket.destroy();
      return;
    }
    const connection: Connection = { authenticated: false, watches: new Map() };
    this.#connections.set(socket, connection);
    const send = (message: unknown): void => {
      if (!socket.writableEnded && !socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
    };
    const challengePath = join(dirname(path), `${CHALLENGE_PREFIX}${randomBytes(16).toString("hex")}`);
    let secret: Buffer | null;
    try {
      secret = writeChallenge(challengePath, this.#options.uid ?? platform().accounts.self.started);
    } catch {
      removeChallenge(challengePath);
      socket.end(`${JSON.stringify({ refused: "JUNO could not write the challenge, so nothing is served (D-300)" })}\n`);
      this.#connections.delete(socket);
      return;
    }
    const cancelTimer = (this.#options.challengeTimer ?? realChallengeTimer)(() => {
      removeChallenge(challengePath);
      secret = null;
      socket.end(`${JSON.stringify({ refused: "the challenge was not answered in time, so nothing is served (D-300)" })}\n`);
    }, Math.min(this.#options.challengeTimeoutMs ?? CHALLENGE_TIMEOUT_MS, CHALLENGE_TIMEOUT_MS));
    send({ challenge: challengePath });

    let buffered = "";
    socket.on("data", (chunk: Buffer) => {
      buffered += chunk.toString("utf8");
      const limit = this.#options.parameters().read(SERVICE_API_MAX_REQUEST_BYTES);
      for (;;) {
        const newline = buffered.indexOf("\n");
        if (newline === -1) {
          if (Buffer.byteLength(buffered, "utf8") > limit) socket.destroy();
          return;
        }
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        if (Buffer.byteLength(line, "utf8") > limit) {
          socket.destroy();
          return;
        }
        if (!connection.authenticated) {
          // The first line must be the answer; nothing else is read before it.
          cancelTimer();
          removeChallenge(challengePath);
          const expected = secret;
          secret = null;
          if (expected === null || !answersChallenge(line, expected)) {
            socket.end(`${JSON.stringify({ refused: "the challenge was not answered by the runner's own user, so nothing is served (D-300)" })}\n`);
            return;
          }
          connection.authenticated = true;
          send({ api: { version: SERVICE_API_VERSION, operations: SERVICE_OPERATIONS }, principal: API_PRINCIPAL });
          continue;
        }
        void this.#answer(connection, line, send).then(send);
      }
    });
    socket.on("close", () => {
      cancelTimer();
      removeChallenge(challengePath);
      for (const stop of connection.watches.values()) stop();
      this.#connections.delete(socket);
    });
    socket.on("error", () => socket.destroy());
  }

  async #answer(connection: Connection, line: string, send: (message: unknown) => void): Promise<Record<string, unknown>> {
    let request: z.infer<typeof Request>;
    try {
      const parsed = Request.safeParse(JSON.parse(line));
      if (!parsed.success) return { id: null, ok: false, error: { code: "bad_request", message: "JUNO could not read the request: it is { v, id, op, args }" } };
      request = parsed.data;
    } catch {
      return { id: null, ok: false, error: { code: "bad_request", message: "JUNO could not read the request: it is not JSON" } };
    }
    const { id } = request;
    const fail = (error: unknown): Record<string, unknown> => ({ id, ok: false, error: error instanceof ServiceError ? { code: error.code, message: error.message } : { code: "refused", message: `JUNO could not answer: ${error instanceof Error ? error.message : String(error)}` } });
    if (request.v !== MAJOR) return fail(new ServiceError("bad_request", `this service speaks Service API ${String(MAJOR)} (${SERVICE_API_VERSION}), not ${String(request.v)}`));
    if (!(request.op in OPERATIONS)) return fail(new ServiceError("bad_request", `Service API ${String(MAJOR)} has no operation ${request.op}`));
    const op = request.op as Operation;
    const args = OPERATIONS[op].safeParse(request.args ?? {});
    if (!args.success) return fail(new ServiceError("bad_request", `the arguments of ${op} are not valid: ${args.error.issues.map((issue) => `${issue.path.join(".") || "args"}: ${issue.message}`).join("; ")}`));
    // Once asked to stop, the service takes nothing new, so whoever opens JUNO meanwhile starts another after it (D-790).
    if (this.#ending && op !== "service.stop") return fail(new ServiceError("ending", "JUNO's service is stopping"));
    try {
      return { id, ok: true, result: await this.#run(connection, op, args.data as Record<string, unknown>, send) };
    } catch (error: unknown) {
      return fail(error);
    }
  }

  /** A project's grant status, where the service has grants at all (Increment 1.3 item 3). */
  #status(project: string): unknown {
    try {
      return this.#options.manager.grantStatus(project);
    } catch {
      return null;
    }
  }

  /** One request to the projects' own web servers; what they refuse is a refusal in their own words. */
  async #withServers<T>(ask: (servers: ProjectServers) => Promise<T>): Promise<T> {
    const { servers } = this.#options;
    if (servers === undefined) throw new ServiceError("refused", `JUNO runs a project's web server only in this computer's own sandbox, and here it has none (protection level ${this.#options.manager.protection.level}). Start it in your own terminal, as you do without JUNO.`);
    try {
      return await ask(servers);
    } catch (error: unknown) {
      throw new ServiceError("refused", error instanceof Error ? error.message : String(error));
    }
  }

  /** One request to the operator's providers; what they refuse is a refusal in their own words. */
  async #withProviders<T>(ask: (providers: ProviderControl) => T | Promise<T>): Promise<T> {
    const providers = this.#options.providers;
    if (providers === undefined) throw new ServiceError("refused", "JUNO cannot keep API keys now: engine open, which uses them, is not part of this service. Run JUNO Setup again.");
    try {
      return await ask(providers);
    } catch (error: unknown) {
      throw new ServiceError("refused", error instanceof Error ? error.message : String(error));
    }
  }

  /** A change of the packages, whatever came of it, and the end of what is not on any more (D-696). */
  async #changePackages<T>(change: (extensions: ExtensionControl) => T | Promise<T>): Promise<T> {
    try {
      return await this.#withExtensions(change);
    } finally {
      this.#options.manager.stopOff();
    }
  }

  /** One request to the installed packages; what they refuse is a refusal in their own words. */
  async #withExtensions<T>(ask: (extensions: ExtensionControl) => T | Promise<T>): Promise<T> {
    const extensions = this.#options.extensions;
    if (extensions === undefined) throw new ServiceError("refused", "JUNO cannot install packages now: its extensions part is not in this service. Run JUNO Setup again.");
    try {
      return await ask(extensions);
    } catch (error: unknown) {
      throw new ServiceError("refused", error instanceof Error ? error.message : String(error));
    }
  }

  async #run(connection: Connection, op: Operation, args: Record<string, unknown>, send: (message: unknown) => void): Promise<unknown> {
    const manager = this.#options.manager;
    const text = (key: string): string => args[key] as string;
    /** The project a request names (one the service has), or null for every project. */
    const project = (): string | null => (args["project"] === undefined ? null : manager.project(text("project")).id);
    const grants = (): string[] => (args["grants"] as string[] | undefined) ?? [];
    const values = () => (args["values"] === undefined ? {} : { values: args["values"] as Record<string, unknown> });
    const start = () => ({
      ...(args["engine"] === undefined ? {} : { engine: text("engine") }),
      ...(args["model"] === undefined ? {} : { model: text("model") }),
      ...(args["profile"] === undefined ? {} : { profile: text("profile") }),
      ...(args["agent"] === undefined ? {} : { agent: text("agent") }),
    });
    const screen = args["screen"] as Screen | undefined;
    const shown = (path: string): { readonly shown?: string } => (screen === undefined ? {} : { shown: SCREENS[screen].one(path) });
    switch (op) {
      case "projects.add":
        return manager.addProject(text("name"), text("path"));
      case "projects.list":
        return manager.projects().map((project) => ({ ...project, ...shown(project.path), grant_status: this.#status(project.id) }));
      case "projects.show":
        return { project: { ...manager.project(text("project")), ...shown(manager.project(text("project")).path) }, effective: manager.effective("project", text("project")), grant_status: this.#status(text("project")), grant_says: manager.grantWords(text("project")), approval: manager.approval(text("project")), protection: manager.protectionOf(text("project")) };
      case "projects.closed":
        return { files: await manager.closedFiles(text("project")) };
      case "projects.serve": {
        const { id, path } = manager.project(text("project"));
        return this.#withServers((servers) => servers.start({ id, path, files: manager.serverFiles(id) }, args["script"] === undefined ? manager.serverScript(id) : text("script")));
      }
      case "projects.served":
        return this.#options.servers?.show(manager.project(text("project")).id) ?? null;
      case "projects.unserve": {
        const { id } = manager.project(text("project"));
        await this.#withServers((servers) => servers.stop(id));
        return this.#options.servers?.show(id) ?? null;
      }
      case "projects.find": {
        const project = manager.projectFor(text("path"));
        return { project: project === null ? null : { ...project, ...shown(project.path), grant_status: this.#status(project.id) } };
      }
      case "profiles.list":
        return manager.profiles(args["project"] === undefined ? undefined : text("project"));
      case "grants.levels":
        return manager.trustLevels();
      case "grants.draft":
        if (args["server_files"] !== undefined) return manager.draftServerFiles(text("project"), args["server_files"] as string[]);
        return manager.draftGrant({
          ...(args["project"] === undefined ? {} : { project: text("project") }),
          ...(args["name"] === undefined ? {} : { name: text("name") }),
          ...(args["path"] === undefined ? {} : { path: text("path") }),
          ...(args["trust"] === undefined ? {} : { trust: text("trust") }),
          ...(args["hosts"] === undefined ? {} : { hosts: args["hosts"] as string[] }),
        });
      case "grants.sign": {
        const signed = manager.signGrant(text("draft"), text("signature"));
        await this.#options.servers?.only(signed.project.id, manager.serverFiles(signed.project.id));
        return signed;
      }
      case "sessions.create":
        return manager.create({
          project: text("project"),
          ...start(),
          ...(args["attended"] === undefined ? {} : { attended: args["attended"] as boolean }),
          ...values(),
        });
      case "sessions.next":
        return manager.next({ project: text("project"), ...start() });
      case "sessions.switch":
        return manager.switchModel(text("session"), { model: text("model"), ...(args["engine"] === undefined ? {} : { engine: text("engine") }), ...values() });
      case "sessions.list":
        return manager.listed(args["project"] === undefined ? undefined : text("project"));
      case "sessions.show":
        return manager.detail(text("session"), screen);
      case "sessions.send":
        return manager.send(text("session"), text("text"), args["skill"] === undefined ? null : text("skill"), (args["files"] as string[] | undefined) ?? [], (args["secrets"] as string[] | undefined) ?? []);
      case "attachments.start":
        return manager.startFile(text("project"), text("name"), args["size"] as number, Attachments.pieceBytes(this.#options.parameters().read(SERVICE_API_MAX_REQUEST_BYTES)));
      case "attachments.add":
        manager.addToFile(text("file"), text("data"));
        return {};
      case "attachments.finish":
        return manager.finishFile(text("file"));
      case "attachments.drop":
        manager.dropFile(text("file"));
        return {};
      case "sessions.watch": {
        const watch = `w${randomBytes(6).toString("hex")}`;
        const session = text("session");
        connection.watches.set(watch, manager.watch(session, (entry) => send({ stream: watch, entry, view: manager.views(session, [entry], screen)[0] ?? null }), (text) => send({ stream: watch, partial: text === "" ? [] : SCREENS[screen ?? "terminal"].lines(text) })));
        return { watch };
      }
      case "sessions.unwatch": {
        const stop = connection.watches.get(text("watch"));
        if (stop === undefined) throw new ServiceError("not_found", `no watch ${text("watch")} on this connection`);
        stop();
        connection.watches.delete(text("watch"));
        return { unwatched: text("watch") };
      }
      case "sessions.stop":
        return manager.stop(text("session"));
      case "sessions.delete":
        return manager.delete(args["project"] === undefined ? { sessions: args["sessions"] as readonly string[] } : { project: text("project") });
      case "sessions.rename":
        return manager.rename(text("session"), text("title"));
      case "sessions.resume":
        return manager.resume(text("session"), grants());
      case "sessions.changes":
        return manager.shownChanges(text("session"), screen);
      case "sessions.undo":
        return manager.undo(text("session"), { ...(args["count"] === undefined ? {} : { count: args["count"] as number }), ...(args["file"] === undefined ? {} : { file: text("file") }), ...(args["anyway"] === true ? { anyway: true } : {}), ...(args["seen"] === undefined ? {} : { seen: text("seen") }) }, API_PRINCIPAL, screen);
      case "sessions.history": {
        const page = this.#options.parameters().read(SERVICE_HISTORY_PAGE);
        const limit = Math.min((args["limit"] as number | undefined) ?? page, page);
        const entries = manager.history(text("session"), (args["from"] as number | undefined) ?? 0, limit);
        const views = manager.views(text("session"), entries, screen);
        return { entries: entries.map((entry, index) => ({ ...entry, view: views[index] ?? null })), limit };
      }
      case "service.stop": {
        const { stop } = this.#options;
        if (stop === undefined) throw new ServiceError("refused", "this service cannot be asked to stop");
        this.#ending = true;
        setImmediate(stop);
        return { pid: platform().processes.pid };
      }
      case "engines.check": {
        const model = args["model"] === undefined ? manager.taskModel(text("engine")) : text("model");
        const { tasks } = this.#options;
        return model === null || tasks === undefined ? { set_up: false } : tasks(text("engine"), model, args["seconds"] as number).then((report) => ({ set_up: true, ...report }));
      }
      case "engines.list":
        if (args["proven"] === true) await this.#options.proven?.();
        return manager.engines();
      case "models.list":
        return manager.models(args["project"] === undefined ? undefined : text("project"));
      case "providers.list":
        return { providers: this.#options.providers?.list() ?? [], usable: manager.models(args["project"] === undefined ? undefined : text("project")).some((model) => model["refusal"] === null) };
      case "providers.offer":
        return this.#withProviders((providers) => providers.offer(text("provider"), args["key"] === undefined ? null : text("key"), args["account"] === undefined ? null : text("account")));
      case "providers.custom":
        return this.#withProviders((providers) => providers.custom(args as CustomProvider));
      case "providers.add":
        return this.#withProviders((providers) => providers.add(text("offer"), args["models"] as string[]));
      case "providers.test":
        return this.#withProviders((providers) => providers.test(text("provider"), args["model"] === undefined ? null : text("model")));
      case "providers.remove":
        await this.#withProviders((providers) => providers.remove(text("provider")));
        return { removed: text("provider") };
      case "providers.key_add":
        return this.#withProviders((providers) => providers.addKey(text("provider"), text("name"), text("key")));
      case "providers.key_use":
        return this.#withProviders((providers) => providers.useKey(text("provider"), args["id"] as number));
      case "providers.key_rename":
        return this.#withProviders((providers) => providers.renameKey(text("provider"), args["id"] as number, text("name")));
      case "providers.key_remove":
        return this.#withProviders((providers) => providers.removeKey(text("provider"), args["id"] as number));
      case "extensions.list":
        return { packages: this.#options.extensions?.list(project()) ?? [], available: this.#options.extensions !== undefined };
      case "extensions.show":
        return this.#withExtensions((extensions) => extensions.show(text("package"), project()));
      case "extensions.install":
        return this.#changePackages((extensions) => extensions.install(args["project"] === undefined ? (args as InstallFrom) : { project: manager.projectFolder(text("project")), path: text("path"), hash: text("hash") }));
      case "extensions.enable":
        return this.#changePackages((extensions) => extensions.enable(text("package"), text("hash"), project()));
      case "extensions.disable":
        return this.#changePackages((extensions) => extensions.disable(text("package"), project()));
      case "extensions.decide":
        return this.#changePackages((extensions) => extensions.decide(text("package"), text("hash"), args["decision"] === "accept"));
      case "extensions.back":
        return this.#changePackages((extensions) => extensions.back(text("package")));
      case "extensions.remove":
        await this.#changePackages((extensions) => {
          // First, so a removal cut short leaves the tools off; and again, for one signed while the removal waited its turn.
          const names = extensions.names(text("package"));
          const end = (): void => names.forEach((name) => manager.endTools(name));
          end();
          return extensions.remove(text("package")).then(end);
        });
        return { removed: text("package") };
      case "agents.list":
        return { agents: manager.agents(text("project")) };
      case "skills.list":
        return { skills: manager.skills(text("project")) };
      case "skills.found":
        return manager.foundSkills(text("project"));
      case "tools.list":
        return { servers: manager.servers(text("project")) };
      case "tools.look":
        return manager.lookAtTools(text("project"), text("package"));
      case "tools.key":
        return manager.setToolKey(text("project"), text("package"), text("key"), args["value"] as string | null);
      case "tools.draft":
        return manager.draftTools(text("project"), text("package"), args["classes"] as Record<string, ToolClass | "off">, text("seen"));
      case "tools.draft_call":
        return manager.draftToolCall(text("session"), args["always"] === true);
      case "grants.held":
        return manager.heldDraft(text("draft"));
      case "parameters.schema":
        return manager.schema();
      case "parameters.effective":
        return manager.effective(args["scope"] as "service" | "project" | "session", (args["target"] as string | undefined) ?? null);
      case "parameters.set":
        return manager.setParameter(text("scope"), text("target"), text("id"), args["value"]);
      case "queue.list":
        return manager.queue();
      case "queue.decide":
        return manager.decide(text("session"), args["decision"] as ParkDecision, grants());
    }
  }
}

/** A connected client of the Service API: its greeting, one request at a time or many, and the watches' entries. */
export type ServiceClient = {
  readonly api: { readonly version: string; readonly operations: readonly string[] };
  /** Sends one request; resolves with the whole answer (`ok`, and `result` or `error`). */
  readonly request: (op: string, args?: Record<string, unknown>, v?: number) => Promise<Record<string, unknown>>;
  /** Called with every streamed entry, and its view (version 1.1). */
  readonly onStream: (listener: (stream: string, entry: unknown, view: unknown) => void) => void;
  /** Called with the lines so far of an answer that is still being written; none once it stands in the conversation (version 1.22). */
  readonly onPartial: (listener: (stream: string, lines: readonly string[]) => void) => void;
  /** Called once when the connection ends, whoever ended it (D-1003). */
  readonly onClose: (listener: () => void) => void;
  readonly close: () => void;
};

/**
 * The client's side (the TUI, the CLI and the tests): connects, answers the challenge by reading the file the service
 * names, which only the runner's own uid can read, and answers the client once the service greets it.
 */
export function connectService(socketPath: string): Promise<ServiceClient> {
  return new Promise((resolve, reject) => {
    const socket = platform().channels.connect(socketPath);
    let buffered = "";
    let opened = false;
    let next = 0;
    const waiting = new Map<string, (answer: Record<string, unknown>) => void>();
    const listeners: ((stream: string, entry: unknown, view: unknown) => void)[] = [];
    const partials: ((stream: string, lines: readonly string[]) => void)[] = [];
    const ends: (() => void)[] = [];
    let ended = false;
    socket.on("error", (error) => {
      if (!opened) reject(error);
    });
    socket.on("close", () => {
      if (!opened) reject(new Error("the service closed the connection"));
      for (const waiter of waiting.values()) waiter({ ok: false, error: { code: "closed", message: "the service closed the connection" } });
      waiting.clear();
      ended = true;
      for (const end of ends.splice(0)) end();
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
        if (!opened) {
          if (typeof message["challenge"] === "string") {
            let answer: string;
            try {
              answer = readChallengeFile(socketPath, message["challenge"], CHALLENGE_PREFIX, "Service API client");
            } catch (error: unknown) {
              reject(error instanceof Error ? error : new Error(String(error)));
              socket.destroy();
              return;
            }
            socket.write(`${JSON.stringify({ answer })}\n`);
            continue;
          }
          if (typeof message["refused"] === "string") {
            reject(new Error(message["refused"]));
            socket.destroy();
            return;
          }
          opened = true;
          resolve({
            api: message["api"] as ServiceClient["api"],
            request: (op, args = {}, v = MAJOR) =>
              new Promise((answer) => {
                if (ended) {
                  answer({ ok: false, error: { code: "closed", message: "the service closed the connection" } });
                  return;
                }
                next += 1;
                const id = `r${String(next)}`;
                waiting.set(id, answer);
                socket.write(`${JSON.stringify({ v, id, op, args })}\n`);
              }),
            onStream: (listener) => listeners.push(listener),
            onPartial: (listener) => partials.push(listener),
            onClose: (listener) => {
              if (ended) listener();
              else ends.push(listener);
            },
            close: () => socket.end(),
          });
          continue;
        }
        if (typeof message["stream"] === "string" && Array.isArray(message["partial"])) {
          for (const listener of partials) listener(message["stream"], message["partial"] as readonly string[]);
          continue;
        }
        if (typeof message["stream"] === "string") {
          for (const listener of listeners) listener(message["stream"], message["entry"], message["view"] ?? null);
          continue;
        }
        const id = String(message["id"]);
        const waiter = waiting.get(id);
        waiting.delete(id);
        waiter?.(message);
      }
    });
  });
}
