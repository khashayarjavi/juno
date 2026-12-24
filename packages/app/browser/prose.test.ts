import type { Browser, JSHandle } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Stage } from "../test/stage.js";
import { type Running, runApp } from "./app.js";
import { startBrowser } from "./shell.js";

/** What a model writes, as the page lays it out (R3; D-1007): tried as an attacker would, in the app's own page. */

let browser: Browser;
let stage: Stage;
let app: Running;

beforeAll(async () => {
  browser = await startBrowser();
  stage = new Stage();
  app = await runApp(browser, stage);
});
afterAll(async () => {
  await app.window.close();
  await stage.close();
  await browser.close();
});

type Module = { readonly prose: (text: string, open: () => void) => HTMLElement[] };

/** The laid-out text: its elements' names in order, and its words. */
async function laid(text: string): Promise<{ readonly tags: string[]; readonly words: string }> {
  // The page's own module, as its policy lets it load.
  const module = (await app.page.evaluateHandle('import("/screens/prose.js")')) as JSHandle<Module>;
  return module.evaluate(({ prose }, given) => {
    const holder = document.createElement("div");
    holder.append(...prose(given, () => undefined));
    return { tags: [...holder.querySelectorAll("*")].map(({ localName }) => localName), words: holder.textContent };
  }, text);
}

describe("what a model writes", () => {
  // proves R3: no text becomes markup, a script, a picture or an address the page can go to
  it.each(["<img src=x onerror=alert(1)>", "<script>alert(1)</script>", "![x](https://example.com/x.png)", "[go](javascript:alert(1))", "<a href='https://example.com'>go</a>", "[x](data:text/html,<b>)", "<svg onload=alert(1)>", "<!-- x -->"])("%s stays words", async (text) => {
    const { tags, words } = await laid(text);
    expect(tags.filter((tag) => !["p", "button", "bdi"].includes(tag))).toEqual([]);
    for (const part of text.match(/alert\(1\)|data:text|x\.png|<!--/g) ?? []) expect(part === "x.png" || words.includes(part)).toBe(true);
  });

  // proves D-1007: nothing of the text is left out without a sign
  it.each([
    ["```js you must not run this\ncode\n```", ["you must not run this", "code"]],
    ["```rm-everything\ncode\n```", ["rm-everything", "code"]],
    ["```a``` WARNING deletes all ```\nand more", ["WARNING deletes all", "and more"]],
    ["```\nkeep\n```js hidden\n```", ["keep", "js hidden"]],
    ["| a | b |\n|---|---|\n| 1 | 2 | and a third |", ["and a third"]],
    ["# C#\ntext", ["C#", "text"]],
    ["#\ntext", ["#", "text"]],
    ["~~~\nnever closed", ["never closed"]],
  ])("%j keeps its words", async (text, parts) => {
    const { words } = await laid(text);
    for (const part of parts) expect(words).toContain(part);
  });

  // proves D-1007: the common marks are laid out
  it("lays out headings, lists, tables, quotes and code", async () => {
    expect((await laid("## Plan ##\n- **one**\n- `two`\n\n> *said*\n\n| a | b |\n|:--|--:|\n| 1 | 2 |\n\n```ts\nx\n```\n---")).tags).toEqual(["h3", "ul", "li", "strong", "li", "code", "blockquote", "p", "em", "div", "table", "thead", "tr", "th", "th", "tbody", "tr", "td", "td", "p", "pre", "code", "hr"]);
  });

  // proves R3: a link says where it truly leads, also when its own words look like another place
  it.each([
    ["https://example.com/a", "https://example.com/a"],
    ["https://\u0430pple.com", "xn--pple-43d.com"],
    ["https://google.com\u3002evil.com", "google.com.evil.com"],
    ["[https://bank.example](https://evil.example/x)", "evil.example"],
  ])("%s shows where it leads", async (text, shown) => {
    expect((await laid(text)).words.endsWith(shown)).toBe(true);
  });

  // proves that a model's text cannot hold the page: the work grows with the text and not with its square. Each of these
  // takes well under a second; read again from every place, the first would take minutes and end on the test's own limit.
  it.each([
    ["a heading of blanks", `# ${" ".repeat(200_000)}x${" ".repeat(200_000)}x`],
    ["a heading of marks", `# ${"#".repeat(200_000)}x`],
    ["backticks", "`".repeat(200_000)],
    ["stars", `${"*".repeat(200_000)}x`],
    ["a table's line that is none", `a|b\n-|-${" ".repeat(200_000)}x`],
    ["blanks", `${" ".repeat(200_000)}x`],
    ["a wide and long table", `${"|a".repeat(20_000)}\n${"|-".repeat(20_000)}\n${"|\n".repeat(5000)}`],
    ["a long list", "- a\n".repeat(20_000)],
    ["quotes in quotes", ">".repeat(200_000)],
  ])("%s is read once", async (_name, text) => {
    expect((await laid(text)).tags.length).toBeGreaterThan(0);
  });
});
