import type { Browser, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CLAUDE_PICK, type ScriptedProviders, Stage } from "../test/stage.js";
import { type Running, runApp } from "./app.js";
import { startBrowser } from "./shell.js";

/** Phase 3B Increment 3B.3: models and keys in the app, in a real browser against the real service with scripted engines. */

/** No real key: what he pastes in these tests. */
const KEY = "not-a-real-key-ZQ7-0123456789";

let browser: Browser;
let stage: Stage;
let providers: ScriptedProviders;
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
  ({ providers } = stage);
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
const write = async (text: string): Promise<void> => {
  await page.locator(".composer textarea").fill(text);
  await page.keyboard.press("Enter");
};
const option = (name: string) => page.locator(".option", { hasText: name });
const spoken = (text: string): Promise<void> => page.locator(".prose", { hasText: text }).waitFor();
type Session = { readonly id: string; readonly engine: string; readonly model: string; readonly effective: Record<string, { value: unknown }>; readonly handoff: { from: string | null; to: string | null } };
const sessions = (): Promise<readonly Session[]> => stage.as((ask) => ask<readonly Session[]>("sessions.list"));

describe("choosing a model (3B.3; B-574)", () => {
  // proves the plan's "a choice of Claude models as the engine truly offers them", and that the first run has the one he chose
  it("begins a conversation on the Claude he picks", async () => {
    await stage.project("shop");
    await open();
    await press("Claude Sonnet");
    await expect.poll(() => page.locator(".option .title").allInnerTexts()).toEqual(["Claude Sonnet", "Claude Opus", "Claude Haiku"]);
    await page.locator('.option[aria-current="true"]', { hasText: "Claude Sonnet" }).waitFor();
    await option("Claude Opus").click();
    await page.locator("#open-models", { hasText: "Claude Opus" }).waitFor();
    await write("hello");
    await spoken("Done.");
    const [made] = await sessions();
    expect(made).toMatchObject({ engine: "claude-sdk", model: "claude", effective: { [CLAUDE_PICK.id]: { value: "opus" } } });
    await page.locator(".bar #open-models", { hasText: "Claude Opus" }).waitFor();
  });

  // proves 3B.3: another model goes on with the same conversation; that the service made a new one is not his to know
  it("goes on with another model in the same conversation, as he sees it", async () => {
    const project = await stage.project("shop");
    const first = await stage.conversation(project, "the first question");
    await open();
    await page.locator(".composer textarea").fill("half a thought");
    await page.locator(".bar #open-models").click();
    await option("Claude Haiku").click();
    await page.locator(".bar #open-models", { hasText: "Claude Haiku" }).waitFor();
    // All that was said is above, once; what he was writing is still there; the list has one conversation.
    await page.locator(".his", { hasText: "the first question" }).waitFor();
    await expect.poll(() => page.locator(".his").count()).toBe(1);
    await expect.poll(() => page.locator(".composer textarea").inputValue()).toBe("half a thought");
    await expect.poll(() => page.locator(".row").count()).toBe(1);
    // He changed the model and stopped nothing.
    await page.getByText("Now on Claude Haiku").waitFor();
    expect(await page.getByText("You stopped it here.").count()).toBe(0);
    await write("the second question");
    await page.locator(".prose").nth(1).waitFor();
    const all = await sessions();
    expect(all.find(({ id }) => id !== first)).toMatchObject({ handoff: { from: first }, effective: { [CLAUDE_PICK.id]: { value: "haiku" } } });
    expect(app.driver.errors).toEqual([]);
    // The next start opens the same one, whole.
    await app.window.close();
    await open();
    await page.locator(".his").nth(1).waitFor();
    await expect.poll(() => page.locator(".his").allInnerTexts()).toEqual(["the first question", "the second question"]);
  });

  // proves B-574: the one in use is marked, and choosing it is no error and no change
  it("closes when he chooses the one in use", async () => {
    await stage.conversation(await stage.project("shop"));
    await open();
    await page.locator(".bar #open-models").click();
    await option("Claude Sonnet").click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    expect(await sessions()).toHaveLength(1);
  });

  // proves the plan's "which are free": free, or needing payment, as the service says, and nothing where it says nothing
  it("says what is free and what needs payment, and finds a model by its name", async () => {
    providers.kept.set("groq", ["llama-versatile", "llama-instant", "qwen-coder", "big-paid-model", "compound", "gemma-small"]);
    await stage.project("shop");
    await open();
    await press("Claude Sonnet");
    await option("llama-versatile").locator(".tag.free").waitFor();
    await option("big-paid-model").locator(".tag.paid").waitFor();
    expect(await option("Claude").locator(".tag").count()).toBe(0);
    await page.getByRole("searchbox", { name: "Find a model" }).fill("groq LLAMA");
    await expect.poll(() => page.locator(".option:visible .title").allInnerTexts()).toEqual(["llama-versatile", "llama-instant"]);
    await option("llama-instant").click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    // He goes on writing where he was.
    // (The window is shut a moment before the browser says so, which is when the focus goes there.)
    await page.waitForFunction(() => document.activeElement?.matches(".composer textarea") === true);
    await write("hello");
    await spoken("Done.");
    expect((await sessions())[0]).toMatchObject({ engine: "open", model: "groq/llama-instant" });
  });
});

