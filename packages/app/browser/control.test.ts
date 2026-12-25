import type { Browser, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Stage } from "../test/stage.js";
import { type Running, runApp } from "./app.js";
import { startBrowser } from "./shell.js";

/** Phase 3B Increment 3B.5: the control room, in a real browser against the real service with a scripted engine. */

let browser: Browser;
let stage: Stage;
let app: Running;
let page: Page;
let shop: string;

beforeAll(async () => {
  browser = await startBrowser();
});
afterAll(() => browser.close());
beforeEach(async () => {
  stage = new Stage();
  await stage.up();
  shop = await stage.project("shop");
  stage.engine.parts.set("ask", (say) => {
    say({ type: "tool_call", call: "b", tool: "Bash", input: { tool: "Bash", fields: { command: "npm test" } } });
    say({ type: "tool_decision", tool: "cc.bash.fixed", decision: "park", reason: "awaiting_grant" });
    say({ type: "parked", reason: "awaiting_grant", target: { field: "command", value: "npm test" } });
    return "parked";
  });
  stage.engine.parts.set("break", () => "failed");
  stage.engine.parts.set("build", async (say, next) => {
    say({ type: "usage", tokens_in: 12_400, tokens_out: 900, tokens_cached: 0 });
    say({ type: "tool_call", call: "e", tool: "Edit", input: { tool: "Edit", fields: { file_path: `${stage.folder("shop")}/page.html`, old_string: "a", new_string: "b" } } });
    await next();
    say({ type: "tool_call", call: "r", tool: "Read", input: { tool: "Read", fields: { file_path: `${stage.folder("shop")}/later.html` } } });
    await next();
    return "ended" as const;
  });
});
afterEach(async () => {
  await app.window.close();
  await stage.close();
});

const open = async (more: Parameters<typeof runApp>[2] = {}): Promise<void> => {
  app = await runApp(browser, stage, more);
  page = app.page;
};
const enter = (): Promise<void> => page.locator("#open-control").click();
const sections = (): Promise<string[]> => page.locator(".control > section > h2").allInnerTexts();
const press = (name: string): Promise<void> => page.getByRole("button", { name, exact: true }).click();

