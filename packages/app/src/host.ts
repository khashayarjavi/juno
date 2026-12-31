import { z } from "zod";
import { type DraftAnswer, type ServiceClient, freeProjectName, projectNameOf } from "../../service/src/index.js";
import { APP_OPERATIONS, type AppOperation, BRIDGE_MAJOR, BRIDGE_VERSION, type BridgeAnswer, type BridgeEvent, type Language, type PackageKind, type Opened, PACKAGE_KINDS, SCREEN_OPERATIONS } from "./bridge.js";
import { shownDraft } from "./approval.js";
import { type ClaudeAccount, ClaudeSignIn } from "./claude.js";
import type { Settings } from "./settings.js";
import type { Shell } from "./shell.js";

/**
 * The bridge's end beside the service (D-1004). It passes a page's requests to the Service API and the service's answers
 * back, and holds the few things only the app does. It decides nothing about JUNO: what an operation means is the
 * service's (R2). It opens no port: it reaches the service as every surface does, over the service's own local channel.
 */
export type HostOptions = {
  readonly connect: () => Promise<ServiceClient>;
  /** Hears the steps of a start as they happen (D-788). */
  readonly mark?: (step: string) => void;
  readonly driver: Pick<Shell, "openLink" | "pickFolder" | "pickFile">;
  /** The platform's own approval (R4): shows him the draft's words and answers his signature, or null when he did not approve. */
  readonly approve: (draft: DraftAnswer) => Promise<string | null>;
  /** Takes a folder or a zip file he picked into JUNO, as a package to be; answers the id it arrived under. */
  readonly take: (kind: PackageKind, place: string) => Promise<string>;
  readonly claude: ClaudeAccount;
  readonly settings: Settings;
  readonly languages: readonly Language[];
  /** To the page. */
  readonly send: (text: string) => void;
  /** Calls back once the seconds have passed, and answers a cancel; the system's clock unless a test gives its own. */
  readonly after?: (seconds: number, call: () => void) => () => void;
};

const realAfter = (seconds: number, call: () => void): (() => void) => {
  const timer = setTimeout(call, seconds * 1000);
  return () => clearTimeout(timer);
};

const Asked = z.strictObject({ bridge: z.number(), id: z.number().int(), op: z.string().max(64), args: z.record(z.string(), z.unknown()).optional() });
const ARGS = {
  "app.open": z.strictObject({}),
  "app.set": z.strictObject({ id: z.string().max(128), value: z.unknown() }),
  "app.remember": z.strictObject({ project: z.string().max(64).nullable(), session: z.string().max(64).nullable() }),
  "app.open_link": z.strictObject({ address: z.string().max(4096) }),
  "app.pick_folder": z.strictObject({}),
  "app.pick_package": z.strictObject({ kind: z.enum(PACKAGE_KINDS) }),
  "app.claude": z.strictObject({}),
  "app.claude_sign_in": z.strictObject({}),
  // One line of what a keyboard writes, and nothing a terminal would act on.
  "app.claude_code": z.strictObject({ code: z.string().trim().min(1).max(4096).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u) }),
  "app.approve": z.strictObject({ draft: z.string().max(64) }),
} as const satisfies Record<AppOperation, z.ZodType>;

/** The operations whose answer is a draft: the page is shown its words, and the bridge keeps the rest. */
const DRAFTS: readonly string[] = ["grants.draft", "tools.draft", "tools.draft_call"];

/** A conversation's past as a page has it: each note's view alone. The note itself is the record's, with its characters as they came. */
type History = { readonly entries: readonly { readonly seq: number; readonly view: unknown }[]; readonly limit: number };
const forPage = ({ entries, limit }: History): History => ({ entries: entries.map(({ seq, view }) => ({ seq, view })), limit });

const no = (code: string, message: string): BridgeAnswer => ({ ok: false, error: { code, message } });
const wordsOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** THE rule of which address a page may open: a web address with no name or password in it (R3). Answers it as the system is given it. */
export function webAddress(text: string): string | null {
  let address: URL;
  try {
    address = new URL(text);
  } catch {
    return null;
  }
  return (address.protocol === "https:" || address.protocol === "http:") && address.username === "" && address.password === "" && address.hostname !== "" ? address.href : null;
}

