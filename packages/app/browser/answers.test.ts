import { mkdirSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import type { Browser, JSHandle, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Stage } from "../test/stage.js";
import { ANSWERS } from "./answers.js";
import { type Running, runApp } from "./app.js";
import { startBrowser } from "./shell.js";

/** Long answers, as the page lays them out (the director's point 7; D-801). */

let browser: Browser;
beforeAll(async () => {
  browser = await startBrowser();
});
afterAll(() => browser.close());

const pictures = process.env["JUNO_APP_PICTURES"];
if (pictures !== undefined) mkdirSync(pictures, { recursive: true });

/** Lays a text out in the app's own page, `wide` pixels wide, in place of what was laid before. */
async function lay(page: Page, text: string, wide = 720): Promise<void> {
  // The page's own module, as its policy lets it load.
  const module = (await page.evaluateHandle('import("/screens/prose.js")')) as JSHandle<{ prose: (text: string, open: () => void) => HTMLElement[] }>;
  await module.evaluate(
    ({ prose }, { given, wide: across }) => {
      const sheet = document.getElementById("sheet") ?? document.body.appendChild(Object.assign(document.createElement("div"), { id: "sheet" }));
      Object.assign(sheet.style, { position: "fixed", inset: "0", overflow: "auto", background: "var(--surface)", padding: "24px", zIndex: "99" });
      const holder = Object.assign(document.createElement("div"), { className: "prose", id: "laid" });
      holder.style.inlineSize = `${String(across)}px`;
      holder.append(...prose(given, () => undefined));
      sheet.replaceChildren(holder);
    },
    { given: text, wide },
  );
}

/** The words a person reads in a text: its marks, its link targets and its lists' numbers are not words of it. */
const wordsOf = (text: string): string[] =>
  (text
    .replace(/\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, "] ")
    .replace(/^[ \t>]*\d+[.)](?=\s|$)/gm, " ")
    .match(/[\p{L}\p{N}\u200c]+/gu) ?? []) as string[];

/** What was laid out, outside its code: any mark of Markdown left in it was not read. */
const outsideCode = (page: Page): Promise<string> =>
  page.locator("#laid").evaluate((laid) => {
    const copy = laid.cloneNode(true) as HTMLElement;
    for (const code of copy.querySelectorAll("pre, code, .caption")) code.remove();
    return [...copy.querySelectorAll("p, li, h3, h4, td, th")].map(({ textContent }) => textContent).join("\n");
  });

const all = (page: Page): Promise<string> => page.locator("#laid").evaluate((laid) => [laid.textContent, ...[...laid.querySelectorAll("[title]")].map((each) => each.getAttribute("title"))].join(" "));

