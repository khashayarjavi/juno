import type { Browser } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { shellConformance } from "../src/index.js";
import { Stage } from "../test/stage.js";
import { type Running, runApp } from "./app.js";
import { BrowserShell, sourcePages, startBrowser } from "./shell.js";

/** Phase 3B Increment 3B.1: the app's frame in a real browser, against the real service. */

let browser: Browser;
let stage: Stage;
let app: Running | null = null;

beforeAll(async () => {
  browser = await startBrowser();
});
afterAll(() => browser.close());
beforeEach(() => {
  stage = new Stage();
});
afterEach(async () => {
  await app?.window.close();
  app = null;
  await stage.close();
});

describe("the shell's contract (R1; D-1004)", () => {
  // proves D-1004: the test's own shell is held to the suite every shell is held to
  it("is kept by the browser the tests use", async () => {
    expect(await shellConformance(new BrowserShell(browser), sourcePages)).toMatchObject({ passed: true, failures: [] });
  });

  // proves D-1004: the suite finds a driver that lets a page have more than the bridge
  it("refuses a shell that changes text, or serves a page without its policy", async () => {
    const shell = new BrowserShell(browser);
    const open = shell.open.bind(shell);
    shell.open = async (page) => {
      const window = await open({ ...page, file: (address) => { const given = page.file(address); return given === null ? null : { body: given.body, headers: { "content-type": given.headers["content-type"] ?? "" } }; } });
      return { ...window, send: (text) => window.send(text.replace("quoted", "changed")) };
    };
    const { passed, failures } = await shellConformance(shell, sourcePages);
    expect(passed).toBe(false);
    expect(failures).toEqual(expect.arrayContaining(["a script written in the page's own markup ran", "text became markup", "text changed on its way"]));
  });
});

describe("the app's frame", () => {
  // proves NS-8: he sees his projects and conversations, each by its own first words
  it("lists his projects and conversations, the newest first", async () => {
    await stage.up();
    const shop = await stage.project("shop");
    await stage.conversation(shop, "Make the header smaller");
    await stage.conversation(shop, "Why is the build slow?");
    app = await runApp(browser, stage);
    await app.page.getByRole("button", { name: "Why is the build slow?" }).waitFor();
    expect(await app.page.locator(".row .title").allTextContents()).toEqual(["Why is the build slow?", "Make the header smaller"]);
    expect(app.driver.errors).toEqual([]);
  });

  // proves R5: Farsi from the first day, right to left, at once and at the next start
  it("turns to Farsi and back, and keeps it", async () => {
    await stage.up();
    app = await runApp(browser, stage, { look: { locale: "en-GB" } });
    const { page } = app;
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByLabel("Language").selectOption("fa");
    await page.getByRole("heading", { name: "\u062a\u0646\u0638\u06cc\u0645\u0627\u062a" }).waitFor();
    await expect.poll(() => page.locator("html").getAttribute("dir")).toBe("rtl");
    const rail = await page.locator(".rail").boundingBox();
    expect(rail?.x).toBeGreaterThan(400);
    await app.window.close();
    app = await runApp(browser, stage, { kept: app.kept, look: { locale: "en-GB" } });
    await app.page.locator("html[dir=rtl][lang=fa]").waitFor();
    expect(app.driver.errors).toEqual([]);
  });

  // proves R5: with nothing chosen, the app speaks the first language of his system that it has
  it("starts in his system's language", async () => {
    await stage.up();
    app = await runApp(browser, stage, { look: { locale: "fa-IR" } });
    await app.page.locator("html[lang=fa]").waitFor();
  });

  // proves 3B.1: a service that is not there, comes, goes and comes back is said each time, and nothing is lost
  it("says when the service does not answer, and goes on by itself when it does", async () => {
    app = await runApp(browser, stage, { settings: { "app.reconnect_seconds": 0.1 } });
    const away = app.page.getByRole("heading", { name: "JUNO is not answering" });
    await away.waitFor();
    await stage.up();
    await stage.project("shop");
    await app.page.getByRole("heading", { name: "What should we do in shop?" }).waitFor();
    await stage.down();
    await away.waitFor();
    await stage.up();
    await app.page.getByRole("heading", { name: "What should we do in shop?" }).waitFor();
    expect(app.driver.errors).toEqual([]);
  });

  // proves point 3 (D-797): a start that fails at once, before the page listens, is still said, with why, in plain sight
  it("says why the service did not start, in plain sight", async () => {
    app = await runApp(browser, stage, { connect: () => Promise.reject(new Error("JUNO's service did not start. It said:\noperator.jsonc is not valid")) });
    await app.page.getByRole("heading", { name: "JUNO is not answering" }).waitFor();
    await app.page.getByText("operator.jsonc is not valid").waitFor();
    await app.page.getByText("Trying again").waitFor();
    expect(app.driver.errors).toEqual([]);
  });

  // proves 3B.1: full keyboard use
  it("is used from the keyboard alone", async () => {
    await stage.up();
    await stage.conversation(await stage.project("shop"), "Make the header smaller");
    app = await runApp(browser, stage);
    const { page } = app;
    const row = page.getByRole("button", { name: "Make the header smaller" });
    await row.waitFor();
    /** Goes on with Tab alone until this is reached; every stop on the way is seen. */
    const reach = async (selector: string): Promise<void> => {
      for (let press = 0; press < 20; press += 1) {
        if (await page.evaluate((wanted) => document.activeElement?.matches(wanted) === true, selector)) return;
        await page.keyboard.press("Tab");
      }
      throw new Error(`Tab never reaches ${selector}`);
    };
    await reach(".row");
    await page.keyboard.press("Enter");
    await page.locator(".row[aria-current=page]").waitFor();
    // He is where he writes at once.
    await page.waitForFunction(() => document.activeElement?.matches("textarea") === true);
    await reach("#open-settings");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    // The keyboard stays in the window over the page, however often he goes on.
    for (let press = 0; press < 12; press += 1) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement === document.body || document.querySelector("dialog")?.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press("Escape");
    // Back to what opened it: the browser tells the page of the close a moment after the window is gone.
    await page.waitForFunction(() => document.activeElement?.id === "open-settings");
    expect(await dialog.count()).toBe(0);
  });

  // proves R5: light, dark, and his system's choice, followed while the app is open
  it("is light or dark as he or his system says", async () => {
    await stage.up();
    app = await runApp(browser, stage, { look: { colorScheme: "dark" } });
    const { page } = app;
    await page.locator("html[data-theme=dark]").waitFor();
    await page.emulateMedia({ colorScheme: "light" });
    await page.locator("html[data-theme=light]").waitFor();
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("radio", { name: "Dark" }).check();
    await page.locator("html[data-theme=dark]").waitFor();
  });

  // proves 3B.1: a narrow window keeps everything in reach
  it("folds the side away in a narrow window", async () => {
    await stage.up();
    await stage.conversation(await stage.project("shop"), "Make the header smaller");
    app = await runApp(browser, stage, { look: { viewport: { width: 420, height: 720 } } });
    const { page } = app;
    const row = page.getByRole("button", { name: "Make the header smaller" });
    await page.getByRole("button", { name: "Show projects and conversations" }).click();
    await row.click();
    await row.waitFor({ state: "hidden" });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});