describe("the control room (3B.5)", () => {
  // proves 3B.5: one click away; what needs him first, then what is at work with what it does and uses, then what stopped by itself
  it("puts what needs him first, and says what each one does and uses", async () => {
    await stage.begin(shop, "build");
    await stage.conversation(shop, "break");
    await stage.conversation(shop, "ask");
    await stage.conversation(shop, "hello");
    await open();
    await enter();
    await page.getByRole("heading", { name: "Control room" }).waitFor();
    await page.locator(".at-work").waitFor();
    expect(await sections()).toEqual([expect.stringContaining("Needs you"), expect.stringContaining("At work"), expect.stringContaining("Worth a look")]);
    await expect.poll(() => page.locator(".held").innerText()).toContain("npm test");
    const work = await page.locator(".at-work").innerText();
    expect(work).toMatch(/Change\s+page\.html/);
    expect(work).toContain("Read 12.4K tokens, wrote 900.");
    await expect.poll(() => page.locator(".control > section .package").innerText()).toMatch(/break[\s\S]*Went wrong/);
    await expect.poll(() => page.locator("#open-control").innerText()).toMatch(/Control room\s*1/);
    await page.getByText("1 other conversation").click();
    await page.locator(".rest .package", { hasText: "hello" }).click();
    await page.locator(".his", { hasText: "hello" }).waitFor();
    expect(app.driver.errors).toEqual([]);
  });

  // proves 3B.5 and R4: he answers from the room, by the platform's own approval, and the room moves on by itself
  it("lets him answer there, and follows what happens next", async () => {
    await stage.conversation(shop, "ask");
    stage.engine.parts.set("resumed", async (say, next) => {
      await next();
      say({ type: "text", text: "The tests pass." });
      return "ended" as const;
    });
    await open();
    await enter();
    app.driver.signs = () => null;
    await press("Allow it");
    await page.getByText("It was not approved, so it still waits.").waitFor();
    app.driver.signs = stage.sign;
    await press("Allow it");
    await page.locator(".at-work").waitFor();
    expect(await sections()).toEqual([expect.stringContaining("At work")]);
    await stage.engine.paused();
    stage.engine.go();
    await page.getByRole("heading", { name: "All quiet" }).waitFor();
    expect(app.driver.drafts).toHaveLength(2);
  });

  // proves 3B.5: the room follows each one as it works, and stops the one he says
  it("follows what each does, and stops the one he says", async () => {
    const id = await stage.begin(shop, "build");
    await open();
    await enter();
    await page.locator(".doing", { hasText: "page.html" }).waitFor();
    await stage.engine.paused();
    stage.engine.go();
    await page.locator(".doing", { hasText: "later.html" }).waitFor();
    await press("Stop build");
    await page.getByRole("heading", { name: "All quiet" }).waitFor();
    expect(await stage.as((ask) => ask("sessions.show", { session: id }))).toMatchObject({ at_work: false, wants: null });
  });

  // proves R5: which one he sees first is a setting of his, and the way back is one click
  it("opens there when he set it so", async () => {
    await stage.conversation(shop, "hello");
    await open({ settings: { "app.view": "control" } });
    await page.getByRole("heading", { name: "All quiet" }).waitFor();
    await expect.poll(() => page.locator("#open-control").getAttribute("aria-current")).toBe("page");
    await page.locator(".row", { hasText: "hello" }).click();
    await page.locator(".his", { hasText: "hello" }).waitFor();
    expect(await page.locator("#open-control").getAttribute("aria-current")).toBeNull();
  });

  // proves R3: a title and a command are text here too, with nothing in them that hides or turns
  it("shows what a model or he wrote as text", async () => {
    const hostile = "<img src=x onerror=alert(1)>\u202egnp";
    stage.engine.parts.set(hostile, (say) => {
      say({ type: "tool_call", call: "b", tool: "Bash", input: { tool: "Bash", fields: { command: `rm \u202e${hostile}` } } });
      say({ type: "parked", reason: "awaiting_grant", target: { field: "command", value: `rm \u202e${hostile}` } });
      return "parked";
    });
    await stage.conversation(shop, hostile);
    await open();
    await enter();
    await page.locator(".held pre").waitFor();
    expect(await page.locator("main").innerText()).not.toContain("\u202e");
    await expect.poll(() => page.locator(".held pre").innerText()).toContain("\\u{202e}<img src=x");
    expect(await page.locator("main :is(img, script, a, iframe)").count()).toBe(0);
    expect(app.driver.errors).toEqual([]);
  });

  // proves the keyboard's part of the plan: he stays where he is when the room is drawn anew
  it("keeps his place when something moves", async () => {
    await stage.begin(shop, "build");
    await open();
    await enter();
    const to = page.locator(".at-work .to");
    await to.focus();
    await stage.engine.paused();
    stage.engine.go();
    await page.locator(".doing", { hasText: "later.html" }).waitFor();
    expect(await to.evaluate((element) => element === document.activeElement)).toBe(true);
    await page.keyboard.press("Enter");
    await page.locator(".his", { hasText: "build" }).waitFor();
  });

  // proves the plan's "finished product": what he is about to press, or is reading, is not taken from under him
  it("leaves in place what did not change when another one works on", async () => {
    await stage.conversation(shop, "ask");
    await stage.conversation(shop, "hello");
    const id = await stage.begin(shop, "build");
    await open({ look: { viewport: { width: 900, height: 420 } } });
    await enter();
    await page.locator(".held pre").selectText();
    const chosen = (): Promise<string | undefined> => page.evaluate(() => document.getSelection()?.toString().trim());
    expect(await chosen()).toBe("npm test");
    const stop = page.getByRole("button", { name: "Stop build" });
    // By the keyboard, so that what he marked stays marked.
    await stop.focus();
    await page.keyboard.down("Space");
    const down = await page.locator("main .scroll").evaluate((element) => element.scrollTop);
    expect(down).toBeGreaterThan(0);
    await stage.engine.paused();
    stage.engine.go();
    await page.locator(".doing", { hasText: "later.html" }).waitFor();
    expect(await chosen()).toBe("npm test");
    expect(await page.locator("main .scroll").evaluate((element) => element.scrollTop)).toBe(down);
    expect(await stop.evaluate((element) => element === document.activeElement)).toBe(true);
    await page.keyboard.up("Space");
    await page.locator(".at-work").waitFor({ state: "detached" });
    expect(await stage.as((ask) => ask("sessions.show", { session: id }))).toMatchObject({ at_work: false });
  });

  // proves R4: what comes of an approval is said on the card he pressed, and a declined project is said here too
  it("says here what came of a project he did not approve", async () => {
    await stage.conversation(shop, "hello");
    await open();
    app.driver.folder = stage.folder("recipes");
    let decline = (): void => undefined;
    const asked = new Promise<void>((resolve) => {
      app.driver.signs = () => (resolve(), new Promise<null>((done) => (decline = () => done(null))));
    });
    await press("New project");
    await asked;
    await enter();
    decline();
    await page.getByRole("dialog").getByText("Nothing was added, because it was not approved.").waitFor();
  });

  // proves the plan's "finished product": a long side list stays where he scrolled it, when he picks one and when others work on
  it("leaves the side list where he scrolled it", async () => {
    for (let each = 0; each < 25; each += 1) await stage.conversation(shop, `talk ${String(each)}`);
    await stage.begin(shop, "build");
    await open();
    await enter();
    await page.locator(".at-work").waitFor();
    const list = page.locator(".rail .list");
    const down = (): Promise<number> => list.evaluate((element) => element.scrollTop);
    const row = page.locator(".row", { hasText: /^talk 0/ });
    await row.scrollIntoViewIfNeeded();
    const before = await down();
    expect(before).toBeGreaterThan(0);
    await stage.engine.paused();
    stage.engine.go();
    await page.locator(".doing", { hasText: "later.html" }).waitFor();
    expect(await down()).toBe(before);
    await row.click();
    await page.locator(".his", { hasText: "talk 0" }).waitFor();
    await expect.poll(() => row.getAttribute("aria-current")).toBe("page");
    expect(await down()).toBe(before);
  });

  // proves 3B.5: what each used and does is as it is now when he comes, and not as it was when the list was last read
  it("opens on how things are", async () => {
    await open();
    await stage.begin(shop, "build");
    await page.getByRole("button", { name: "New conversation in shop" }).waitFor();
    await enter();
    await page.locator(".at-work", { hasText: "Read 12.4K tokens" }).waitFor();
  });
});