export class BridgeHost {
  readonly #options: HostOptions;
  readonly #drafts = new Map<string, DraftAnswer>();
  readonly #claude: ClaudeSignIn;
  #client: ServiceClient | null = null;
  #connecting: Promise<void> | null = null;
  #why: string | null = null;
  #cancel: (() => void) | null = null;
  #approving = false;
  #listed = false;
  #closed = false;

  constructor(options: HostOptions) {
    this.#options = options;
    this.#claude = new ClaudeSignIn(options.claude, (address) => this.#tell({ kind: "sign_in", address }));
  }

  /** One text from the page. Whatever it is, it is answered or left; it never ends the bridge. */
  async heard(text: string): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return;
    }
    const asked = Asked.safeParse(raw);
    if (!asked.success) return;
    const { bridge, id, op, args = {} } = asked.data;
    const answer = bridge === BRIDGE_MAJOR ? await this.#answer(op, args).catch((error: unknown) => no("refused", wordsOf(error))) : no("bad_request", `this is bridge ${BRIDGE_VERSION}, not ${String(bridge)}`);
    this.#say({ id, ...answer });
  }

  close(): void {
    this.#closed = true;
    this.#cancel?.();
    this.#claude.end();
    this.#client?.close();
    this.#client = null;
  }

  #say(message: Record<string, unknown>): void {
    if (!this.#closed) this.#options.send(JSON.stringify(message));
  }

  #tell(event: BridgeEvent): void {
    this.#say({ event });
  }

  /** Reaches the service, once for all who ask at the same time; keeps trying after a failure. */
  #reach(): Promise<void> {
    if (this.#client !== null || this.#closed) return Promise.resolve();
    this.#cancel?.();
    this.#cancel = null;
    this.#connecting ??= this.#options
      .connect()
      .then(
        (client) => {
          if (this.#closed) return client.close();
          this.#client = client;
          this.#why = null;
          client.onStream((watch, _entry, view) => this.#tell({ kind: "entry", watch, view }));
          client.onPartial((watch, lines) => this.#tell({ kind: "partial", watch, lines }));
          client.onClose(() => this.#lost("JUNO's service ended the connection"));
          this.#tell({ kind: "service", up: true, why: null });
        },
        (error: unknown) => this.#lost(wordsOf(error)),
      )
      .finally(() => {
        this.#connecting = null;
      });
    return this.#connecting;
  }

  #lost(why: string): void {
    const news = this.#client !== null || this.#why === null;
    this.#client = null;
    this.#drafts.clear();
    if (this.#closed) return;
    this.#why = why;
    if (news) {
      this.#tell({ kind: "service", up: false, why });
      this.#options.mark?.("service not reached");
    }
    this.#cancel = (this.#options.after ?? realAfter)(this.#options.settings.reconnectSeconds, () => {
      this.#cancel = null;
      void this.#reach();
    });
  }

  async #service(op: string, args: Record<string, unknown>): Promise<BridgeAnswer> {
    if (this.#client === null) await this.#reach();
    const client = this.#client;
    if (client === null) return no("no_service", this.#why ?? "JUNO's service does not answer");
    const answer = await client.request(op, args);
    if (op === "sessions.list" && !this.#listed) {
      this.#listed = true;
      this.#options.mark?.("conversations listed");
    }
    return answer["ok"] === true ? { ok: true, result: answer["result"] } : { ok: false, error: answer["error"] as { code: string; message: string } };
  }

  async #answer(op: string, given: Record<string, unknown>): Promise<BridgeAnswer> {
    if ((APP_OPERATIONS as readonly string[]).includes(op)) return this.#own(op as AppOperation, given);
    if (!(SCREEN_OPERATIONS as readonly string[]).includes(op)) return no("bad_request", `a page may not ask for ${op}`);
    // Every text a page is given is written for a page (D-1003).
    const answer = await this.#service(op, op === "sessions.watch" || op === "sessions.history" ? { ...given, screen: "page" } : given);
    if (answer.ok && op === "sessions.history") return { ok: true, result: forPage(answer.result as History) };
    if (!answer.ok || !DRAFTS.includes(op)) return answer;
    const draft = answer.result as DraftAnswer;
    for (const [id, { expires_at }] of this.#drafts) if (Date.parse(expires_at) <= Date.now()) this.#drafts.delete(id);
    this.#drafts.set(draft.draft, draft);
    return { ok: true, result: shownDraft(draft) };
  }

  async #own(op: AppOperation, given: Record<string, unknown>): Promise<BridgeAnswer> {
    const { settings, languages, driver } = this.#options;
    const read = ARGS[op].safeParse(given);
    if (!read.success) return no("bad_request", `the arguments of ${op} are not valid`);
    switch (op) {
      case "app.open": {
        // The window shows itself at once: a service that has to be started first takes its time.
        void this.#reach();
        return { ok: true, result: { bridge: BRIDGE_VERSION, settings: settings.shown, languages, place: settings.place, settings_refused: settings.refused, service: { up: this.#client !== null, why: this.#why } } satisfies Opened };
      }
      case "app.set": {
        const { id, value } = read.data as z.infer<(typeof ARGS)["app.set"]>;
        return { ok: true, result: settings.set(id, value) };
      }
      case "app.remember":
        return { ok: true, result: settings.remember(read.data) };
      case "app.open_link": {
        const address = webAddress((read.data as z.infer<(typeof ARGS)["app.open_link"]>).address);
        if (address === null) return no("refused", "that is not a web address JUNO opens");
        await driver.openLink(address);
        return { ok: true, result: { opened: address } };
      }
      case "app.pick_folder": {
        const folder = await driver.pickFolder();
        if (folder === null) return { ok: true, result: { folder, name: null } };
        const projects = await this.#service("projects.list", {});
        return projects.ok ? { ok: true, result: { folder, name: freeProjectName(projectNameOf(folder), (projects.result as readonly { readonly id: string }[]).map(({ id }) => id)) } } : projects;
      }
      case "app.pick_package": {
        const { kind } = read.data as z.infer<(typeof ARGS)["app.pick_package"]>;
        const place = await (kind === "folder" ? driver.pickFolder() : driver.pickFile({ name: "ZIP", endings: ["zip"] }));
        return { ok: true, result: { upload: place === null ? null : await this.#options.take(kind, place) } };
      }
      case "app.claude":
        return { ok: true, result: { signed_in: await this.#claude.signedIn() } };
      case "app.claude_sign_in":
        await this.#claude.signIn();
        return { ok: true, result: { signed_in: true } };
      case "app.claude_code":
        return this.#claude.give((read.data as z.infer<(typeof ARGS)["app.claude_code"]>).code) ? { ok: true, result: {} } : no("not_found", "no sign-in waits for a code any more; begin it again");
      case "app.approve":
        return this.#approve((read.data as z.infer<(typeof ARGS)["app.approve"]>).draft);
    }
  }

  /** The platform's own approval of a draft the service made in this connection; what he signs goes to the service, never to the page (R4). */
  async #approve(id: string): Promise<BridgeAnswer> {
    const draft = this.#drafts.get(id);
    if (draft === undefined) return no("not_found", "that approval is not waiting any more; ask for it again");
    if (this.#approving) return no("refused", "another approval is open; finish it first");
    this.#approving = true;
    try {
      const signature = await this.#options.approve(draft);
      if (signature === null) return { ok: true, result: { approved: false } };
      const signed = await this.#service("grants.sign", { draft: id, signature });
      if (!signed.ok) return signed;
      this.#drafts.delete(id);
      return { ok: true, result: { approved: true, project: draft.project.id, grant: draft.grant.id } };
    } finally {
      this.#approving = false;
    }
  }
}
