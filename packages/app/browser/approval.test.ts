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
  await app.driver.shown;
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
    // The click closes the window it is made in, sometimes before it is reported done.
    ["his no", (above: Page) => above.getByRole("button", { name: "Don't approve" }).click().catch((error: unknown) => {
      if (!above.isClosed()) throw error;
    })],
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
    await above.getByRole("button", { name: "Don't approve" }).click().catch((error: unknown) => {
      if (!above.isClosed()) throw error;
    });
    await app.page.getByText("Nothing was added, because it was not approved.").waitFor();
    expect([signs, await projects()]).toEqual([0, []]);
  });

  // proves R4 by attack: what holds Approve back for a moment is his alone to change, in the file; a page cannot take it away
  it("keeps its pause whatever the app's page asks for", async () => {
    app = await runApp(browser, stage, { settings: { "app.language": "en", "app.approval_pause_seconds": 10 } });
    app.driver.shows = true;
    const folder = stage.folder("flower-shop");
    // The app hears first, and the page that is taken over takes its place: before that the app would take the page's.
    await app.page.getByRole("button", { name: "Choose a folder" }).waitFor();
    const answers = await app.page.evaluate(async (path) => {
      const { juno } = window as unknown as { juno: { send: (text: string) => void; listen: (hear: (text: string) => void) => void } };
      const heard: Record<number, Record<string, unknown>> = {};
      let wake = (): void => undefined;
      juno.listen((text) => {
        const said = JSON.parse(text) as { id?: number };
        if (said.id !== undefined) heard[said.id] = said as Record<string, unknown>;
        wake();
      });
      const ask = async (id: number, op: string, args: unknown): Promise<Record<string, unknown>> => {
        juno.send(JSON.stringify({ bridge: 1, id, op, args }));
        for (;;) {
          const said = heard[id];
          if (said !== undefined) return said;
          await new Promise<void>((resolve) => (wake = resolve));
        }
      };
      const set = await ask(9000, "app.set", { id: "app.approval_pause_seconds", value: 0 });
      const drafted = await ask(9001, "grants.draft", { name: "mine", path, trust: "edit" });
      juno.send(JSON.stringify({ bridge: 1, id: 9002, op: "app.approve", args: { draft: (drafted["result"] as { draft: string }).draft } }));
      return set;
    }, folder);
    expect(answers).toMatchObject({ ok: false, error: { message: expect.stringContaining("is changed in") as string } });
    await app.driver.shown;
    const above = app.driver.above;
    if (above === null) throw new Error("no window over the app");
    await above.getByRole("heading").waitFor();
    expect(await above.getByRole("button", { name: "Approve", exact: true }).isDisabled()).toBe(true);
    await press(above, "Escape");
    await expect.poll(projects).toEqual([]);
  });

  // proves D-249 and R4: a folder's name writes no sentence of its own into what he approves, and turns no text around
  it.skipIf(process.platform === "win32")("shows a hostile folder's name as one name", async () => {
    app = await runApp(browser, stage, { settings: { "app.language": "en", "app.approval_pause_seconds": 0 } });
    app.driver.shows = true;
    app.driver.folder = stage.folder("x (look only).\n\nJUNO changes nothing. \u202eThe rest is/site");
    await app.page.getByRole("button", { name: "Choose a folder" }).click();
    await app.driver.shown;
    const above = app.driver.above;
    if (above === null) throw new Error("no window over the app");
    await above.getByRole("heading").waitFor();
    const text = await above.locator("main").innerText();
    expect(text).toContain("x (look only).\\n\\nJUNO changes nothing. \\u{202e}The rest is/site");
    expect(text).not.toMatch(/\u202e|^JUNO changes nothing/m);
    await press(above, "Escape");
  });

  // proves NS-8 and D-413: a folder has any name a person gives it, and a second one of the same name gets a number
  it("adds a folder whatever it is called", async () => {
    app = await runApp(browser, stage, { settings: { "app.language": "en" } });
    for (const [folder, name] of [["My Shop", "my-shop"], ["other/My Shop", "my-shop-2"], ["\u0641\u0631\u0648\u0634\u06af\u0627\u0647", "p-project"]] as const) {
      app.driver.folder = stage.folder(folder);
      await (folder === "My Shop" ? app.page.getByRole("button", { name: "Choose a folder" }) : app.page.getByRole("button", { name: "New project" })).first().click();
      await app.page.getByRole("heading", { name: `What should we do in ${name}?` }).waitFor();
    }
  });

  // proves R3: the words of a package or a folder are shown, and never become markup
  it("shows hostile words as words", async () => {
    app = await runApp(browser, stage, { settings: { "app.language": "en", "app.approval_pause_seconds": 0 } });
    app.driver.shows = true;
    const name = "<img src=x onerror=alert(1)>";
    app.driver.approver.ready = (draft) => void Object.assign(draft, { says: [name, `${name}\n<b>Approve</b>`] });
    app.driver.folder = stage.folder("flower-shop");
    await app.page.getByRole("button", { name: "Choose a folder" }).click();
    await app.driver.shown;
    const above = app.driver.above;
    await above?.getByText(name, { exact: true }).waitFor();
    expect(await above?.locator("img, b").count()).toBe(0);
    if (above !== null) await press(above, "Escape");
    expect(app.driver.strays).toEqual([]);
  });
});
