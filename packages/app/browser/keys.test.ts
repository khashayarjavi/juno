import type { Browser, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Stage } from "../test/stage.js";
import { type Running, runApp } from "./app.js";
import { startBrowser } from "./shell.js";

/** The director's point 6 (D-799): several keys for a provider, in a real browser against the real service. */

/** No real key. */
const KEY = "not-a-real-key-second-ZQ7-9876";

let browser: Browser;
let stage: Stage;
let app: Running;
let page: Page;
/** Everything the page was told since it opened. */
let told: string[];

beforeAll(async () => {
  browser = await startBrowser();
});
afterAll(() => browser.close());
beforeEach(async () => {
  stage = new Stage({ claude: true });
  await stage.up();
  told = [];
});
afterEach(async () => {
  await app.window.close();
  await stage.close();
});

const open = async (): Promise<void> => {
  app = await runApp(browser, stage, { heard: (text) => void told.push(text) });
  page = app.page;
};
const press = (name: string): Promise<void> => page.getByRole("button", { name, exact: true }).click();
/** A conversation on a model of Groq, open. */
const onGroq = async (): Promise<void> => {
  const project = await stage.project("shop");
  await stage.conversation(project, "the first question");
  await open();
  await page.locator(".bar #open-models").click();
  await page.locator(".option", { hasText: "llama-versatile" }).click();
  await page.locator(".bar #open-models", { hasText: "llama-versatile" }).waitFor();
};
const using = (): number | undefined => stage.providers.keys.get("groq")?.find((key) => key.using)?.id;

describe("several keys (point 6)", () => {
  // proves: from an open conversation two clicks change the key, the one in use stands there by name, and its limit is said
  it("changes the key in two clicks, and says which is in use and which reached its limit", async () => {
    stage.providers.kept.set("groq", ["llama-versatile"]);
    stage.providers.keys.set("groq", [{ id: 1, name: "Work", end: "0001", using: true, limit: "2026-12-31T10:00:00.000Z" }, { id: 2, name: "Home", end: "0002", using: false, limit: null }]);
    await onGroq();
    const button = page.locator("#switch-key");
    await button.filter({ hasText: "Key: Work" }).filter({ hasText: "Limit reached" }).waitFor();
    await button.click();
    await page.locator('.option[aria-current="true"]', { hasText: "…0001" }).filter({ hasText: "Reached its limit at" }).waitFor();
    await page.locator(".option", { hasText: "Home" }).click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await button.filter({ hasText: "Key: Home" }).waitFor();
    await expect.poll(using).toBe(2);
    await expect.poll(() => button.innerText()).not.toContain("Limit reached");
    expect(app.driver.errors).toEqual([]);
  });

  // proves: with one key there is nothing to change; another is added from the key screen under his name, named again,
  // used and deleted there; the page never holds it
  it("adds, names, uses and deletes keys in the key screen", async () => {
    stage.providers.kept.set("groq", ["llama-versatile"]);
    await onGroq();
    expect(await page.locator("#switch-key").isVisible()).toBe(false);
    await page.locator("#open-settings").click();
    await page.locator("#open-keys").click();
    await page.locator(".keys li", { hasText: "Groq" }).getByRole("button").click();
    await page.locator(".keys li", { hasText: "Key 1" }).getByText("In use").waitFor();
    await press("Add another key");
    await page.locator("#key-name").fill("Home");
    await page.locator("#key").fill(KEY);
    await press("Check it");
    await page.getByText("Home works and is kept.").waitFor();
    expect(stage.providers.given).toContain(KEY);
    expect(await page.content()).not.toContain(KEY.slice(-5));
    expect(told.join("\n")).not.toContain(KEY);
    await press("Rename Key 1");
    await page.locator("#key-name").fill("Work");
    await press("Save");
    await press("Use Home");
    await page.locator(".keys li", { hasText: "Home" }).getByText("In use").waitFor();
    await press("Delete Work");
    await expect.poll(() => stage.providers.keys.get("groq")?.map(({ name }) => name)).toEqual(["Home"]);
  });
});
