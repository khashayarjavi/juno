/**
 * THE bridge (layer L8; docs/plans/phase-3b-desktop-app.md R1; D-1004): the one contract between JUNO's screens and
 * whatever shows them. The screens are web pages; they know this file and nothing of the shell. It is plain data and
 * types, so it runs in the page and beside the service alike.
 *
 * One line of text each way (JSON). The page asks, the bridge answers by the same `id`, in any order:
 *   page → `{ "bridge": 1, "id": 7, "op": "sessions.list", "args": { ... } }`
 *   page ← `{ "id": 7, "ok": true, "result": ... }` or `{ "id": 7, "ok": false, "error": { "code", "message" } }`
 *   page ← `{ "event": { "kind": "entry" | "service", ... } }` whenever something happens
 *
 * An operation is one of the Service API's (`SCREEN_OPERATIONS`), passed on as it is, or one of the app's own (`app.*`).
 * A version is MAJOR.MINOR.PATCH: the page names the major it speaks, and another major is refused.
 */
export const BRIDGE_VERSION = "1.3.0";
export const BRIDGE_MAJOR = 1;

/**
 * THE operations of the Service API a page may ask for. `grants.sign` and `grants.held` are not here and never may be:
 * a page cannot hand in an approval, it can only ask for the platform's own (`app.approve`, R4).
 */
export const SCREEN_OPERATIONS = Object.freeze([
  "projects.list", "projects.show", "projects.closed", "projects.serve", "projects.served", "projects.unserve", "profiles.list", "grants.levels", "grants.draft",
  "sessions.create", "sessions.next", "sessions.switch", "sessions.list", "sessions.show", "sessions.send", "sessions.watch", "sessions.unwatch", "sessions.stop", "sessions.resume", "sessions.changes", "sessions.undo", "sessions.history", "sessions.delete", "sessions.rename",
  "attachments.start", "attachments.add", "attachments.finish", "attachments.drop",
  "engines.list", "models.list", "providers.list", "providers.offer", "providers.custom", "providers.add", "providers.test", "providers.remove", "providers.key_add", "providers.key_use", "providers.key_rename", "providers.key_remove",
  "extensions.list", "extensions.show", "extensions.install", "extensions.enable", "extensions.disable", "extensions.decide", "extensions.back", "extensions.remove",
  "agents.list", "skills.list", "skills.found", "tools.list", "tools.look", "tools.key", "tools.draft", "tools.draft_call",
  "parameters.schema", "parameters.effective", "parameters.set", "queue.list", "queue.decide",
] as const);
export type ScreenOperation = (typeof SCREEN_OPERATIONS)[number];

/** THE app's own operations: what a page cannot do and the Service API does not hold. */
export const APP_OPERATIONS = Object.freeze([
  /** The page is up: the settings, the words of every language, where he was, and whether the service answers. */
  "app.open",
  /** Changes one of the app's own parameters. */
  "app.set",
  /** Keeps where he is, for the next start. */
  "app.remember",
  /** Opens a web address in the system's browser. */
  "app.open_link",
  /** Shows the system's folder window. */
  "app.pick_folder",
  /** Shows the system's window for a folder or a zip file, and takes what he picks into JUNO; adding it is another step (B-1018). */
  "app.pick_package",
  /** Whether he is signed in to Claude; null where this JUNO has none. */
  "app.claude",
  /** Claude Code's own sign-in: answers once he is signed in. The address he opens comes as an event (D-1020). */
  "app.claude_sign_in",
  /** The code that address gave him. */
  "app.claude_code",
  /** Opens the platform's own approval for a draft the service made (R4). */
  "app.approve",
] as const);
export type AppOperation = (typeof APP_OPERATIONS)[number];
export type BridgeOperation = ScreenOperation | AppOperation;

export type BridgeError = { readonly code: string; readonly message: string };
export type BridgeAnswer = { readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly error: BridgeError };
export type BridgeEvent =
  /** A note of a watched session, as its view; null for one that shows nothing. */
  | { readonly kind: "entry"; readonly watch: string; readonly view: unknown }
  /** The words so far of an answer that is still being written; none once it stands in the conversation. */
  | { readonly kind: "partial"; readonly watch: string; readonly lines: readonly string[] }
  /** The address of Claude's sign-in, for him to open. */
  | { readonly kind: "sign_in"; readonly address: string }
  /** The service answers now, or does not and why. After `up`, every watch is gone: the page asks again. */
  | { readonly kind: "service"; readonly up: boolean; readonly why: string | null };

/** What a shell gives the page, as `window.juno`: text out, text in, and nothing else. */
export type BridgePort = { readonly send: (text: string) => void; readonly listen: (heard: (text: string) => void) => void };

/** The app's own settings, as the page is given them. */
export type AppSettings = {
  readonly language: string;
  readonly theme: "system" | "light" | "dark";
  readonly view: "calm" | "control";
  readonly opens_on: "last_conversation" | "new_conversation";
  readonly text_scale: number;
  /** The trust level a folder he adds starts at. */
  readonly project_trust: string;
};

/** A language file: its name in its own words, its direction, and its words by key. */
export type Language = { readonly code: string; readonly name: string; readonly direction: "ltr" | "rtl"; readonly words: Readonly<Record<string, string>> };

/** Where he was: kept by the app, not by the service, for it is the window's and not a session's. */
export type Place = { readonly project: string | null; readonly session: string | null };

/** The answer to `app.open`. */
export type Opened = {
  readonly bridge: string;
  readonly settings: AppSettings;
  readonly languages: readonly Language[];
  readonly place: Place;
  /** Why the settings file was not used, or null: he sees the defaults, and his file is as it was. */
  readonly settings_refused: string | null;
  /** Whether the service answers, and its own words when it does not; without words it is being started, and an event says what comes of it. */
  readonly service: { readonly up: boolean; readonly why: string | null };
};

/** A folder or a zip file with a package in it. */
export const PACKAGE_KINDS = Object.freeze(["folder", "zip"] as const);
export type PackageKind = (typeof PACKAGE_KINDS)[number];

/** A draft as a page is given it: the words to show, never the bytes that are signed. */
export type ShownDraft = { readonly draft: string; readonly project: { readonly id: string; readonly name: string; readonly path: string }; readonly trust: string; readonly says: readonly string[]; readonly expires_at: string; readonly approval: string | null };

/** What the approval's own window is told, once: what he approves, how the system then asks him, and how it looks (D-1018). */
export type AskedApproval = {
  readonly draft: ShownDraft;
  readonly settings: AppSettings;
  readonly languages: readonly Language[];
  /** The seconds before Approve can be pressed, so that a click meant for something else approves nothing. */
  readonly pause: number;
};
/** What it says, once. A window that is closed says nothing, and that is a no. */
export type ApprovalAnswer = { readonly approved: boolean };

/** THE language the app speaks (D-1005): the one he chose, or the first of his system's it has words for; else English. */
export function spoken(languages: readonly Language[], chosen: string, system: readonly string[]): Language {
  const named = (code: string | undefined): Language | undefined => languages.find((language) => language.code === code);
  const english = named("en");
  if (english === undefined) throw new Error("the app has no English words");
  const wanted = chosen === "system" ? system.map((tag) => tag.toLowerCase().split("-")[0]) : [chosen];
  return wanted.map(named).find((language) => language !== undefined) ?? english;
}
