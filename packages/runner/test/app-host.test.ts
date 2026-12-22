import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type AppHostIo, type AskWindows, runAppHost } from "../src/app-host.js";
import { APP_LINK_SECONDS, type WindowsAnswer, processStarted } from "../src/windows-link.js";

/**
 * Phase 1 Increment 1.12 item 1 (D-576) and the director's ruling of 2026-12-22 item 1 (D-591, D-592): `juno app`, the
 * WSL side of the JUNO shortcut. JUNO's window stays open while Windows does what it asked; whether it is open is said
 * by JUNO's own process, never by a terminal's. Time is the test's: each pause moves the clock and runs the next step.
 */
const TOKEN = "0123456789abcdef0123456789abcdef";
const OTHER = "f".repeat(32);

let dir: string;
let opened: (readonly string[])[];
let out: string;
let clock: number;
let processes: Map<number, string>;
let steps: (() => void | Promise<void>)[];
let app: (windows: AskWindows | null) => Promise<number>;
let input: string;

const io = (): AppHostIo => ({
  link: {
    folder: join(dir, "windows"),
    now: () => clock,
    pause: async (milliseconds) => {
      clock += milliseconds;
      await steps.shift()?.();
    },
    started: (pid) => processes.get(pid) ?? null,
    pid: 41,
  },
  lastFile: join(dir, "last"),
  out: (text) => (out += text),
  err: (text) => (out += text),
  input: () => Promise.resolve(input),
  openApp: (args, windows) => {
    opened.push(args);
    return app(windows);
  },
});
const run = async (...args: string[]): Promise<Record<string, unknown>> => {
  out = "";
  expect(await runAppHost(args, io()), out).toBe(0);
  return JSON.parse(out) as Record<string, unknown>;
};
const never = new AbortController().signal;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "juno-app-host-"));
  opened = [];
  out = "";
  clock = 0;
  processes = new Map([[41, "1000"]]);
  steps = [];
  app = () => Promise.resolve(0);
  input = "";
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("Increment 1.12 item 1: juno app (D-576)", () => {
  // proves item 1: the app opens on the last project (or the one named), and --list forgets the last so the list shows
  it("opens the app on the last project, a named one, or the list", async () => {
    writeFileSync(join(dir, "last"), "myapp\n");
    expect(await runAppHost(["open"], io())).toBe(0);
    expect(await runAppHost(["open", "--project", "other"], io())).toBe(0);
    expect(existsSync(join(dir, "last"))).toBe(true);
    expect(await runAppHost(["open", "--window", TOKEN, "--list"], io())).toBe(0);
    expect(existsSync(join(dir, "last"))).toBe(false);
    const tail = ["--last", join(dir, "last")];
    expect(opened).toEqual([tail, ["--project", "other", ...tail], tail]);
    for (const wrong of [["open", "--project", "Not A Name"], ["open", "--list", "x"], ["open", "--window", "../x"], ["wait"], ["wait", "../x"], ["answer", TOKEN, "../x"], ["request"]]) expect(await runAppHost(wrong, io()), wrong.join(" ")).toBe(2);
  });
});