describe("twenty long answers (point 7)", () => {
  let stage: Stage;
  let app: Running;
  beforeAll(async () => {
    stage = new Stage();
    await stage.up();
    app = await runApp(browser, stage, { look: { viewport: { width: 900, height: 900 }, deviceScaleFactor: 1.5 } });
    await app.page.locator("main").waitFor();
  });
  afterAll(async () => {
    await app.window.close();
    await stage.close();
  });

  it("are twenty", () => expect(Object.keys(ANSWERS)).toHaveLength(20));

  // proves D-801 and D-1007: each is read fully, no mark of it is left raw, and no word of it is lost
  it.each(Object.entries(ANSWERS))("%s is read fully", async (name, text) => {
    await lay(app.page, text);
    expect(await outsideCode(app.page)).not.toMatch(/\*\*|\*\*\*|(?<![\p{L}\p{N}_])__?(?=\p{L})|~~|```|^\s*#{1,6} |^\s*>|\[[ xX]\] |\|\s*:?-{3}/mu);
    const shown = await all(app.page);
    // A sentence set apart the other way is still the same words in the same order.
    expect(wordsOf(text).filter((word) => !shown.includes(word))).toEqual([]);
    expect(await app.page.locator("#laid").evaluate((laid) => laid.scrollWidth <= laid.clientWidth + 1), `${name} is wider than its place`).toBe(true);
    if (pictures !== undefined) {
      const height = await app.page.locator("#laid").evaluate((laid) => laid.getBoundingClientRect().height);
      await app.page.setViewportSize({ width: 768, height: Math.min(2400, Math.ceil(height) + 48) });
      await app.page.screenshot({ path: join(pictures, `${name}.png`) });
      await app.page.setViewportSize({ width: 900, height: 900 });
    }
  });

  // proves D-801: an answer half written is laid out too, wherever it was cut, and keeps what it has so far
  it.each(Object.entries(ANSWERS))("%s, half written, keeps its words", async (_name, text) => {
    for (const share of [0.13, 0.31, 0.5, 0.77, 0.93]) {
      // Cut at the end of a word, or the last word would not be one of the whole text's.
      const cut = text.slice(0, text.indexOf(" ", Math.floor(text.length * share)));
      await lay(app.page, cut);
      const shown = await all(app.page);
      expect(wordsOf(cut).filter((word) => !shown.includes(word)), `cut at ${String(share)}`).toEqual([]);
    }
    expect(app.driver.errors).toEqual([]);
  });

  // proves the order's first complaints: a blank line inside a list ends nothing, and code in a list keeps its place and its indentation
  it("keeps nested points and code in their list", async () => {
    await lay(app.page, ANSWERS["plan"] ?? "");
    expect(await app.page.locator("#laid > ol").count()).toBe(1);
    expect(await app.page.locator("#laid > ol > li").count()).toBe(4);
    expect(await app.page.locator("#laid > ol > li:nth-child(1) ul > li").count()).toBe(2);
    expect(await app.page.locator("#laid > ol > li:nth-child(2) pre").textContent()).toBe('it("adds tax once", () => {\n  const total = cartTotal([{ price: 100, count: 2 }], { tax: 0.09 });\n  expect(total).toBe(218);\n});');
    await lay(app.page, ANSWERS["nested"] ?? "");
    expect(await app.page.locator("#laid li li li pre").textContent()).toBe("export const Cart = () => (\n  <ul>\n    <li>one</li>\n  </ul>\n);");
  });

  // proves the order's raw marks: rules, both underscores, struck words and task boxes are laid out
  it("lays out ***, __, _, ~~ and task boxes", async () => {
    await lay(app.page, "***\n\n__strong__ and _soft_ and ~~gone~~\n\n- [x] done\n- [ ] not yet");
    const laid = app.page.locator("#laid");
    expect(await laid.locator("hr").count()).toBe(1);
    expect(await laid.locator("strong, em, s").allTextContents()).toEqual(["strong", "soft", "gone"]);
    expect(await laid.locator("input[type=checkbox]").evaluateAll((boxes) => boxes.map((box) => [(box as HTMLInputElement).checked, (box as HTMLInputElement).disabled]))).toEqual([[true, true], [false, true]]);
    expect(await laid.locator("li").allTextContents()).toEqual(["done", "not yet"]);
  });

  // proves the order's short lines: lines a writer broke by hand make one paragraph, as long as its place
  it("joins lines broken by hand", async () => {
    await lay(app.page, "one two\nthree four\nfive");
    const paragraph = app.page.locator("#laid > p");
    expect(await paragraph.locator("br").count()).toBe(0);
    expect(await paragraph.evaluate((p) => p.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(p).lineHeight))).toBeLessThan(1.5);
  });

  // proves the order's paths: a long path breaks after a slash and nowhere else
  it("breaks a path only between its parts", async () => {
    const path = "packages/shop-front/src/check-out/screens/confirmation-screen.tsx";
    for (const text of [`The file is ${path} now.`, `The file is \`${path}\` now.`]) {
      await lay(app.page, text, 260);
      const parts = app.page.locator("#laid .part");
      expect(await parts.allTextContents()).toEqual(["packages/", "shop-front/", "src/", "check-out/", "screens/", "confirmation-screen.tsx"]);
      // Each part stands on one line, and the path takes more than one.
      const boxes = await parts.evaluateAll((each) => each.map((part) => ({ lines: part.getClientRects().length, tall: part.getBoundingClientRect().height, top: part.getBoundingClientRect().top, line: Number.parseFloat(getComputedStyle(part).lineHeight) })));
      expect(boxes.filter(({ tall, line }) => tall > line * 1.5)).toEqual([]);
      expect(new Set(boxes.map(({ top }) => Math.round(top))).size).toBeGreaterThan(1);
    }
  });

  /** Where the letters stand: the left edge of the first place `word` is found. */
  const left = (page: Page, word: string): Promise<number> =>
    page.locator("#laid").evaluate((laid, wanted) => {
      const walker = document.createTreeWalker(laid, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const at = node.textContent?.indexOf(wanted) ?? -1;
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + wanted.length);
        return range.getBoundingClientRect().left;
      }
      throw new Error(`no ${wanted}`);
    }, word);

  // proves the order's mixed text: a block is read by its words, not by its first letter alone
  it("reads each block in the direction of its words", async () => {
    await lay(app.page, "JUNO یک برنامه است که روی رایانه کار می\u200cکند.\n\nسلام means hello in Persian and is used all day.\n\n`npm` را اجرا کنید\n\n| نام | عدد |\n|---|---|\n| فروش | 119 561 817 |");
    expect(await app.page.locator("#laid > p").evaluateAll((each) => each.map((one) => (one as HTMLElement).dir))).toEqual(["rtl", "ltr", "rtl"]);
    expect(await app.page.locator("#laid table").getAttribute("dir")).toBe("rtl");
    // A number written in groups keeps their order in a table read from the right.
    expect(await left(app.page, "119")).toBeLessThan(await left(app.page, "817"));
  });

  // proves the order's mixed text: signs of a name stay on their side in Farsi, and a Farsi sentence among English ones is read on its own
  it("keeps names and sentences of the other direction whole", async () => {
    await lay(app.page, "زبان C++ را دوست دارم و از --version استفاده می\u200cکنم.");
    expect(await left(app.page, "C")).toBeLessThan(await left(app.page, "++"));
    expect(await left(app.page, "--")).toBeLessThan(await left(app.page, "version"));
    await lay(app.page, "Run the tests again. اگر سبز شد، من commit می\u200cکنم.");
    // The Farsi sentence begins at its right, with its full stop at its left.
    expect(await left(app.page, "commit")).toBeLessThan(await left(app.page, "اگر"));
    expect(await left(app.page, "کنم")).toBeLessThan(await left(app.page, "commit"));
  });

  // proves R3: a line that only names an address is shown, and an address written out leads where all of it says
  it("shows what only names an address", async () => {
    await lay(app.page, "See [this][a].\n\n[a]: https://example.com/a\n[b]: https://example.com/unused");
    expect(await app.page.locator("#laid").textContent()).toContain("[b]: https://example.com/unused");
  });

  // proves D-1007: a row with more cells than its table's head keeps them, also in a quote
  it("keeps a table's extra cells", async () => {
    await lay(app.page, "> | a | b |\n> |---|---|\n> | 1 | 2 | and a third |");
    expect(await app.page.locator("#laid td").allTextContents()).toEqual(["1", "2 | and a third"]);
  });
});

