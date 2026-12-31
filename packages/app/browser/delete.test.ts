import type { Browser, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Stage } from "../test/stage.js";
import { type Running, runApp } from "./app.js";
import { startBrowser } from "./shell.js";

/** The director's point 4 (D-793 to D-795) as he does it in the app: rename, delete one, delete several and all. */

let browser: Browser;
let stage: Stage;
let app: Running;
let page: Page;

beforeAll(async () => {
  browser = await startBrowser();
});
afterAll(() => browser.close());
beforeEach(async () => {
  stage = new Stage();
  await stage.up();
});
afterEach(async () => {
  await app.window.close();
  await stage.close();
});

const open = async (): Promise<void> => {
  app = await runApp(browser, stage);
  page = app.page;
};
const rows = (): Promise<string[]> => page.locator(".rail .row .title").allInnerTexts();
const listed = async (): Promise<readonly string[]> => (await stage.as((ask) => ask<readonly { readonly title: string }[]>("sessions.list"))).map(({ title }) => title).sort();

describe("deleting and renaming conversations", () => {
  // proves D-793 and D-795: the name he gives is shown; one question, which says that undo ends, stands before deleting
  it("renames a conversation and deletes it after one question", async () => {
    const project = await stage.project("shop");
    await stage.conversation(project, "Keep this one");
    await stage.conversation(project, "Sweep the floor");
    await open();
    await page.locator(".rail .row", { hasText: "Sweep the floor" }).click();
    await page.getByRole("button", { name: "Rename this conversation" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill("Old chores");
    await page.keyboard.press("Enter");
    await page.locator("h1.name", { hasText: "Old chores" }).waitFor();
    await page.getByRole("button", { name: "Delete this conversation" }).click();
    await page.getByText("You can no longer undo changes made there.", { exact: false }).waitFor();
    // Keeping it is what a key pressed at once does.
    await page.keyboard.press("Enter");
    await page.locator("dialog").waitFor({ state: "detached" });
    expect(await listed()).toEqual(["Keep this one", "Old chores"]);
    await page.getByRole("button", { name: "Delete this conversation" }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByRole("heading", { name: "What should we do in shop?" }).waitFor();
    await expect.poll(rows).toEqual(["Keep this one"]);
    expect(await listed()).toEqual(["Keep this one"]);
    expect(app.driver.errors).toEqual([]);
  });

  // proves D-793: several chosen, and every conversation of a project
  it("deletes several chosen conversations, and all of a project", async () => {
    const project = await stage.project("shop");
    for (const name of ["First", "Second", "Third"]) await stage.conversation(project, name);
    await open();
    const choose = async (): Promise<void> => void (await page.getByRole("button", { name: "Delete conversations in shop" }).click());
    await choose();
    await page.getByLabel("First").check();
    await page.getByLabel("Third").check();
    await page.getByRole("button", { name: "Delete chosen" }).click();
    await page.getByRole("heading", { name: "Delete 2 conversations?" }).waitFor();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect.poll(rows).toEqual(["Second"]);
    await choose();
    await page.getByRole("button", { name: "Delete all" }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByText("No conversations yet").waitFor();
    expect(await listed()).toEqual([]);
    expect(app.driver.errors).toEqual([]);
  });
});
