import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, watch, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DraftAnswer } from "../../../service/src/index.js";
import { OpenElsewhere, START_PAGE, Settings, type Shell, type WindowOptions, WindowShell, type WindowStood, approvalIn, loadLanguages, openApp, pageFile, runDesktop, shellConformance } from "../../src/index.js";
import { sourcePages } from "../../browser/shell.js";
import { Stage } from "../../test/stage.js";
import { listeners, pictureOfScreen } from "./system.js";

/** Phase 3B Increment 3B.6, what does not wait for setup: the app's own window, on the web view this system has. */

const program = process.env["JUNO_WINDOW"] ?? "";
const pictures = process.env["JUNO_APP_PICTURES"];
let data: string;
const shell = (more: Partial<WindowOptions> = {}): WindowShell => new WindowShell({ program, data, title: "JUNO", size: { width: 1000, height: 700 }, least: { width: 300, height: 200 }, ...more });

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
      const window = execFile(program, ["--page"], { shell: false }, () => resolve());
      window.stdout?.once("data", () => window.stdin?.end());
      window.stdin?.write(`${JSON.stringify({ open: { start: "/", title: "JUNO", width: 400, height: 300, data: join(data, "app"), least: [300, 200], stood: null, alone: join(data, "open"), menu: [] } })}\n`);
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

  // proves D-1021 (B-1033): JUNO is open once. A second start opens no window: it asks for the one that is there, and ends
  it("opens once, and a second start asks for the window that is there", async () => {
    const page = { start: "/", file: () => null, heard: () => undefined };
    const first = shell({ data: join(data, "app-window") });
    const opened = await first.open(page);
    first.front();
    await expect(shell({ data: join(data, "app-window") }).open(page)).rejects.toThrow(OpenElsewhere);
    mkdirSync(join(data, "app-window", "asks"));
    const out: string[] = [];
    const asked = new Promise<void>((resolve) => {
      const watched = watch(join(data, "app-window", "asks"), () => {
        watched.close();
        resolve();
      });
    });
    const never = (): Promise<never> => Promise.reject(new Error("a second JUNO went to work"));
    const said: string[] = [];
    expect(await runDesktop([], { program, folder: data, connect: never, approver: { ready: () => undefined, sign: never }, take: never, claude: { signedIn: never, signIn: never }, err: (text) => void said.push(text) }), said.join("")).toBe(0);
    await asked;
    // D-788: a click's own start says to the window of a start that JUNO is open already, and leaves it its words.
    expect(await runDesktop(["--opened"], { program, folder: data, connect: never, approver: { ready: () => undefined, sign: never }, take: never, claude: { signedIn: never, signIn: never }, err: (text) => void said.push(text), out: (text) => void out.push(text) }), said.join("")).toBe(0);
    expect(out).toEqual(["juno-start: elsewhere\n"]);
    expect(JSON.parse(readFileSync(join(data, "starting.json"), "utf8"))).toMatchObject({ starting: "Starting JUNO…", rtl: false });
    await opened.close();
    // Once it is closed the next one opens.
    await (await shell({ data: join(data, "app-window") }).open(page)).close();
  });

  // proves D-1021 (B-1027): it opens as large as it was and where it was, and never where no screen is
  it("opens where it stood", async () => {
    const page = { start: "/", file: () => null, heard: () => undefined };
    const stands = async (last: WindowStood | null): Promise<WindowStood | undefined> => {
      const kept: WindowStood[] = [];
      await (await shell({ stood: { last, keep: (stood) => void kept.push(stood) } }).open(page)).close();
      expect(kept).toHaveLength(1);
      return kept[0];
    };
    const there = { x: 90, y: 80, width: 640, height: 480, maximized: false };
    expect(await stands(there)).toEqual(there);
    const gone = await stands({ ...there, x: -20_000, y: -20_000 });
    expect(gone).toMatchObject({ width: 640, height: 480 });
    expect(gone?.x).toBeGreaterThan(-20_000);
  });

  // proves D-801 (point 7): a window larger than its screen is made to fit it, so that the foot of the app is in sight
  it("is no larger than its screen", async () => {
    const page = { start: "/", file: () => null, heard: () => undefined };
    const kept: WindowStood[] = [];
    await (await shell({ size: { width: 3900, height: 2900 }, stood: { last: null, keep: (stood) => void kept.push(stood) } }).open(page)).close();
    expect(kept[0]?.width).toBeLessThan(3900);
    expect(kept[0]?.height).toBeLessThan(2900);
  });

  // proves D-1021: the program opened alone, as by a click, opens the JUNO it lies in, or the one a Mac's copy names, and
  // leaves it to itself; it says whether this system can show the window
  it("opens JUNO when it is opened alone", async () => {
    const windows = process.platform === "win32";
    const ran = (file: string, words: readonly string[]): Promise<number> => new Promise((resolve) => execFile(file, words, { shell: false }, (error) => resolve(error === null ? 0 : Number(error.code))));
    const name = windows ? "juno-window.exe" : "juno-window";
    // Each click here has a JUNO of its own: on a Mac the program ends before the window of its start has gone (D-793),
    // and a second start of one JUNO would meet that window.
    const [root, other] = [join(data, "my JUNO"), join(data, "other JUNO")];
    // As the downloads lay it: in a bundle of its own on a Mac (`tools/pack.mjs`), beside the parts elsewhere.
    const lies = join(root, "app", "dist", "app", "window");
    const [inside, copy] = [process.platform === "darwin" ? join(lies, "JUNO.app", "Contents", "MacOS") : lies, join(data, "JUNO.app", "Contents", "MacOS")];
    for (const folder of [inside, copy, join(copy, "..", "Resources")]) mkdirSync(folder, { recursive: true });
    const script = windows ? '@echo off\r\necho %*>"%~dp0said"\r\nmove "%~dp0said" "%~dp0..\\said\\%~1" >nul\r\necho juno-start: shown\r\n' : '#!/bin/sh\ncd "$(dirname "$0")" && echo "$*" > said && mv said "../said/$1" && echo "juno-start: shown"\n';
    const made = (at: string): string => {
      for (const folder of [join(at, "bin"), join(at, "said")]) mkdirSync(folder, { recursive: true });
      const juno = join(at, "bin", windows ? "juno.cmd" : "juno");
      writeFileSync(juno, script, { mode: 0o755 });
      return juno;
    };
    made(root);
    writeFileSync(join(copy, "..", "Resources", "command"), `${made(other)}\n`);
    for (const [folder, at] of [[inside, root], [copy, other]] as const) {
      copyFileSync(program, join(folder, name));
      const said = join(at, "said", "app");
      const told = new Promise<void>((resolve) => {
        const watched = watch(join(at, "said"), () => {
          if (!existsSync(said)) return;
          watched.close();
          resolve();
        });
      });
      expect(await ran(join(folder, name), [])).toBe(0);
      await told;
      expect(readFileSync(said, "utf8").trim()).toBe("app --opened");
      await rm(said);
    }
    expect([await ran(program, ["--check"]), await ran(program, ["--other"])]).toEqual([0, 1]);
  });

  // proves D-1021: from where no screen is, the program opens nothing, says so and ends, so that setup goes on in the terminal
  it.runIf(process.platform === "linux")("ends at once where no screen is", async () => {
    const env = { ...process.env, DISPLAY: "", WAYLAND_DISPLAY: "" };
    for (const words of [[], ["--page"], ["--say", "a"]]) {
      const ran = await new Promise<{ code: number; said: string }>((resolve) => execFile(program, words, { shell: false, env }, (error, _out, said) => resolve({ code: error === null ? 0 : Number(error.code), said })));
      expect(ran, words.join(" ")).toMatchObject({ code: 1, said: "juno-window: there is no screen here\n" });
    }
  });

  // proves NS-9: Windows brings no Visual C++ runtime, so the program must not ask for one
  it.runIf(process.platform === "win32")("asks for nothing Windows does not bring", () => {
    expect(readFileSync(program, "latin1").match(/(?:vcruntime|msvcp)\w*\.dll/gi) ?? []).toEqual([]);
  });
});