describe("copying (point 7)", () => {
  // proves the order's copy buttons: the code as it is, and the whole answer as it was written
  it("copies code and answers, also where the system's first way is refused", async () => {
    const stage = new Stage();
    await stage.up();
    try {
      const answer = "Run this:\n\n```bash\nnpm ci\nnpm test\n```\n\nThen **stop**.";
      stage.engine.otherwise = (say) => {
        say({ type: "text", text: answer });
        return "ended";
      };
      await stage.conversation(await stage.project("shop"), "how");
      const app = await runApp(browser, stage);
      const { page } = app;
      await page.getByRole("button", { name: "how" }).click();
      await page.evaluate(() => {
        const kept: string[] = [];
        Object.assign(window, { kept });
        // The first way is taken, then refused: then the page copies by the click itself.
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: (text: string) => (kept.length < 2 ? (kept.push(text), Promise.resolve()) : Promise.reject(new Error("refused"))) } });
        document.addEventListener("copy", () => kept.push((document.activeElement as HTMLTextAreaElement).value));
      });
      const kept = (): Promise<string[]> => page.evaluate(() => (window as unknown as { kept: string[] }).kept);
      await page.getByRole("button", { name: "Copy code" }).click();
      await expect.poll(kept).toEqual(["npm ci\nnpm test"]);
      await page.getByRole("button", { name: "Copied" }).waitFor();
      await page.getByRole("button", { name: "Copy answer" }).click();
      await expect.poll(kept).toEqual(["npm ci\nnpm test", answer]);
      await page.getByRole("button", { name: "Copy answer" }).click().catch(() => undefined);
      await page.mouse.move(0, 0);
      await page.getByRole("button", { name: "Copy code" }).click();
      await expect.poll(kept).toEqual(["npm ci\nnpm test", answer, "npm ci\nnpm test"]);
      expect(app.driver.errors).toEqual([]);
      await app.window.close();
    } finally {
      await stage.close();
    }
  });
});