describe("The ruling of 2026-12-22 item 1: JUNO's window and the Windows app (D-591, D-592)", () => {
  // proves item 1: the window stays open during a Windows action, the Windows app is given the request once, and its
  // result, words and project reach the window; the window left, the Windows app is told it ended
  it("carries a request to Windows and its result back, while the window stays open", async () => {
    const seen: unknown[] = [];
    let answer: WindowsAnswer | null = null;
    app = async (windows) => {
      steps.push(async () => {
        const news = await run("wait", TOKEN);
        seen.push(news);
        input = JSON.stringify({ status: "done", text: "Project پروژه is in JUNO.", project: "myapp", upload: "u1" });
        seen.push(await run("answer", TOKEN, String(news["id"])));
      });
      answer = (await windows?.({ action: "add" }, never)) ?? null;
      return 0;
    };
    expect(await runAppHost(["open", "--window", TOKEN], io())).toBe(0);
    expect(seen).toEqual([{ action: "add", id: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown }, { heard: true }]);
    expect(answer).toEqual({ status: "done", text: "Project پروژه is in JUNO.", project: "myapp", upload: "u1" });
    expect(await run("wait", TOKEN, "--opened")).toEqual({ ended: true });
    expect(readdirSync(join(dir, "windows"))).toEqual([]);
  });

  // proves item 1 ("never infer that the app ended from a terminal process"): while JUNO's own process lives, however
  // long, the window is open; once that process is gone (its window closed), or its id belongs to another, it ended
  it("says the window ended only from JUNO's own process", async () => {
    app = async () => {
      steps = [...Array.from({ length: 5000 }, () => () => undefined), () => void processes.set(41, "2000")];
      expect(await run("wait", TOKEN)).toEqual({ ended: true });
      expect(clock).toBeGreaterThan(APP_LINK_SECONDS.default * 1000);
      return 0;
    };
    expect(await runAppHost(["open", "--window", TOKEN], io())).toBe(0);
    // The real judgement of a process: this one has a start time that stays; an id no process has gives none.
    expect(processStarted(process.pid)).toMatch(/^\d+$/);
    expect(processStarted(process.pid)).toBe(processStarted(process.pid));
    expect(processStarted(2 ** 30)).toBeNull();
  });

  // proves item 1: a window that never opens is said so, after app.windows_link_seconds, never waited for silently
  it("says when the window never opened", async () => {
    expect(await run("wait", TOKEN)).toEqual({ missing: true });
    expect(clock).toBe(APP_LINK_SECONDS.default * 1000);
    expect(await run("wait", TOKEN, "--opened")).toEqual({ ended: true });
  });

  // proves item 1: a request Windows never takes up ends in words that say what to do; one the operator stops waiting
  // for (Ctrl+C) returns at once, and its late result is not taken for the next one's
  it("never waits without an end: a silent Windows side, and Ctrl+C", async () => {
    app = async (windows) => {
      const silent = await windows?.({ action: "renew", project: "myapp" }, never);
      expect(silent?.status).toBe("problem");
      expect(silent?.text).toContain("open it again from the JUNO shortcut");
      // A level he mistyped is refused at once, not waited for.
      expect(await windows?.({ action: "trust", project: "myapp", level: "Edit" }, never)).toMatchObject({ status: "problem", text: expect.stringContaining('"Edit"') as unknown });
      const stop = new AbortController();
      let id = "";
      steps.push(async () => {
        id = String((await run("wait", TOKEN))["id"]);
        stop.abort();
      });
      expect(await windows?.({ action: "add" }, stop.signal)).toEqual({ status: "cancelled", text: "", project: null, upload: null });
      input = JSON.stringify({ status: "done", text: "late", project: null });
      expect(await run("answer", TOKEN, id)).toEqual({ heard: false });
      // Given up on twice: the first one's late result is not taken for heard either.
      const again = new AbortController();
      steps.push(async () => {
        await run("wait", TOKEN);
        again.abort();
      });
      expect((await windows?.({ action: "add" }, again.signal))?.status).toBe("cancelled");
      expect(await run("answer", TOKEN, id)).toEqual({ heard: false });
      return 0;
    };
    expect(await runAppHost(["open", "--window", TOKEN], io())).toBe(0);
  });

  // proves item 1: only a well-formed request reaches Windows, and only a well-formed answer the window; a link left by
  // a window that is gone is cleared away, one still open is kept
  it("takes only well-formed requests and answers, and clears dead links away", async () => {
    processes.set(77, "5");
    app = async () => {
      writeFileSync(join(dir, "windows", TOKEN, "request.json"), '{"action":"trust","project":"../x","id":"0123456789abcdef"}');
      steps.push(() => writeFileSync(join(dir, "windows", TOKEN, "request.json"), '{"action":"trust","project":"myapp","level":"build","id":"0123456789abcdef"}'));
      expect(await run("wait", TOKEN)).toEqual({ action: "trust", project: "myapp", level: "build", id: "0123456789abcdef" });
      for (const wrong of ["", "[]", '{"status":"won","text":"x"}', '{"status":"done","text":"x","project":"../x"}']) {
        input = wrong;
        expect(await runAppHost(["answer", TOKEN, "0123456789abcdef"], io()), wrong).toBe(1);
      }
      const other = io();
      expect(await runAppHost(["open", "--window", OTHER], { ...other, link: { ...other.link, pid: 77 }, openApp: () => (expect(readdirSync(join(dir, "windows")).sort()).toEqual([TOKEN, OTHER].sort()), Promise.resolve(0)) })).toBe(0);
      return 0;
    };
    expect(await runAppHost(["open", "--window", TOKEN], io())).toBe(0);
    app = () => (expect(readdirSync(join(dir, "windows"))).toEqual([TOKEN]), Promise.resolve(0));
    expect(await runAppHost(["open", "--window", TOKEN], io())).toBe(0);
  });
});
