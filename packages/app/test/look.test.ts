import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONTENT_POLICY, PAGE_FILES, SHELL_CONTRACT_VERSION, START_PAGE, Settings, type Shell, loadLanguages, pageFile, readLanguage, readTokens, shellConformance, tokensCss } from "../src/index.js";

/** Phase 3B Increment 3B.1: the app's look and words are data, and its page can run and load nothing else (D-1004 to D-1007). */

const SCREENS = new URL("../screens/", import.meta.url);
const scripts = readdirSync(SCREENS).filter((file) => file.endsWith(".ts")).map((file) => ({ file, text: readFileSync(new URL(file, SCREENS), "utf8") }));
const own = scripts.filter(({ file }) => file !== "probe.ts");
const css = readFileSync(new URL("app.css", SCREENS), "utf8");

/** WCAG 2.2's contrast of two opaque colours. */
function contrast(one: string, other: string): number {
  const light = (colour: string): number => {
    const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16) / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [low = 0, high = 0] = [light(one), light(other)].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
}

describe("the design (D-1005)", () => {
  // proves D-1005: every pair of text and ground can be read, light and dark
  it("is readable in light and dark", () => {
    const { colours, readable } = readTokens();
    for (const { text, on, least } of readable)
      for (const look of ["light", "dark"] as const) expect(contrast(colours[text]?.[look] ?? "#", colours[on]?.[look] ?? "#"), `${text} on ${on}, ${look}`).toBeGreaterThanOrEqual(least);
  });

  // proves D-1005 (liquidity): no colour is named outside the design's file, and every variable used is there
  it("is the only place that names a colour", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i);
    const given = new Set([...(tokensCss(readTokens()) + css).matchAll(/(--[\w-]+)\s*:/g)].map(([, name]) => name));
    for (const [, name] of css.matchAll(/var\((--[\w-]+)/g)) expect(given, name).toContain(name);
  });

  // proves R5: no side is written as left or right, so the whole app turns with the language
  it("has no left and no right", () => {
    expect(css.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/\b(?:left|right)\b/);
  });
});

