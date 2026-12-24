import type { Browser, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Stage } from "../test/stage.js";
import { type Running, runApp } from "./app.js";
import { startBrowser } from "./shell.js";

/** Phase 3B Increment 3B.6: the platform's own approval, in a window the app's page has no way into (R4; D-1018). */
let browser: Browser;
let stage: Stage;
let app: Running;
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

/** The app, and the approval's window, open for a folder he picked. */
async function asked(settings: Readonly<Record<string, unknown>> = {}): Promise<Page> {
  app = await runApp(browser, stage, { settings: { "app.language": "en", "app.approval_pause_seconds": 0, ...settings } });
  app.driver.shows = true;
  app.driver.folder = stage.folder("flower-shop");
  await app.page.getByRole("button", { name: "Choose a folder" }).click();
  await expect.poll(() => app.driver.above).not.toBeNull();
  const above = app.driver.above;
  if (above === null) throw new Error("no window over the app");
  await above.getByRole("heading").waitFor();
  return above;
}
/** The key's own press can close the window before the browser says that the key is up again. */
const press = (above: Page, key: string): Promise<void> => above.keyboard.press(key).catch(() => undefined);
const projects = (): Promise<readonly unknown[]> => stage.as((ask) => ask<readonly unknown[]>("projects.list"));

describe("the approval's window (R4; D-1018)", () => {
  // proves R4: he reads all that he approves, and his yes there, and nothing else, has the platform sign
  it("shows the whole of what he approves, and signs after his yes", async () => {
    let signs = 0;
    const above = await asked();
    app.driver.signs = (draft) => ((signs += 1), stage.sign(draft));
    const [draft] = app.driver.drafts;
    for (const line of draft?.says ?? []) await above.getByText(line, { exact: true }).waitFor();
    expect(draft?.says.length).toBeGreaterThan(0);
    await above.getByText(app.driver.folder ?? "", { exact: true }).waitFor();
    expect(signs).toBe(0);
    await above.getByRole("button", { name: "Approve", exact: true }).click();
    await app.page.getByRole("heading", { name: "What should we do in flower-shop?" }).waitFor();
    expect(signs).toBe(1);
    expect(above.isClosed()).toBe(true);
    expect(app.driver.errors).toEqual([]);
  });

  // proves R4: the safe answer has the keyboard; no, Escape and a closed window are all a no
  it.each([
    ["his no", (above: Page) => above.getByRole("button", { name: "Don't approve" }).click()],
    ["Enter as the window comes", (above: Page) => press(above, "Enter")],
    ["Escape", (above: Page) => press(above, "Escape")],
    ["closing the window", (above: Page) => above.context().close()],
  ])("takes %s for a no", async (_name, answer) => {
    const above = await asked();
    app.driver.signs = () => {
      throw new Error("the platform was asked to sign");
    };
    await answer(above);
    await app.page.getByText("Nothing was added, because it was not approved.").waitFor();
    expect(await projects()).toEqual([]);
  });

  // proves R4: a click that was meant for the page beneath finds no Approve to press
  it("lets nobody approve before he can have read it", async () => {
    const above = await asked({ "app.approval_pause_seconds": 10 });
    await expect.poll(() => above.getByRole("button", { name: "Approve", exact: true }).isDisabled()).toBe(true);
    await above.getByRole("button", { name: "Approve", exact: true }).click({ force: true });
    await press(above, "Escape");
    await app.page.getByText("Nothing was added, because it was not approved.").waitFor();
    expect(await projects()).toEqual([]);
  });

  // proves R4 by attack: a page of the app that is wholly taken over cannot say yes, and cannot find the window that can
  it("is out of the reach of the app's page", async () => {
    let signs = 0;
    const above = await asked();
    app.driver.signs = (draft) => ((signs += 1), stage.sign(draft));
    const [draft] = app.driver.drafts;
    await app.page.evaluate((id) => {
      const { juno } = window as unknown as { juno: { send: (text: string) => void } };
      juno.send(JSON.stringify({ approved: true }));
      juno.send(JSON.stringify({ over: true, approved: true }));
      for (const [index, op] of ["grants.sign", "app.approve", "app.sign"].entries()) juno.send(JSON.stringify({ bridge: 1, id: 9000 + index, op, args: { draft: id, signature: "x", approved: true } }));
    }, draft?.draft ?? "");
    expect(await app.page.evaluate(() => [window.opener, window.parent === window, window.length])).toEqual([null, true, 0]);
    await above.getByRole("button", { name: "Don't approve" }).click();
    await app.page.getByText("Nothing was added, because it was not approved.").waitFor();
    expect([signs, await projects()]).toEqual([0, []]);
  });

  // proves R3: the words of a package or a folder are shown, and never become markup
  it("shows hostile words as words", async () => {
    app = await runApp(browser, stage, { settings: { "app.language": "en", "app.approval_pause_seconds": 0 } });
    app.driver.shows = true;
    const name = "<img src=x onerror=alert(1)>";
    app.driver.approver.ready = (draft) => void Object.assign(draft, { says: [name, `${name}\n<b>Approve</b>`] });
    app.driver.folder = stage.folder("flower-shop");
    await app.page.getByRole("button", { name: "Choose a folder" }).click();
    await expect.poll(() => app.driver.above).not.toBeNull();
    const above = app.driver.above;
    await above?.getByText(name, { exact: true }).waitFor();
    expect(await above?.locator("img, b").count()).toBe(0);
    if (above !== null) await press(above, "Escape");
    expect(app.driver.strays).toEqual([]);
  });
});
