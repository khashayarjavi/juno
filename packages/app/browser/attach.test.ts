import type { Browser, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Stage, type StageOptions } from "../test/stage.js";
import { type Running, runApp } from "./app.js";
import { startBrowser } from "./shell.js";

/** The director's seven points, item 2 (D-783): attaching files in the app, against the real service with a scripted engine. */

let browser: Browser;
let stage: Stage;
let app: Running;
let page: Page;

beforeAll(async () => {
  browser = await startBrowser();
});
afterAll(() => browser.close());
afterEach(async () => {
  await app.window.close();
  await stage.close();
});

/** A project, and the app at a new conversation in it. */
async function open(options: StageOptions = { sees: { "script-model": true } }): Promise<void> {
  stage = new Stage(options);
  await stage.up();
  await stage.project("shop");
  app = await runApp(browser, stage);
  page = app.page;
  await page.getByRole("heading", { name: "What should we do in shop?" }).waitFor();
}

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const field = () => page.locator(".composer input[type=file]");
const chip = (name: string) => page.locator(".composer .chip", { hasText: name });
const send = () => page.getByRole("button", { name: "Send" });
/** The files are with JUNO. */
const arrived = async (): Promise<void> => expect.poll(() => page.locator(".composer .chip.sending").count()).toBe(0);
/** Drops or pastes a file of these words, as the system's own drag or clipboard would hand it to the page. */
const hand = (by: "drop" | "paste", name: string, words: string): Promise<void> =>
  page.evaluate(
    ({ by, name, words }) => {
      const data = new DataTransfer();
      data.items.add(new File([words], name, { type: "text/plain" }));
      const target = document.querySelector(".composer textarea") as HTMLElement;
      target.dispatchEvent(by === "drop" ? new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }) : new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    },
    { by, name, words },
  );

describe("he attaches files (D-783)", () => {
  // proves item 2: by the button, several at once, in the first message
  it("sends several files with his first message, and shows their names in it", async () => {
    await open();
    await field().setInputFiles([
      { name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("the launch is on Tuesday") },
      { name: "shot.png", mimeType: "image/png", buffer: PNG },
    ]);
    await arrived();
    await expect.poll(() => chip("notes.md").count()).toBe(1);
    await page.locator(".composer textarea").fill("What do these say?");
    await send().click();
    await page.locator(".log .his .chip", { hasText: "shot.png" }).waitFor();
    await expect.poll(() => stage.engine.carried.at(-1)?.length).toBe(2);
    await expect.poll(() => page.locator(".composer .chip").count()).toBe(0);
  });

  // proves item 2: by dropping and by pasting, and a file taken away does not go
  it("takes a file he drops and one he pastes, and drops one he takes away", async () => {
    await open();
    await hand("drop", "dropped.txt", "from the desk");
    await hand("paste", "pasted.txt", "from the clipboard");
    await arrived();
    await expect.poll(() => chip("dropped.txt").count()).toBe(1);
    await page.getByRole("button", { name: "Remove pasted.txt" }).click();
    await expect.poll(() => chip("pasted.txt").count()).toBe(0);
    await send().click();
    await page.locator(".log .his .chip", { hasText: "dropped.txt" }).waitFor();
    await expect.poll(() => stage.engine.carried.at(-1)?.length).toBe(1);
  });

  // proves item 2 takes nothing from pasting words: an office program puts a picture of them beside them
  it("leaves words he pastes as words when a picture of them comes along", async () => {
    await open();
    const taken = await page.evaluate(() => {
      const data = new DataTransfer();
      data.items.add("42\t43", "text/plain");
      data.items.add(new File(["x"], "image.png", { type: "image/png" }));
      return !(document.querySelector(".composer textarea") as HTMLElement).dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    expect(taken).toBe(false);
    await expect.poll(() => page.locator(".composer .chip").count()).toBe(0);
  });

  // proves item 2: before he sends, a model that does not see pictures says so and offers one that does
  it("says before he sends that the model does not see pictures, and offers one that does", async () => {
    await open({ models: ["blind-model"], sees: { "script-model": true, "blind-model": false }, parameters: { "router.default.model": "blind-model" } });
    await field().setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: PNG });
    await page.locator(".warning", { hasText: "does not see pictures" }).waitFor();
    await expect.poll(() => send().isDisabled()).toBe(true);
    await page.locator(".warning button").click();
    await expect.poll(() => page.locator(".warning").count()).toBe(0);
    await send().click();
    await expect.poll(() => stage.engine.carried.at(-1)?.length).toBe(1);
  });

  // proves item 2: a file with a secret is asked about first, and nothing goes where he says no
  it("asks before a file with a secret goes", async () => {
    await open();
    const secret = { name: "config.txt", mimeType: "text/plain", buffer: Buffer.from(`key = "AKIA${"ABCDEFGHIJKLMNOP"}"\n`) };
    await field().setInputFiles(secret);
    await arrived();
    await send().click();
    await page.getByRole("button", { name: "Take it away" }).click();
    await expect.poll(() => chip("config.txt").count()).toBe(0);
    expect(stage.engine.carried).toEqual([]);
    await field().setInputFiles(secret);
    await arrived();
    await send().click();
    await page.getByRole("button", { name: "Send it" }).click();
    await expect.poll(() => stage.engine.carried.at(-1)?.length).toBe(1);
  });

  // proves item 2: a limit is said in words
  it("says a limit in words", async () => {
    await open({ sees: {}, parameters: { "service.attachments.file_bytes": 2048 } });
    await field().setInputFiles({ name: "big.txt", mimeType: "text/plain", buffer: Buffer.alloc(4096, "a") });
    await page.locator(".composer .problem", { hasText: "big.txt is 4 KB" }).waitFor();
    await expect.poll(() => page.locator(".composer .chip").count()).toBe(0);
  });
});