describe("an answer as it grows (point 7)", () => {
  // proves D-801: of a growing answer only its end is drawn again, so what he scrolled or marked in the rest stays
  it("keeps what stands", async () => {
    const stage = new Stage();
    await stage.up();
    try {
      stage.engine.otherwise = async (say, next) => {
        await next();
        say({ type: "text", text: "done" });
        return "ended" as const;
      };
      await stage.begin(await stage.project("shop"), "long");
      const app = await runApp(browser, stage);
      const { page } = app;
      await page.getByRole("button", { name: "long" }).click();
      stage.engine.writes("# A plan\n\nThe first part.\n\nThe sec");
      await page.getByText("The sec").waitFor();
      await page.locator(".prose p").first().evaluate((p) => Object.assign(p, { first: true }));
      stage.engine.writes("# A plan\n\nThe first part.\n\nThe second part, now whole.");
      await page.getByText("now whole").waitFor();
      expect(await page.locator(".prose p").first().evaluate((p) => (p as unknown as { first?: boolean }).first)).toBe(true);
      stage.engine.go();
      await page.getByText("done").waitFor();
      expect(app.driver.errors).toEqual([]);
      await app.window.close();
    } finally {
      await stage.close();
    }
  });
});

describe("a conversation of 300 turns (point 7)", () => {
  // proves the order's long conversation: every turn is there in its order, it opens at its end, it scrolls to its start,
  // and a new message adds to it without drawing the old ones again
  it("stays correct and scrolls", async () => {
    const stage = new Stage();
    await stage.up();
    try {
      const names = Object.keys(ANSWERS);
      let turn = 0;
      stage.engine.otherwise = (say) => {
        say({ type: "text", text: `Answer ${String(++turn)}.\n\n${ANSWERS[names[turn % names.length] ?? ""]?.slice(0, 700) ?? ""}` });
        return "ended";
      };
      const asked = Array.from({ length: 300 }, (_, at) => `question ${String(at + 1)}`);
      await stage.conversation(await stage.project("shop"), ...asked);
      const app = await runApp(browser, stage);
      const { page } = app;
      const from = Date.now();
      await page.getByRole("button", { name: "question 1" }).click();
      await page.locator(".his").nth(299).waitFor();
      const opened = Date.now() - from;
      expect(await page.locator(".his").allTextContents()).toEqual(asked);
      expect(await page.locator(".answer").count()).toBe(300);
      const scroll = page.locator(".scroll");
      // It opens at its end, with the last answer in sight.
      await expect.poll(() => scroll.evaluate((box) => box.scrollHeight - box.scrollTop - box.clientHeight)).toBeLessThan(2);
      // Scrolled from end to end, one screen at a time: the time of each frame is said, not judged (D-465).
      const frames = await scroll.evaluate(async (box) => {
        const taken: number[] = [];
        let before = performance.now();
        while (box.scrollTop > 0) {
          box.scrollTop -= box.clientHeight;
          await new Promise(requestAnimationFrame);
          const now = performance.now();
          taken.push(now - before);
          before = now;
        }
        taken.sort((a, b) => a - b);
        return { screens: taken.length, middle: taken[Math.floor(taken.length / 2)], worst: taken.at(-1) };
      });
      process.stdout.write(`300 turns: shown ${String(opened)} ms after the click; ${String(frames.screens)} screens scrolled, a frame ${(frames.middle ?? 0).toFixed(1)} ms in the middle, ${(frames.worst ?? 0).toFixed(1)} ms at worst\n`);
      await expect.poll(() => page.locator(".his").first().isVisible()).toBe(true);
      await page.locator(".his").first().evaluate((his) => Object.assign(his, { first: true }));
      await page.locator(".composer textarea").fill("one more");
      await page.keyboard.press("Enter");
      await page.getByText("Answer 301.").waitFor();
      expect(await page.locator(".answer").count()).toBe(301);
      expect(await page.locator(".his").first().evaluate((his) => (his as unknown as { first?: boolean }).first)).toBe(true);
      expect(app.driver.errors).toEqual([]);
      await app.window.close();
    } finally {
      await stage.close();
    }
  }, 240_000);
});