describe("his keys (3B.3)", () => {
  const toKey = async (provider: string): Promise<void> => {
    await page.locator("#open-settings").click();
    await page.locator("#open-keys").click();
    await page.locator(".keys li", { hasText: provider }).getByRole("button").click();
  };

  // proves "a key is never shown again": it goes to the service once, and is in nothing the page holds or is told after
  it("takes a key, lets him choose its models, and never has the key again", async () => {
    await stage.project("shop");
    await open();
    await toKey("Groq");
    await expect.poll(() => page.locator("#key").getAttribute("type")).toBe("password");
    await press("Open the page");
    await expect.poll(() => app.driver.opened).toEqual(["https://groq.example/keys"]);
    await page.locator("#key").fill(KEY);
    await press("Check it");
    await page.getByRole("checkbox", { name: "qwen-coder" }).check();
    await press("Use 1 model");
    await page.getByText("Groq is ready.").waitFor();
    expect(providers.given).toEqual([KEY]);
    expect(providers.kept.get("groq")).toEqual(["qwen-coder"]);
    expect(await page.content()).not.toContain(KEY);
    expect(await page.locator("input").evaluateAll((fields) => fields.map((field) => (field as HTMLInputElement).value))).not.toContain(KEY);
    expect(told.join("\n")).not.toContain(KEY);
    expect([...app.kept.values()].join("\n")).not.toContain(KEY);
  });

  // proves 3B.3: a refused key is said, and he can try again at once; the field is empty
  it("says why a key was refused, and asks again", async () => {
    await open();
    await toKey("Groq");
    await page.locator("#key").fill("wrong");
    await page.keyboard.press("Enter");
    await page.getByRole("alert").getByText("it refused your key").waitFor();
    expect(await page.locator("#key").inputValue()).toBe("");
    expect(providers.kept.size).toBe(0);
  });

  // proves D-777: a provider he describes is added from the key screen: its name, address and key; its models are read and
  // picked; the key is in nothing the page holds after
  it("adds a provider that is not on the list", async () => {
    await stage.project("shop");
    await open();
    await page.locator("#open-settings").click();
    await page.locator("#open-keys").click();
    await press("Another provider");
    await page.locator("#name").fill("My server");
    await page.locator("#address").fill("http://models.example/v1");
    await page.locator("#key").fill(KEY);
    await press("Check it");
    // Plain http elsewhere is refused in words, and what he wrote stands.
    await page.getByRole("alert").getByText("it is not an https address").waitFor();
    expect(await page.locator("#address").inputValue()).toBe("http://models.example/v1");
    await page.locator("#address").fill("https://models.example/v1");
    await page.locator("#key").fill(KEY);
    await press("Check it");
    await page.getByRole("checkbox", { name: "own-small" }).check();
    await press("Use 1 model");
    await page.getByText("My server is ready.").waitFor();
    expect(providers.kept.get("mine")).toEqual(["own-small"]);
    expect(providers.described.get("mine")?.address).toBe("https://models.example/v1");
    expect(await page.content()).not.toContain(KEY);
    expect(told.join("\n")).not.toContain(KEY);
    // Changed and removed like any other.
    await page.locator(".keys li", { hasText: "My server" }).getByRole("button").click();
    await press("Change it");
    expect(await page.locator("#name").inputValue()).toBe("My server");
    await press("Back");
    await page.locator(".keys li", { hasText: "My server" }).getByRole("button").click();
    await press("Remove the key");
    await press("Remove the key");
    await expect.poll(() => providers.kept.has("mine")).toBe(false);
  });

  // proves D-778: where a server lists no models, he types a name and goes on
  it("takes a model's name where there is no list", async () => {
    await open();
    await page.locator("#open-settings").click();
    await page.locator("#open-keys").click();
    await press("Another provider");
    await page.locator("#name").fill("Quiet one");
    await page.locator("#address").fill("https://nolist.example/v1");
    await press("Check it");
    await page.locator("#model").fill("the-only-model");
    await press("Check it");
    await page.getByRole("checkbox", { name: "the-only-model" }).check();
    await press("Use 1 model");
    await page.getByText("Quiet one is ready.").waitFor();
    expect(providers.kept.get("mine")).toEqual(["the-only-model"]);
  });

  // proves 3B.3: a key can be checked, its models changed, and taken away, which is asked once more
  it("checks a key, changes its models, and removes it after asking", async () => {
    providers.kept.set("groq", ["qwen-coder"]);
    await open();
    await toKey("Groq");
    await press("Check the key");
    await page.getByText("Your Groq key works.").waitFor();
    providers.works = false;
    await press("Check the key");
    await page.getByText("It does not work yet").waitFor();
    await press("Choose its models");
    await expect.poll(() => page.getByRole("checkbox", { name: "qwen-coder" }).isChecked()).toBe(true);
    await page.getByRole("checkbox", { name: "llama-instant" }).check();
    providers.works = true;
    await press("Use 2 models");
    await page.getByText("Groq is ready.").waitFor();
    expect(providers.given).toEqual([null]);
    await page.locator(".keys li", { hasText: "Groq" }).getByRole("button").click();
    await press("Remove the key");
    await press("Keep it");
    expect(providers.kept.has("groq")).toBe(true);
    await press("Remove the key");
    await press("Remove the key");
    await page.getByText("Your Groq key is gone from JUNO.").waitFor();
    expect(providers.kept.has("groq")).toBe(false);
  });
});

describe("what a new project allows (R5)", () => {
  // proves R5: the level is a parameter of his, from the service's own levels, and the approval he is asked for has it
  it("is his to choose in the settings", async () => {
    await open();
    app.driver.folder = stage.folder("shop");
    await page.locator("#open-settings").click();
    await page.getByRole("radio", { name: "look at files", exact: true }).check();
    await page.keyboard.press("Escape");
    await press("Choose a folder");
    await page.getByRole("heading", { name: "What should we do in shop?" }).waitFor();
    expect(app.driver.drafts.map(({ trust }) => trust)).toEqual(["read"]);
  });
});
