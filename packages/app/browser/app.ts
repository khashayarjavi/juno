import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { type AppFiles, Settings, type ShellWindow, openApp } from "../src/index.js";
import type { Stage } from "../test/stage.js";
import { BrowserShell, sourcePages } from "./shell.js";

/** The app, open in a test's browser on a stage; `kept` is what stays on disk between two starts of it. */
export type Running = { readonly page: Page; readonly driver: BrowserShell; readonly window: ShellWindow; readonly kept: Map<string, string> };

export async function runApp(browser: Browser, stage: Stage, more: { readonly look?: BrowserContextOptions; readonly settings?: Readonly<Record<string, unknown>>; readonly kept?: Map<string, string>; readonly connect?: Stage["connect"]; readonly claude?: BrowserShell["claude"]; readonly heard?: (text: string) => void } = {}): Promise<Running> {
  const kept = more.kept ?? new Map<string, string>();
  if (more.settings !== undefined) kept.set("app.jsonc", JSON.stringify({ schema: 1, parameters: more.settings }));
  const files: AppFiles = { read: (path) => kept.get(path) ?? null, write: (path, text) => void kept.set(path, text) };
  const shell = new BrowserShell(browser, more.look);
  shell.signs = stage.sign;
  if (more.claude !== undefined) shell.claude = more.claude;
  if (more.heard !== undefined) shell.told = more.heard;
  const window = await openApp(shell, { connect: more.connect ?? stage.connect, approver: shell.approver, claude: { signedIn: () => shell.claude.signedIn(), signIn: (input, output) => shell.claude.signIn(input, output) }, take: (kind, place) => shell.take(kind, place), settings: new Settings({ settings: "app.jsonc", place: "place.json" }, files), read: sourcePages });
  if (shell.page === null) throw new Error("the shell opened no page");
  return { page: shell.page, driver: shell, window, kept };
}