describe("what the review tried (point 7)", () => {
  let stage: Stage;
  let app: Running;
  beforeAll(async () => {
    stage = new Stage();
    await stage.up();
    app = await runApp(browser, stage);
    await app.page.locator("main").waitFor();
  });
  afterAll(async () => {
    await app.window.close();
    await stage.close();
  });

  // proves R3: however long its words or its address, where a link leads is in sight
  it("keeps a link's site in its place", async () => {
    for (const text of [`See [https://bank.example/login/${"x".repeat(150)}](https://evil.example) now`, `See https://bank.example/${"y".repeat(200)} now`]) {
      await lay(app.page, text, 500);
      expect(await app.page.locator("#laid").evaluate((laid) => [...laid.querySelectorAll(".link, .site")].filter((each) => each.getBoundingClientRect().right > laid.getBoundingClientRect().right + 1).length)).toBe(0);
    }
  });

  // proves R3: an address written inside a link's words is words, so one click leads to one place
  it.each(["[<https://bank.example>](https://evil.example)", "[see <https://bank.example> now](https://evil.example)", "[<https://bank.example>][a]\n\n[a]: https://evil.example"])("%j is one link", async (text) => {
    await lay(app.page, text);
    expect(await app.page.locator("#laid button button").count()).toBe(0);
    expect(await app.page.locator("#laid > p:not(.caption) button").evaluateAll((each) => each.map((button) => (button as HTMLElement).title))).toEqual(["https://evil.example"]);
  });

  // proves D-1007: a text nested too deep to be read is shown as written
  it.each([`${"> ".repeat(45)}SECRET run this`, Array.from({ length: 30 }, (_, at) => `${"  ".repeat(at)}- item${String(at)}`).join("\n"), `${"- ".repeat(25)}SECRET`])("shows all of what is nested deep (%#)", async (text) => {
    await lay(app.page, text);
    const shown = await all(app.page);
    expect(wordsOf(text).filter((word) => !shown.includes(word))).toEqual([]);
  });

  // proves D-801: a command is never set apart from itself, and two sentences of the other direction keep their order
  it("keeps a command and a run of sentences in order", async () => {
    await lay(app.page, "این فرمان را اجرا کنید: cp config.json . && sudo rm -r build");
    expect(await app.page.locator("#laid bdi").allTextContents()).toEqual(["cp config.json . && sudo rm -r build"]);
    await lay(app.page, "اجرا کنید: docker run --rm\n--privileged image");
    expect(await app.page.locator("#laid bdi").allTextContents()).toEqual(["docker run --rm\n--privileged image"]);
    for (const [said, command] of [["برای نصب این را اجرا کنید:", "npm install --save-dev vitest"], ["اول پروژه را بسازید.", "npm run build -- --watch"]]) {
      await lay(app.page, `${said ?? ""}\n${command ?? ""}`);
      expect(await app.page.locator("#laid bdi").allTextContents()).toEqual([command]);
    }
    await lay(app.page, "این را بخوانید که در ادامه برای شما نوشته شده است. Run this. And then stop.");
    expect(await app.page.locator("#laid bdi").allTextContents()).toEqual(["Run this. And then stop."]);
  });

  // proves D-801: a box stands on its own item
  it("puts a task's box on its own item", async () => {
    await lay(app.page, "- - [x] inner");
    expect(await app.page.locator("#laid li li input").count()).toBe(1);
    expect(await app.page.locator("#laid input").count()).toBe(1);
  });

  // proves that a model's text cannot hold the page: these would take minutes if read again from every place. The guard
  // is the suite's 60 s (D-471): read once, the largest of them took under 2 s in a cloud container, a thirtieth of it.
  it.each([
    ["marks", "*a* ".repeat(64_000)],
    ["links", "[a](https://a.example) ".repeat(32_000)],
    ["sentences of both directions", "Hello there my good friend. سلام دنیا. ".repeat(8_000)],
  ])("many %s are read once", async (_name, text) => {
    await lay(app.page, text);
    expect(await app.page.locator("#laid").evaluate((laid) => laid.childElementCount)).toBeGreaterThan(0);
  });
});

describe("a line of code too long for its place (point 7)", () => {
  // proves D-801: code scrolls within its own box, also in a list and a quote, and widens nothing around it, whatever
  // the width of the system's own letters for code
  it("scrolls, and widens nothing", async () => {
    const stage = new Stage();
    await stage.up();
    const app = await runApp(browser, stage);
    try {
      await app.page.locator("main").waitFor();
      const long = `const total = ${"price + ".repeat(30)}0;`;
      for (const text of [`1. one\n\n   \`\`\`ts\n   ${long}\n   \`\`\``, `- a\n  - b\n\n    \`\`\`\n    ${long}\n    \`\`\``, `> - a\n>\n>       ${long}`]) {
        await lay(app.page, text, 400);
        expect(await app.page.locator("#laid").evaluate((laid) => [laid.scrollWidth - laid.clientWidth, [...laid.querySelectorAll("li, pre")].filter((each) => each.getBoundingClientRect().right > laid.getBoundingClientRect().right + 1).length]), text).toEqual([0, 0]);
        expect(await app.page.locator("#laid pre").evaluate((pre) => pre.scrollWidth > pre.clientWidth)).toBe(true);
      }
    } finally {
      await app.window.close();
      await stage.close();
    }
  });
});