describe("the words (D-1005)", () => {
  // proves R5: Farsi has every word English has, with the same values in it
  it("are whole in every language", () => {
    const languages = loadLanguages();
    expect(languages.map(({ code }) => code)).toEqual(["en", "fa"]);
    const values = (text: string): string[] => [...text.matchAll(/\{[a-z_]+\}/g)].map(([value]) => value).sort();
    const english = languages.find(({ code }) => code === "en")?.words ?? {};
    for (const { code, words } of languages) {
      expect(Object.keys(words).sort(), code).toEqual(Object.keys(english).sort());
      for (const [key, text] of Object.entries(words)) expect(values(text), `${code} ${key}`).toEqual(values(english[key] ?? ""));
    }
  });

  // proves D-1005: every key a screen names is a word, and a word nothing uses is not kept
  it("are the ones the screens use", () => {
    const words = Object.keys(loadLanguages()[0]?.words ?? {});
    // A Mac's menu and what a window that did not open says are words too, and no screen shows them.
    const text = [...own.map((script) => script.text), ...["menu.ts", "run.ts"].map((file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8"))].join("\n");
    const named = [...text.matchAll(/words\.(?:say|text|count|has)\(\s*"([a-z][\w.]*)"/g)].map(([, key]) => key ?? "");
    for (const key of named) expect(words.some((word) => word === key || word === `${key}.other`), key).toBe(true);
    const starts = [...text.matchAll(/`([a-z][\w.]*\.)\$\{/g)].map(([, start]) => start ?? "");
    for (const word of words) expect(text.includes(`"${word.replace(/\.(?:one|other)$/, "")}"`) || starts.some((start) => word.startsWith(start)), `nothing uses ${word}`).toBe(true);
  });

  // proves D-1005: a file that is not a language is refused, with its name
  it("refuse a file that does not read", () => {
    expect(() => readLanguage("xx", "{")).toThrow(/xx/);
    expect(() => readLanguage("xx", '{"schema":1,"name":"X","direction":"up","words":{}}')).toThrow();
  });
});

describe("the page (R3; D-1004, D-1007)", () => {
  // proves R3: nothing in a screen can make markup, a script, a style or an address out of text, or reach out
  it("has no way to turn text into anything but text", () => {
    for (const { file, text } of own) {
      expect(text, file).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|setHTML|DOMParser|createContextualFragment|document\.write|\beval\b|new Function|\bfetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|serviceWorker|localStorage|sessionStorage|indexedDB|document\.cookie|\.href\s*=|location\.|window\.open|postMessage|import\(/);
      if (file !== "dom.ts") expect(text, `${file} makes an element past h()`).not.toMatch(/createElement|setAttribute\((?!"aria-label")/);
    }
  });

  // proves R3: the policy allows the app's own scripts and styles and nothing else
  it("is given with a policy that lets nothing in or out", () => {
    const parts = CONTENT_POLICY.split("; ");
    expect(parts).toEqual(expect.arrayContaining(["default-src 'none'", "connect-src 'none'", "script-src 'self'", "require-trusted-types-for 'script'", "trusted-types 'none'"]));
    expect(CONTENT_POLICY).not.toMatch(/unsafe|https?:|\*|data:|blob:/);
    const read = (address: string): string => address;
    for (const address of [...PAGE_FILES, "/design/tokens.css"]) expect(pageFile(address, read)?.headers["content-security-policy"], address).toBe(CONTENT_POLICY);
  });

  // proves D-1004: every file the page names is served, and nothing else is, however it is written
  it("is served its own files and no other", () => {
    const read = (address: string): string => address;
    const names = own.flatMap(({ text }) => [...text.matchAll(/^import (?!type).*from "\.(\.?\/[\w./]+)";$/gm)].map(([, path = ""]) => (path.startsWith("./") ? path.slice(1) : `/screens${path}`)));
    const html = readFileSync(new URL("index.html", SCREENS), "utf8");
    expect(PAGE_FILES).toContain(START_PAGE);
    for (const address of [...names, ...[...html.matchAll(/(?:href|src)="([^"]+)"/g)].map(([, path = ""]) => path)]) expect(pageFile(address, read), address).not.toBeNull();
    for (const address of ["/", "/screens/", "/screens/../src/host.js", "/screens/probe.html", "/src/host.js", "/package.json", "//screens/main.js", "/screens/main.js/", "/screens/main.ts"]) expect(pageFile(address, read), address).toBeNull();
  });
});

describe("the shell's contract (R1; D-1004)", () => {
  const driver = (ends: "closes" | "leaves"): Shell => {
    let close: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => (close = resolve));
    const no = (): Promise<never> => Promise.reject(new Error("not asked here"));
    if (ends === "closes") close();
    return { version: SHELL_CONTRACT_VERSION, name: ends, open: () => Promise.resolve({ send: () => undefined, closed, close: () => Promise.resolve(close()) }), openLink: no, over: no, pickFolder: no, pickFile: no };
  };

  // proves D-1015: a driver whose window closes, or whose page went elsewhere, fails the suite and does not hang it
  it("is not kept by a window that says nothing any more", async () => {
    for (const [shell, giveUp] of [[driver("closes"), undefined], [driver("leaves"), Promise.resolve()]] as const)
      expect(await shellConformance(shell, () => "", giveUp)).toMatchObject({ passed: false, failures: ["the page stopped answering"] });
  });
});

describe("the settings (R5; D-1006)", () => {
  const paths = { settings: "app.jsonc", place: "place.json" };
  const on = (kept: Record<string, string>): Settings => new Settings(paths, { read: (path) => kept[path] ?? null, write: (path, text) => void (kept[path] = text) });

  // proves D-1006: a choice is kept in a file he can read and change, and one that is refused changes nothing
  it("keep each choice, and refuse one that is not allowed", () => {
    const kept: Record<string, string> = {};
    const settings = on(kept);
    expect(settings.shown).toEqual({ language: "system", theme: "system", view: "calm", opens_on: "last_conversation", text_scale: 1, project_trust: "edit" });
    expect(settings.set("app.theme", "dark").theme).toBe("dark");
    expect(() => settings.set("app.theme", "pink")).toThrow();
    expect(() => settings.set("kernel.anything", 1)).toThrow();
    settings.remember({ project: "shop", session: "s1" });
    expect(on(kept)).toMatchObject({ shown: { theme: "dark" }, place: { project: "shop", session: "s1" }, refused: null });
  });

  // proves D-1006: a damaged file is said and left as it is, and the app opens all the same
  it("open on the defaults when their file is damaged", () => {
    const kept = { "app.jsonc": "{ broken", "place.json": "{ broken" };
    const settings = on(kept);
    expect(settings.refused).toMatch(/app\.jsonc/);
    expect(settings.shown.theme).toBe("system");
    expect(settings.place).toEqual({ project: null, session: null });
    expect(kept["app.jsonc"]).toBe("{ broken");
    // His next choice makes a new file, and the damaged one is kept beside it.
    settings.set("app.theme", "dark");
    expect(kept).toMatchObject({ "app.jsonc.before": "{ broken" });
    expect(on(kept)).toMatchObject({ refused: null, shown: { theme: "dark" } });
  });

  // proves D-1006: a file that is there and cannot be read is said, and never replaced; a choice that cannot be kept is not made
  it("say so when their file cannot be read or written", () => {
    const written: string[] = [];
    const deny = (): never => {
      throw new Error("EACCES: permission denied");
    };
    const closed = new Settings(paths, { read: deny, write: (path) => void written.push(path) });
    expect(closed.refused).toMatch(/cannot be read.*EACCES/);
    expect(() => closed.set("app.theme", "dark")).toThrow(/cannot be read/);
    expect(written).toEqual([]);
    const full = new Settings(paths, { read: () => null, write: deny });
    expect(() => full.set("app.theme", "dark")).toThrow(/EACCES/);
    expect(full.shown.theme).toBe("system");
  });
});
