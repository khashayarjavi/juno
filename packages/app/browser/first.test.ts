import type { Browser, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Stage } from "../test/stage.js";
import { type Running, runApp } from "./app.js";
import { startBrowser } from "./shell.js";

/** Phase 3B Increment 3B.6: the first start (D-1020). */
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

const open = async (more: Parameters<typeof runApp>[2] = {}): Promise<void> => {
  app = await runApp(browser, stage, { settings: { "app.language": "en" }, ...more });
  page = app.page;
};
const press = (name: string): Promise<void> => page.getByRole("button", { name, exact: true }).click();

describe("the first start (NS-9; D-1020)", () => {
  // proves NS-9: the window says that JUNO is starting, and goes on by itself once it is there
  it("shows that JUNO starts, and then the first screen", async () => {
    let come: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => (come = resolve));
    await open({ connect: () => slow.then(stage.connect) });
    await page.getByRole("heading", { name: "Starting JUNO" }).waitFor();
    come();
    await page.getByRole("heading", { name: "Let's start with a folder" }).waitFor();
    expect(app.driver.errors).toEqual([]);
  });

  // proves NS-9 and R3: he signs in to Claude without leaving the app, and the page keeps no code
  it("signs him in to Claude", async () => {
    let is = false;
    const codes: string[] = [];
    await open({
      claude: {
        signedIn: () => Promise.resolve(is),
        signIn: (input, output) =>
          new Promise((ended) => {
            output.write("Use https://claude.example/oauth?state=s1 \nPaste code here > ");
            input.once("data", (code: Buffer) => {
              codes.push(code.toString().trim());
              is = codes.length > 1;
              if (!is) output.write("That code is not valid\n");
              setImmediate(() => ended(is ? 0 : 1));
            });
          }),
      },
    });
    await page.getByRole("heading", { name: "First, an AI to work with" }).waitFor();
    await press("Sign in to Claude");
    await press("Open the page");
    await expect.poll(() => app.driver.opened).toEqual(["https://claude.example/oauth?state=s1"]);
    await page.getByLabel("Paste the code the page gives you").fill("wrong");
    await page.getByRole("dialog").getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByText("That code is not valid").waitFor();
    await press("Try again");
    await page.getByLabel("Paste the code the page gives you").fill(" right ");
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Let's start with a folder" }).waitFor();
    expect(codes).toEqual(["wrong", "right"]);
    expect(app.driver.errors).toEqual([]);
  });

  // proves the plan's "honest states": without Claude and without a model he hears what to do; later is his to say
  it("asks for an AI only where he has none", async () => {
    const list = stage.providers.list.bind(stage.providers);
    await open({ claude: { signedIn: () => Promise.resolve(false), signIn: () => Promise.reject(new Error("not asked")) } });
    await page.getByRole("heading", { name: "First, an AI to work with" }).waitFor();
    await press("Use a free model");
    await page.getByRole("dialog").getByText("You are not signed in").waitFor();
    stage.providers.kept.set("groq", ["llama-versatile"]);
    expect(list().some(({ added }) => added)).toBe(true);
    await page.keyboard.press("Escape");
    await page.getByRole("heading", { name: "Let's start with a folder" }).waitFor();
    await app.window.close();
    stage.providers.kept.clear();
    await open({ claude: { signedIn: () => Promise.resolve(false), signIn: () => Promise.reject(new Error("not asked")) } });
    await press("Later");
    await page.getByRole("heading", { name: "Let's start with a folder" }).waitFor();
  });
});
