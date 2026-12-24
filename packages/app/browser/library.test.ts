import type { Browser, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { LoadedServer } from "../../service/src/index.js";
import { type ScriptedExtensions, Stage, packageView } from "../test/stage.js";
import { type Running, runApp } from "./app.js";
import { startBrowser } from "./shell.js";

/** Phase 3B Increment 3B.4: the library, in a real browser against the real service with a scripted packages part. */

let browser: Browser;
let stage: Stage;
let library: ScriptedExtensions;
let app: Running;
let page: Page;
let shop: string;

beforeAll(async () => {
  browser = await startBrowser();
});
afterAll(() => browser.close());
beforeEach(async () => {
  stage = new Stage();
  library = stage.extensions;
  await stage.up();
  shop = await stage.project("shop");
});
afterEach(async () => {
  await app.window.close();
  await stage.close();
});

const open = async (heard?: (text: string) => void): Promise<void> => {
  app = await runApp(browser, stage, heard === undefined ? {} : { heard });
  page = app.page;
  await page.locator("#open-library").click();
  await page.getByRole("heading", { name: "Library" }).waitFor();
};
const press = (name: string): Promise<void> => page.getByRole("button", { name, exact: true }).click();
const said = (text: string): Promise<void> => page.getByRole("status").filter({ hasText: text }).waitFor();
const hash = (digit: string): string => digit.repeat(64);

describe("adding (3B.4)", () => {
  // proves the plan's "one clear thing to do" and P2-R4: an empty library offers one thing, and what he adds stays off until he turns it on
  it("adds from an address, off until he turns it on where he wants it", async () => {
    library.comes.set("https://example.com/tidy", { outcome: "installed", package: packageView({ asks: ["read files"] }), changes: null });
    await open();
    await page.getByRole("heading", { name: "Nothing is added yet" }).waitFor();
    await press("Add something");
    await page.getByLabel("Its address on the web").fill("https://example.com/tidy");
    await page.keyboard.press("Enter");
    await said("Tidy notes is added. It does nothing until you turn it on.");
    expect(library.asked).toEqual([{ address: "https://example.com/tidy" }]);
    expect(await page.getByRole("switch").evaluateAll((all) => all.map((each) => (each as HTMLInputElement).checked))).toEqual([false, false]);
    await page.getByRole("switch", { name: "shop" }).click();
    await said("Tidy notes is on.");
    expect(library.asked.at(-1)).toEqual({ enable: "tidy-notes", hash: hash("a"), project: shop });
    expect(await page.getByRole("switch", { name: "shop" }).isChecked()).toBe(true);
    await page.getByRole("switch", { name: "shop" }).click();
    await said("Tidy notes is off there.");
    expect(library.asked.at(-1)).toEqual({ disable: "tidy-notes", project: shop });
    expect(app.driver.errors).toEqual([]);
  });

  // proves 3B.4: an address with several packages lets him choose, and a refusal keeps what he wrote and says why
  it("lets him choose among several, and says why an address is refused", async () => {
    library.comes.set("https://example.com/many", { outcome: "choose", offer: "o1", packages: [{ path: "a", name: "tidy-notes", kind: "skill", description: "Keeps notes in order." }], refused: [{ path: "b", reason: "it has no name" }] });
    library.comes.set("a", { outcome: "installed", package: packageView(), changes: null });
    await open();
    await press("Add something");
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Its address on the web").fill("https://example.com/nothing");
    await press("Add it");
    await dialog.getByText("there is no package at that address").waitFor();
    expect(await dialog.getByLabel("Its address on the web").inputValue()).toBe("https://example.com/nothing");
    await dialog.getByLabel("Its address on the web").fill("https://example.com/many");
    await press("Add it");
    await dialog.getByText("1 thing JUNO cannot take").waitFor();
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await said("Tidy notes is added.");
    expect(library.asked.at(-1)).toEqual({ offer: "o1", path: "a" });
  });

  // proves D-603 on a page: a skill in a project's folder is only offered, and is taken at exactly the content he was shown
  it("offers what a project's own folder holds, and takes it as it was shown", async () => {
    library.skills.set(shop, { skills: [{ package: "house-style", title: "House style", description: "How this shop writes.", path: ".claude/skills/house-style", hash: hash("b"), changed: false }], refused: [] });
    library.comes.set(".claude/skills/house-style", { outcome: "installed", package: packageView({ name: "house-style", title: "House style" }), changes: null });
    await open();
    await page.getByText("How this shop writes.").waitFor();
    expect(library.asked).toEqual([]);
    await press("Add");
    await said("House style is added.");
    expect(library.asked).toEqual([{ project: shop, path: ".claude/skills/house-style", hash: hash("b") }]);
  });
});

describe("a package's page (B-572)", () => {
  // proves B-572: short at first; its files, its source and the ways out come when he asks for more
  it("is short, with the rest on request", async () => {
    library.put(packageView({ asks: ["one", "two", "three", "four", "five"], files: ["SKILL.md", "notes.md"], before: "0.9.0", before_was_on: false }));
    await open();
    await page.locator(".package").click();
    await page.locator(".big", { hasText: "Tidy notes" }).waitFor();
    expect(await page.locator(".asks li:visible").allInnerTexts()).toEqual(["one", "two", "three", "four"]);
    expect(await page.getByText("notes.md").isVisible()).toBe(false);
    await page.getByText("More about it").click();
    expect(await page.locator(".asks li:visible").allInnerTexts()).toEqual(["one", "two", "three", "four", "five"]);
    await page.getByText("notes.md").waitFor();
    await page.getByText("It was never on, so it stays off").waitFor();
    await press("Go back");
    await said("Tidy notes is back on the version before.");
    expect(library.asked).toEqual([{ back: "tidy-notes" }]);
  });

  // proves 3B.4: removing asks once, and keeps it when he says so
  it("removes only after he says so again", async () => {
    library.put(packageView());
    await open();
    await page.locator(".package").click();
    await page.getByText("More about it").click();
    await press("Remove");
    await press("Keep it");
    expect(library.asked).toEqual([]);
    await press("Remove");
    await press("Remove");
    await said("Tidy notes is removed.");
    expect(library.asked).toEqual([{ remove: "tidy-notes" }]);
    await page.getByRole("heading", { name: "Nothing is added yet" }).waitFor();
  });

  // proves D-601 on a page: a version that asks for more is never taken by itself; what more it asks stands before his choice
  it("shows what a new version asks for, and takes it only when he says so", async () => {
    const changes = { from: "1.0.0", to: "2.0.0", added: [], removed: [], changed: ["SKILL.md"], asks_more: ["use the network"], asks_less: [], parts: [], moved_from: null };
    const view = packageView({ on: { here: null, anywhere: true, everywhere: true, projects: [], except: [] }, waiting: { version: "2.0.0", hash: hash("c"), source: { kind: "git", place: "https://example.com/tidy-notes", commit: null }, changes } });
    library.put(view);
    await open();
    await page.locator(".package", { hasText: "New version" }).click();
    await page.getByText("use the network").waitFor();
    await press("Keep what I have");
    await said("Tidy notes stays as it was.");
    expect(library.asked).toEqual([{ decide: "tidy-notes", hash: hash("c"), accept: false }]);
    library.put(view);
    await press("Back to the library");
    await page.locator(".package", { hasText: "New version" }).click();
    await press("Use the new version");
    await said("Tidy notes is on its new version.");
    expect(library.asked.at(-1)).toEqual({ decide: "tidy-notes", hash: hash("c"), accept: true });
  });

  // proves R3 by attack: a package's own words are text and nothing else, wherever they stand
  it("shows a hostile package's words and never follows them", async () => {
    const attack = '<img src=x onerror="document.title=1"><script>document.title=2</script>';
    library.put(packageView({ title: attack, description: attack, asks: [attack], files: [attack], source: { kind: "git", place: "javascript:document.title=3", commit: attack }, damaged: attack, later: [{ title: attack, description: attack, why: attack }] }));
    await open();
    await page.locator(".package").click();
    await page.getByText("More about it").click();
    await page.locator(".paths code").waitFor();
    expect(await page.title()).toBe("JUNO");
    expect(await page.locator("main :is(img, script, a, iframe, form)").count()).toBe(0);
    expect(app.driver.strays).toEqual([]);
    expect(app.driver.errors).toEqual([]);
  });
});

describe("the tools of a server", () => {
  const server: LoadedServer = { name: "weather", title: "Weather", description: "Says the weather.", kind: "mcp-server", version: "1.0.0", hash: hash("a"), folder: "/x", source: { kind: "git", place: "https://example.com/weather" }, server: { url: "https://weather.example/mcp", keys: [{ name: "WEATHER_KEY", says: "From your account page.", header: "x-key" }] } };
  beforeEach(() => {
    library.put(packageView({ name: "weather", title: "Weather", kind: "mcp-server", on: { here: null, anywhere: true, everywhere: false, projects: [shop], except: [] } }));
    library.programs.set("weather", { server, tools: [{ name: "today", description: "Today's weather.", input_schema: { type: "object" }, proposed: "reads" }, { name: "wipe", description: "Deletes the history.", input_schema: { type: "object" }, proposed: "final" }] });
  });

  // proves R4 and P2 item 3: nothing of it is allowed until he approves the list on the platform, at the classes he chose; the key goes one way
  it("asks for the platform's approval of the tools as he set them, and never shows a key again", async () => {
    const heard: string[] = [];
    await open((text) => heard.push(text));
    await page.locator(".package").click();
    await page.getByText("None allowed yet").waitFor();
    await press("Choose");
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Key: WEATHER_KEY").fill("an-invented-key-5555");
    await press("Save");
    await dialog.getByText("JUNO has it and never shows it again.").waitFor();
    expect(library.given.get("WEATHER_KEY")).toBe("an-invented-key-5555");
    await press("Start it and see its tools");
    expect(await dialog.getByLabel("wipe").inputValue()).toBe("final");
    await dialog.getByLabel("wipe").selectOption("off");
    app.driver.signs = () => null;
    await press("Approve these");
    await dialog.getByText("Nothing changed, because it was not approved.").waitFor();
    app.driver.signs = stage.sign;
    await dialog.getByLabel("wipe").selectOption("off");
    await press("Approve these");
    await said("JUNO may use the tools of Weather as you chose.");
    await page.getByText("1 allowed").waitFor();
    expect(app.driver.drafts.at(-1)?.says.join("\n")).not.toContain("wipe");
    expect(await page.content()).not.toContain("an-invented-key-5555");
    expect(heard.join("\n")).not.toContain("an-invented-key-5555");
  });
});
