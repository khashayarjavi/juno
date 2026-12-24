import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Settings, type Shell, WindowShell, openApp, shellConformance } from "../../src/index.js";
import { sourcePages } from "../../browser/shell.js";
import { Stage } from "../../test/stage.js";
import { listeners, pictureOfScreen } from "./system.js";

/** Phase 3B Increment 3B.6, what does not wait for setup: the app's own window, on the web view this system has. */

const program = process.env["JUNO_WINDOW"] ?? "";
const pictures = process.env["JUNO_APP_PICTURES"];
let data: string;
const shell = (more: { readonly program?: string } = {}): WindowShell => new WindowShell({ program, data, title: "JUNO", size: { width: 1000, height: 700 }, approve: () => Promise.resolve(null), ...more });

beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), "juno-window-"));
});
afterEach(async () => {
  // On Windows the web view's own programs still write a moment after the window is gone. Each try looks at the folder
  // afresh (Node's own retries do not: what is written after its first look stays), and the hook's limit ends it if
  // those programs never go.
  while (existsSync(data)) await rm(data, { recursive: true, force: true }).catch(() => undefined);
});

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
  readonly approve: Shell["approve"] = (draft) => this.#window.approve(draft);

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
      await stage.up(); process.stderr.write(`STEP 1 ${String(Math.round(performance.now()))} ${new Date().toISOString()}\n`);
      await stage.conversation(await stage.project("flower-shop"), language === "fa" ? "رنگ دکمه در `styles/checkout.css` را سبز کن" : "Make the checkout button easier to find"); process.stderr.write(`STEP 2 ${String(Math.round(performance.now()))} ${new Date().toISOString()}\n`);
      const before = await listeners(); process.stderr.write(`STEP 3 ${String(Math.round(performance.now()))} ${new Date().toISOString()}\n`);
      // A port that is open is seen, so that seeing none says something.
      expect(before.some((line) => line.includes(`:${String((known.address() as AddressInfo).port)}`))).toBe(true);
      const window = new Heard();
      const kept = new Map([["app.jsonc", JSON.stringify({ schema: 1, parameters: { "app.language": language } })]]);
      const opened = await openApp(window, { connect: stage.connect, settings: new Settings({ settings: "app.jsonc", place: "place.json" }, { read: (path) => kept.get(path) ?? null, write: (path, text) => void kept.set(path, text) }), read: sourcePages }); process.stderr.write(`STEP 4 ${String(Math.round(performance.now()))} ${new Date().toISOString()}\n`);
      await window.asked("sessions.history"); process.stderr.write(`STEP 5 ${String(Math.round(performance.now()))} ${new Date().toISOString()}\n`);
      const ours = /juno|webkit|edge|webview/i;
      expect((await listeners()).filter((line) => ours.test(line) && !before.includes(line))).toEqual([]);
      if (pictures !== undefined) {
        mkdirSync(pictures, { recursive: true });
        const at = join(pictures, `window-${process.platform}-${language}.png`);
        await pictureOfScreen(at);
        expect(existsSync(at)).toBe(true);
      }
      await opened.close(); process.stderr.write(`STEP 6 ${String(Math.round(performance.now()))} ${new Date().toISOString()}\n`);
    } finally {
      known.close();
      await stage.close(); process.stderr.write(`STEP 7 ${String(Math.round(performance.now()))} ${new Date().toISOString()}\n`);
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
  });
});
