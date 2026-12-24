import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DraftAnswer } from "../../../service/src/index.js";
import { START_PAGE, Settings, type Shell, WindowShell, approvalIn, loadLanguages, openApp, pageFile, shellConformance } from "../../src/index.js";
import { sourcePages } from "../../browser/shell.js";
import { Stage } from "../../test/stage.js";
import { listeners, pictureOfScreen } from "./system.js";

/** Phase 3B Increment 3B.6, what does not wait for setup: the app's own window, on the web view this system has. */

const program = process.env["JUNO_WINDOW"] ?? "";
const pictures = process.env["JUNO_APP_PICTURES"];
let data: string;
const shell = (more: { readonly program?: string } = {}): WindowShell => new WindowShell({ program, data, title: "JUNO", size: { width: 1000, height: 700 }, ...more });

beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "juno-window-"));
});
afterEach(async () => {
  // On Windows the web view's own programs still write a moment after the window is gone. Each try looks at the folder
  // afresh (Node's own retries do not: what is written after its first look stays), and the hook's limit ends it if
  // those programs never go.
  while (existsSync(data)) await rm(data, { recursive: true, force: true }).catch(() => undefined);
});

const bare = (window: WindowShell): Shell => ({ version: window.version, name: window.name, open: (page) => window.open(page), over: (page) => window.over(page), openLink: (address) => window.openLink(address), pickFolder: () => window.pickFolder(), pickFile: (kind) => window.pickFile(kind) });

/** The window, and what its page asked for: how a test knows how far it is. */
class Heard implements Shell {
  readonly #window = shell();
  readonly version = this.#window.version;
  readonly name = this.#window.name;
  readonly #asked: string[] = [];
  #wake: () => void = () => undefined;
  readonly open: Shell["open"] = (page) =>
    this.#window.open({
      ...page,
      heard: (text) => {
        this.#asked.push((JSON.parse(text) as { op: string }).op);
        this.#wake();
        page.heard(text);
      },
    });
  readonly openLink: Shell["openLink"] = (address) => this.#window.openLink(address);
  readonly pickFolder: Shell["pickFolder"] = () => this.#window.pickFolder();
  readonly pickFile: Shell["pickFile"] = (kind) => this.#window.pickFile(kind);
  readonly over: Shell["over"] = (page) => this.#window.over(page);

  async asked(op: string): Promise<void> {
    while (!this.#asked.includes(op)) await new Promise<void>((resolve) => (this.#wake = resolve));
  }
}

describe("the app's window (D-1015)", () => {
  // proves R1, R3 and D-1004: it keeps every line of the shell's contract, on the web view this system has
  it("keeps the shell's contract", async () => {
    expect(await shellConformance(shell(), sourcePages)).toMatchObject({ passed: true, failures: [] });
  });

  // proves R1 and R3: the whole app runs in it on the real service, and nothing of it listens for a connection
  it.each(["en", "fa"])("shows the app, and opens no port (%s)", async (language) => {
    const known = createServer();
    await new Promise<void>((resolve) => known.listen(0, "127.0.0.1", resolve));
    const stage = new Stage();
    try {
      await stage.up();
      await stage.conversation(await stage.project("flower-shop"), language === "fa" ? "رنگ دکمه در `styles/checkout.css` را سبز کن" : "Make the checkout button easier to find");
      const before = await listeners();
      // A port that is open is seen, so that seeing none says something.
      expect(before.some((line) => line.includes(`:${String((known.address() as AddressInfo).port)}`))).toBe(true);
      const window = new Heard();
      const kept = new Map([["app.jsonc", JSON.stringify({ schema: 1, parameters: { "app.language": language } })]]);
      const opened = await openApp(window, { connect: stage.connect, approver: { ready: () => undefined, sign: () => Promise.resolve(null) }, take: () => Promise.resolve(""), claude: { signedIn: () => Promise.resolve(null), signIn: () => Promise.resolve(1) }, settings: new Settings({ settings: "app.jsonc", place: "place.json" }, { read: (path) => kept.get(path) ?? null, write: (path, text) => void kept.set(path, text) }), read: sourcePages });
      await window.asked("sessions.history");
      const ours = /juno|webkit|edge|webview/i;
      expect((await listeners()).filter((line) => ours.test(line) && !before.includes(line))).toEqual([]);
      if (pictures !== undefined) {
        mkdirSync(pictures, { recursive: true });
        const at = join(pictures, `window-${process.platform}-${language}.png`);
        await pictureOfScreen(at);
        expect(existsSync(at)).toBe(true);
      }
      await opened.close();
    } finally {
      known.close();
      await stage.close();
    }
  });

  // proves D-1015: a window whose starter is gone does not stay behind
  it("closes when its starter is gone", async () => {
    const ended = new Promise<void>((resolve) => {
      const window = execFile(program, [], { shell: false }, () => resolve());
      window.stdout?.once("data", () => window.stdin?.end());
      window.stdin?.write(`${JSON.stringify({ open: { start: "/", title: "JUNO", width: 400, height: 300, data } })}\n`);
    });
    await ended;
  });

  // proves D-1015: a window that cannot open says so, and does not leave its starter waiting
  it("says why when it cannot open", async () => {
    const page = { start: "/", file: () => null, heard: () => undefined };
    await expect(shell({ program: join(data, "none") }).open(page)).rejects.toThrow("the window did not open");
    await expect(shell().pickFolder()).rejects.toThrow("the window is not open");
    await expect(shell().over({ ...page, title: "JUNO", size: { width: 300, height: 200 } })).rejects.toThrow("the window is not open");
  });

  // proves R4 and D-1018: the approval stands in a window of its own over the app's, and closing the app is a no
  it.each(["en", "fa"] as const)("asks in a window of its own (%s)", async (language) => {
    const settings = new Settings({ settings: "app.jsonc", place: "place.json" }, { read: (path) => (path === "app.jsonc" ? JSON.stringify({ schema: 1, parameters: { "app.language": language } }) : null), write: () => undefined });
    const window = shell();
    const opened = await window.open({ start: START_PAGE, file: (address) => pageFile(address, sourcePages), heard: () => undefined });
    let shown: () => void = () => undefined;
    const there = new Promise<void>((resolve) => (shown = resolve));
    const signed: string[] = [];
    const over: Shell["over"] = async (page) => {
      const made = await window.over(page);
      shown();
      return made;
    };
    const approve = approvalIn({ ...bare(window), over }, { approver: { ready: () => undefined, sign: (draft) => Promise.resolve(void signed.push(draft.draft)).then(() => "signature") }, settings, languages: loadLanguages(), read: sourcePages });
    const answer = approve({ draft: "d1", project: { id: "p1", name: "flower-shop", path: join(data, "flower-shop") }, trust: "edit", says: ["Read files in this folder", "Change files in this folder"], expires_at: "2026-12-24T00:00:00Z", approval: "kept", signing_bytes: "" } as unknown as DraftAnswer);
    await there;
    await expect(window.over({ start: "/", file: () => null, heard: () => undefined, title: "JUNO", size: { width: 300, height: 200 } })).rejects.toThrow("open over it already");
    await opened.close();
    expect(await answer).toBeNull();
    expect(signed).toEqual([]);
  });
});
