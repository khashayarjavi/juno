import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type ScriptedChanges, Stage } from "../test/stage.js";
import { type Running, runApp } from "./app.js";
import { startBrowser } from "./shell.js";

/** Phase 3B Increment 3B.2: his work in the app, in a real browser against the real service with a scripted engine. */

let browser: Browser;
let stage: Stage;
let keeper: ScriptedChanges;
let app: Running;
let page: Page;

beforeAll(async () => {
  browser = await startBrowser();
});
afterAll(() => browser.close());
beforeEach(async () => {
  stage = new Stage();
  ({ keeper } = stage);
  await stage.up();
});
afterEach(async () => {
  await app.window.close();
  await stage.close();
});

const open = async (more: Parameters<typeof runApp>[2] = {}): Promise<void> => {
  app = await runApp(browser, stage, more);
  page = app.page;
};
const write = async (text: string): Promise<void> => {
  await page.locator(".composer textarea").fill(text);
  await page.keyboard.press("Enter");
};
const spoken = (text: string): Promise<void> => page.locator(".prose", { hasText: text }).waitFor();

describe("a project (NS-8)", () => {
  // proves NS-8 and R4: from a new project to its first message in three clicks, one of them the platform's own approval
  it("takes three clicks from nothing to the first message", async () => {
    await open();
    let clicks = 0;
    const click = async (name: string): Promise<void> => {
      clicks += 1;
      await page.getByRole("button", { name }).click();
    };
    app.driver.folder = stage.folder("flower-shop");
    // The folder window and the approval are the system's: choosing the folder is one click there, approving another.
    const { pickFolder, over } = app.driver;
    app.driver.pickFolder = () => ((clicks += 1), pickFolder.call(app.driver));
    app.driver.over = (page) => ((clicks += 1), over.call(app.driver, page));
    await click("Choose a folder");
    await page.getByRole("heading", { name: "What should we do in flower-shop?" }).waitFor();
    await write("Make the header smaller");
    await spoken("Done.");
    expect(clicks).toBe(3);
    expect(app.driver.drafts).toMatchObject([{ trust: "edit", project: { name: "flower-shop" } }]);
    expect(app.driver.errors).toEqual([]);
  });

  // proves R4: nothing is added by the app alone; what he did not approve is not there, and he is told
  it("adds nothing he does not approve, and nothing when he closes the folder window", async () => {
    await open();
    await page.getByRole("button", { name: "Choose a folder" }).click();
    app.driver.folder = stage.folder("flower-shop");
    app.driver.signs = () => null;
    await page.getByRole("button", { name: "Choose a folder" }).click();
    await page.getByText("Nothing was added, because it was not approved.").waitFor();
    expect(await stage.as((ask) => ask("projects.list"))).toEqual([]);
  });

  // proves 3B.2: a folder he added before is opened, not added again
  it("opens a folder that is a project already", async () => {
    await stage.project("shop");
    await stage.project("recipes");
    await open();
    app.driver.folder = stage.folder("shop");
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByRole("heading", { name: "What should we do in shop?" }).waitFor();
    expect(app.driver.drafts).toEqual([]);
  });

  // proves R2 and R4: a folder within a project is one of its own when he picks it, and the wider one is not opened in its place
  it("adds a folder that lies within a project", async () => {
    await stage.project("shop");
    app = await runApp(browser, stage);
    page = app.page;
    app.driver.folder = join(stage.folder("shop"), "sub");
    mkdirSync(app.driver.folder);
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByRole("heading", { name: "What should we do in sub?" }).waitFor();
    expect(app.driver.drafts).toHaveLength(1);
  });
});

describe("a conversation", () => {
  // proves 3B.2: what the model says and does comes as it happens, and each call is one line that opens to its change
  it("shows words and calls as they come, and a call's change when he opens it", async () => {
    const project = await stage.project("shop");
    stage.engine.parts.set("go", async (say, next) => {
      say({ type: "text", text: "First I **look**." });
      await next();
      say({ type: "tool_call", call: "e1", tool: "Edit", input: { tool: "Edit", fields: { file_path: `${stage.folder("shop")}/style.css`, old_string: "colour: red", new_string: "colour: blue" } } });
      await next();
      say({ type: "tool_decision", tool: "Edit", decision: "allow", reason: null });
      say({ type: "tool_result", tool: "Edit" });
      say({ type: "text", text: "It is blue now." });
      return "ended" as const;
    });
    await stage.conversation(project);
    await open();
    await write("go");
    await page.locator(".prose strong", { hasText: "look" }).waitFor();
    // How it stands is read after the words came.
    await page.getByRole("button", { name: "Stop" }).waitFor();
    await stage.engine.paused();
    stage.engine.go();
    const line = page.locator(".call summary");
    await line.waitFor();
    await expect.poll(() => line.innerText()).toMatch(/Change\s+style\.css/);
    expect(await page.locator(".diff").isVisible()).toBe(false);
    await stage.engine.paused();
    stage.engine.go();
    await spoken("It is blue now.");
    await page.locator(".call[data-at=done]").waitFor();
    await line.click();
    await expect.poll(() => page.locator(".diff .removed code").innerText()).toBe("colour: red");
    await expect.poll(() => page.locator(".diff .added code").innerText()).toBe("colour: blue");
    expect(app.driver.errors).toEqual([]);
  });

  // proves D-757 with 3B.2: he sees the answer that is being written when he comes to it in the middle, though the model writes nothing since
  it("shows him the answer that is being written when he comes back to it", async () => {
    stage.engine.parts.set("Plan it", async (say, next) => {
      stage.engine.writes("I am look");
      await next();
      stage.engine.writes("");
      say({ type: "text", text: "I am looking at it." });
      return "ended" as const;
    });
    await stage.project("shop");
    await open();
    await write("Plan it");
    await spoken("I am look");
    await app.window.close();
    await open();
    await page.locator("nav").getByText("Plan it").first().click();
    await spoken("I am look");
    stage.engine.go();
    await spoken("I am looking at it.");
  });

  // proves D-757: an answer is seen as it is written, once; what JUNO's engine tells him and the model's steps are shown
  it("shows an answer as it is written, what the engine tells him, and the model's steps", async () => {
    stage.engine.parts.set("Plan it", async (say, next) => {
      const steps = (first: "in_progress" | "completed", second: "pending" | "in_progress") => ({ type: "todos" as const, todos: [{ content: "Look at the header", status: first }, { content: "Make it smaller", status: second }] });
      say(steps("in_progress", "pending"));
      stage.engine.writes("I am look");
      await next();
      say({ type: "notice", text: "The model is at its limit. JUNO asks again in 8 s." });
      say(steps("completed", "in_progress"));
      stage.engine.writes("");
      say({ type: "text", text: "I am looking at it." });
      await next();
      return "ended" as const;
    });
    await stage.project("shop");
    await open();
    await write("Plan it");
    await spoken("I am look");
    await expect.poll(() => page.locator(".todo li.in_progress").allTextContents()).toEqual(["Look at the header"]);
    stage.engine.go();
    await spoken("I am looking at it.");
    await page.locator(".note", { hasText: "asks again in 8 s" }).waitFor();
    await expect.poll(() => page.locator(".prose:visible", { hasText: "I am look" }).count()).toBe(1);
    await expect.poll(() => page.locator(".todo").count()).toBe(1);
    await expect.poll(() => page.locator(".todo li.in_progress").allTextContents()).toEqual(["Make it smaller"]);
    stage.engine.go();
  });

  // proves contract 1.6 (D-757): he writes while the model works, and can still stop it; an engine that does not hear him offers no such thing
  it("takes what he writes while the model works", async () => {
    stage.engine.hears = true;
    stage.engine.parts.set("Begin", async (say, next) => {
      say({ type: "text", text: "Beginning." });
      await next();
      say({ type: "text", text: "In Farsi, then." });
      return "ended" as const;
    });
    await stage.project("shop");
    await open();
    await write("Begin");
    await spoken("Beginning.");
    await page.getByRole("button", { name: "Stop" }).waitFor();
    await write("Use Farsi");
    await page.locator(".his", { hasText: "Use Farsi" }).waitFor();
    await expect.poll(() => stage.engine.steered).toEqual(["Use Farsi"]);
    await expect.poll(() => page.locator(".composer textarea").inputValue()).toBe("");
    stage.engine.go();
    await spoken("In Farsi, then.");
  });

  // proves 3B.2: several go on at once; leaving one stops nothing, loses nothing, and keeps what he was writing
  it("lets several go on at once, and keeps each one's words and draft", async () => {
    for (const name of ["one", "two", "three"])
      stage.engine.parts.set(name, async (say, next) => {
        say({ type: "text", text: `${name} begins` });
        await next();
        say({ type: "text", text: `${name} ends` });
        return "ended" as const;
      });
    await stage.project("shop");
    await open();
    for (const [index, name] of ["one", "two", "three"].entries()) {
      if (index > 0) await page.getByRole("button", { name: "New conversation in shop" }).click();
      await write(name);
      await spoken(`${name} begins`);
      await stage.engine.paused(index + 1);
    }
    await page.getByRole("status").filter({ hasText: "3 working" }).waitFor();
    await page.locator(".composer textarea").fill("half a thought");
    await page.getByRole("button", { name: /^one/ }).click();
    await spoken("one begins");
    stage.engine.go();
    await spoken("one ends");
    await page.getByRole("button", { name: /^three/ }).click();
    await spoken("three ends");
    await expect.poll(() => page.locator(".composer textarea").inputValue()).toBe("half a thought");
    await expect.poll(() => page.locator(".prose").allInnerTexts()).toEqual(["three begins", "three ends"]);
  });

  // proves 3B.2: a first message an engine could not take is still his, with why; and it goes once the engine starts
  it("gives his message back when the engine does not start", async () => {
    await stage.project("shop");
    await open();
    const start = stage.engine.start.bind(stage.engine);
    stage.engine.start = () => Promise.reject(new Error("it is not signed in on this computer"));
    await write("Make the header smaller");
    await page.getByText("JUNO could not start this.").waitFor();
    await page.getByText("it is not signed in on this computer").waitFor();
    await expect.poll(() => page.locator(".composer textarea").inputValue()).toBe("Make the header smaller");
    stage.engine.start = start;
    await page.locator(".composer textarea").focus();
    await page.keyboard.press("Enter");
    await spoken("Done.");
    expect(await page.locator(".composer textarea").inputValue()).toBe("");
  });

  // proves 3B.2: a first message goes once, however long the engine takes to start and wherever he looks meanwhile, and what he writes meanwhile is kept
  it("begins a conversation once while the engine takes its time", async () => {
    await stage.project("recipes");
    await stage.project("shop");
    await open();
    const start = stage.engine.start.bind(stage.engine);
    let ready: () => void = () => undefined;
    const waits = new Promise<void>((resolve) => void (ready = resolve));
    stage.engine.start = async (spec) => (await waits, start(spec));
    await write("pay the bill");
    await page.locator(".his", { hasText: "pay the bill" }).waitFor();
    await page.locator(".composer textarea").fill("but only half");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "New conversation in recipes" }).click();
    await page.getByRole("button", { name: "New conversation in shop" }).click();
    await expect.poll(() => page.locator(".his").innerText()).toBe("pay the bill");
    await expect.poll(() => page.locator(".composer textarea").inputValue()).toBe("but only half");
    ready();
    await spoken("Done.");
    await expect.poll(() => page.locator(".his").allInnerTexts()).toEqual(["pay the bill"]);
    await expect.poll(() => page.locator(".composer textarea").inputValue()).toBe("but only half");
    expect(await stage.as((ask) => ask<unknown[]>("sessions.list"))).toHaveLength(1);
  });

  // proves 3B.2: the box he writes in shows all of what is in it, with no scroll bar, in both languages and for a draft he comes back to
  it.each(["en", "fa"])("is as tall as what he wrote (%s)", async (language) => {
    await stage.project("shop");
    await stage.project("recipes");
    await open({ settings: { "app.language": language } });
    const box = page.locator(".composer textarea");
    const hidden = (): Promise<number> => box.evaluate((area) => Math.max(area.scrollHeight - area.clientHeight, area.scrollWidth - area.clientWidth));
    // The first button beside a project's name opens a new conversation there.
    const more = page.locator(".rail h2 .icon-button:first-of-type:visible");
    await more.first().click();
    await expect.poll(hidden).toBe(0);
    await box.fill("one\ntwo\nthree\nfour");
    await expect.poll(hidden).toBe(0);
    await more.nth(1).click();
    await expect.poll(() => box.inputValue()).toBe("");
    await more.first().click();
    await expect.poll(() => box.inputValue()).toBe("one\ntwo\nthree\nfour");
    await expect.poll(hidden).toBe(0);
  });

  // proves 3B.2: what he began to write for one project never stands ready to send in another
  it("keeps a first message with the project it is for", async () => {
    await stage.project("client-a");
    await stage.project("client-b");
    await open();
    await page.getByRole("button", { name: "New conversation in client-b" }).click();
    await page.locator(".composer textarea").fill("a secret of b");
    await page.getByRole("button", { name: "New conversation in client-a" }).click();
    expect(await page.locator(".composer textarea").inputValue()).toBe("");
    await page.getByRole("button", { name: "New conversation in client-b" }).click();
    await expect.poll(() => page.locator(".composer textarea").inputValue()).toBe("a secret of b");
  });

  // proves R5: it opens where he was
  it("opens on his last conversation", async () => {
    const project = await stage.project("shop");
    await stage.conversation(project, "first");
    await stage.conversation(project, "second");
    await open();
    await page.getByRole("button", { name: "first" }).click();
    await spoken("Done.");
    const { kept } = app;
    await app.window.close();
    await open({ kept });
    await page.getByRole("heading", { name: "first" }).waitFor();
  });

  // proves 3B.2: a turn that failed says so, and he can go on; one he stopped starts again when he writes
  it("goes on after a failure and after a stop", async () => {
    stage.engine.parts.set("break", () => "failed");
    stage.engine.parts.set("long", async (say, next) => {
      say({ type: "text", text: "on it" });
      await next();
      return "ended" as const;
    });
    await stage.conversation(await stage.project("shop"));
    await open();
    await write("break");
    await page.getByText("This did not work.").waitFor();
    await write("long");
    await spoken("on it");
    await page.getByRole("button", { name: "Stop" }).click();
    await page.getByText("You stopped it here.").waitFor();
    await write("again");
    await spoken("Done.");
    expect(app.driver.errors).toEqual([]);
  });

  // proves 3B.1 and 3B.2: when the service comes back, the conversation is whole and what he was writing is still there
  it("is whole after the service was away", async () => {
    await stage.conversation(await stage.project("shop"), "first");
    await open({ settings: { "app.reconnect_seconds": 0.1 } });
    await spoken("Done.");
    await page.locator(".composer textarea").fill("half a thought");
    await stage.down();
    await page.getByRole("heading", { name: "JUNO is not answering" }).waitFor();
    await stage.up();
    await spoken("Done.");
    await expect.poll(() => page.locator(".composer textarea").inputValue()).toBe("half a thought");
    await write("go on");
    await page.locator(".prose").nth(1).waitFor();
    await expect.poll(() => page.locator(".his").allInnerTexts()).toEqual(["first", "go on"]);
  });
});

describe("what JUNO may do in a project", () => {
  // proves D-769: he sees which addresses an installation may open, adds one and takes it away, each by his own approval;
  // what is no address is refused in the service's words, and nothing changes without him
  it("lets him add an address an installation may open, and take it away", async () => {
    await stage.project("shop", "build");
    await open();
    await page.getByRole("button", { name: "What JUNO may do in shop" }).click();
    const window = page.getByRole("dialog");
    const addresses = (): Promise<string[]> => window.locator(".addresses bdi").allInnerTexts();
    await expect.poll(addresses).toEqual(["registry.npmjs.org"]);
    const add = async (text: string): Promise<void> => {
      await window.getByRole("textbox").fill(text);
      await window.getByRole("button", { name: "Add it" }).click();
    };
    await add("not an address");
    await window.getByRole("alert").waitFor();
    app.driver.signs = () => null;
    await add("files.example.com");
    await window.getByText("it was not approved").waitFor();
    await expect.poll(addresses).toEqual(["registry.npmjs.org"]);
    app.driver.signs = stage.sign;
    await add("files.example.com");
    await expect.poll(addresses).toEqual(["registry.npmjs.org", "files.example.com"]);
    await window.getByRole("button", { name: "Remove files.example.com" }).click();
    await expect.poll(addresses).toEqual(["registry.npmjs.org"]);
    expect(app.driver.errors).toEqual([]);
  });

  // proves D-770: he sees which files are closed to every AI, lets the project's own server read one by his approval, and
  // takes it away; the server starts with exactly that file, and is found in his browser
  it("lets him name a secret file his own server may read, and starts it", async () => {
    const project = await stage.project("shop", "build");
    writeFileSync(join(stage.folder(project), ".env"), "PAY_KEY=decoy");
    await open();
    await page.getByRole("button", { name: "What JUNO may do in shop" }).click();
    const window = page.getByRole("dialog");
    await window.getByRole("button", { name: "Let the server read .env" }).click();
    await window.getByRole("button", { name: "Close .env to the server" }).waitFor();
    await window.getByRole("button", { name: "Start it" }).click();
    await window.getByRole("button", { name: "Open it in the browser" }).click();
    await expect.poll(() => app.driver.opened).toEqual(["http://127.0.0.1:4173/"]);
    expect(stage.servers.served).toEqual([[".env"]]);
    await window.getByRole("button", { name: "Close .env to the server" }).click();
    // The server that had it is ended with it.
    await window.getByRole("button", { name: "Start it" }).waitFor();
    await window.getByRole("button", { name: "Let the server read .env" }).waitFor();
    expect(app.driver.errors).toEqual([]);
  });
});

describe("a call that may not run", () => {
  const held = (target: { readonly field: string; readonly value: string }, capability: string, reason = "awaiting_grant") =>
    stage.engine.parts.set("go", (say) => {
      say({ type: "tool_call", call: "c", tool: capability });
      say({ type: "tool_decision", tool: capability, decision: "park", reason });
      say({ type: "parked", reason, target });
      return "parked";
    });

  // proves 3B.2 and R4: a held call says what it wants and what to do; his approval lets it go on
  it("waits with what it wants and one thing to do, and goes on once he approves", async () => {
    held({ field: "command", value: "npm test" }, "cc.bash.fixed");
    stage.engine.parts.set("resumed", (say) => {
      say({ type: "text", text: "The tests pass." });
      return "ended" as const;
    });
    await stage.conversation(await stage.project("shop"));
    await open();
    await write("go");
    const card = page.getByRole("region", { name: "Waiting for you" });
    await card.waitFor();
    await expect.poll(() => card.innerText()).toContain("It wants to run this command:");
    await expect.poll(() => card.innerText()).toContain("npm test");
    await expect.poll(() => card.innerText()).toContain("change files and run the usual build commands");
    app.driver.signs = () => null;
    await card.getByRole("button", { name: "Allow it" }).click();
    await card.getByText("It was not approved, so it still waits.").waitFor();
    app.driver.signs = stage.sign;
    await card.getByRole("button", { name: "Allow it" }).click();
    await spoken("The tests pass.");
    expect(app.driver.drafts.at(-1)).toMatchObject({ trust: "build" });
    await card.waitFor({ state: "detached" });
  });

  // proves B-573: a reason is a sentence, and what JUNO never allows offers no approval
  it("says in plain words what JUNO never allows, with no way to approve it", async () => {
    held({ field: "path", value: "/etc/passwd" }, "cc.read", "scope_violation");
    await stage.conversation(await stage.project("shop"));
    await open();
    await write("go");
    const card = page.getByRole("region", { name: "Waiting for you" });
    await card.waitFor();
    await expect.poll(() => card.innerText()).toContain("It wants to reach outside this project's folder:");
    expect(await page.locator("main").innerText()).not.toContain("scope_violation");
    await expect.poll(() => card.getByRole("button").allInnerTexts()).toEqual(["No, go on without it", "Stop here"]);
    await card.getByRole("button", { name: "Stop here" }).click();
    await page.getByText("You stopped it here.").waitFor();
  });

  // proves D-764: a command no trust level lists offers once, always in this project, no, and stop. Each approval names
  // exactly this command, and going on without it needs none
  it("lets him allow a command once or always, or go on without it", async () => {
    held({ field: "command", value: "node --version" }, "Bash");
    stage.engine.parts.set("resumed", (say) => {
      say({ type: "text", text: "I went on." });
      return "ended" as const;
    });
    await stage.conversation(await stage.project("shop"));
    await open();
    const card = page.getByRole("region", { name: "Waiting for you" });
    for (const [times, name] of ["Allow once", "Always allow in this project", "No, go on without it"].entries()) {
      await write("go");
      await card.waitFor();
      await expect.poll(() => card.innerText()).toContain("node --version");
      await expect.poll(() => card.getByRole("button").allInnerTexts()).toEqual(["Allow once", "Always allow in this project", "No, go on without it", "Stop here"]);
      const before = app.driver.drafts.length;
      app.driver.signs = stage.sign;
      await card.getByRole("button", { name }).click();
      await page.getByText("I went on.").nth(times).waitFor();
      await card.waitFor({ state: "detached" });
      const drafts = app.driver.drafts.slice(before);
      expect(drafts).toHaveLength(name.startsWith("No") ? 0 : 1);
      for (const draft of drafts) expect(draft).toMatchObject({ grant: { max_invocations: name === "Allow once" ? 1 : null, enumerated_targets: expect.arrayContaining([{ field: "command", value: "node --version" }]) as unknown } });
    }
    expect(app.driver.errors).toEqual([]);
  });

  // proves B-573: a denied call is marked where it stands, with why
  it("marks a denied call and says why", async () => {
    stage.engine.parts.set("go", (say) => {
      say({ type: "tool_call", call: "c", tool: "Read", input: { tool: "Read", fields: { file_path: "/etc/passwd" } } });
      say({ type: "tool_decision", tool: "Read", decision: "deny", reason: "scope_violation" });
      say({ type: "tool_call", call: "d", tool: "Bash", input: { tool: "Bash", fields: { command: "make" } } });
      say({ type: "tool_blocked", call: "d", tool: "Bash", reason: "a company rule blocks it" });
      return "ended" as const;
    });
    await stage.conversation(await stage.project("shop"));
    await open();
    await write("go");
    await page.locator(".because").nth(1).waitFor();
    await expect.poll(() => page.locator(".because").allInnerTexts()).toEqual(["It reaches outside this project's folder. JUNO never allows that.", "a company rule blocks it"]);
    await expect.poll(() => page.locator(".call[data-at=refused]").count()).toBe(2);
  });

  // proves B-573 with the real engine's events, whose decisions and results name the kernel's ability and not the tool: a refused call never looks done, and what cannot be placed is said on its own
  it("never shows a refused call as done", async () => {
    stage.engine.parts.set("go", (say) => {
      const read = (call: string, file: string): void => say({ type: "tool_call", call, tool: "Read", input: { tool: "Read", fields: { file_path: file } } });
      read("a", "secret.env");
      say({ type: "tool_decision", tool: "cc.read", decision: "deny", reason: "scope_violation" });
      read("b", "notes.txt");
      say({ type: "tool_decision", tool: "cc.read", decision: "allow", reason: null });
      say({ type: "tool_result", tool: "cc.read" });
      read("c", "one.txt");
      say({ type: "tool_call", call: "d", tool: "Edit", input: { tool: "Edit", fields: { file_path: "two.txt", old_string: "a", new_string: "b" } } });
      say({ type: "tool_decision", tool: "cc.edit", decision: "deny", reason: "a rule of yours" });
      return "ended" as const;
    });
    await stage.conversation(await stage.project("shop"));
    await open();
    await write("go");
    await page.getByText("a rule of yours").waitFor();
    // Two waited at once: the ability named says which of them was refused.
    await expect.poll(() => page.locator(".call[data-at=refused]").allInnerTexts()).toEqual([expect.stringMatching(/secret\.env\s+Not allowed/), expect.stringMatching(/two\.txt\s+Not allowed/)]);
    await expect.poll(() => page.locator(".call[data-at=done]").innerText()).toContain("notes.txt");
    await expect.poll(() => page.locator(".call[data-at=done]").count()).toBe(1);
  });

  // proves D-558 on a page: what JUNO says it could not keep of a command's changes stands under that command
  it("says when a command's changes cannot be undone", async () => {
    stage.engine.parts.set("go", (say) => {
      say({ type: "tool_call", call: "a", tool: "Bash", input: { tool: "Bash", fields: { command: "make" } } });
      say({ type: "tool_decision", tool: "cc.bash.fixed", decision: "allow", reason: null });
      say({ type: "tool_decision", tool: "Bash", decision: "allow", reason: "JUNO cannot undo this command's changes to: big.bin" });
      say({ type: "tool_result", tool: "cc.bash.fixed" });
      return "ended" as const;
    });
    await stage.conversation(await stage.project("shop"));
    await open();
    await write("go");
    await page.locator(".call[data-at=done] + .because", { hasText: "big.bin" }).waitFor();
  });
});

describe("undo", () => {
  // proves 3B.2: his changes are put back, and first he is shown what he changed since
  it("puts a file back, and asks first when he changed it since", async () => {
    keeper.kept.push({ session: "run", call_seq: 1, tool: "Edit", files: [{ path: "/work/shop/style.css", undone: false, made: false }] });
    keeper.kept.push({ session: "run", call_seq: 2, tool: "Write", files: [{ path: "/work/shop/new.css", undone: false, made: true }] });
    await stage.conversation(await stage.project("shop"), "go");
    await open();
    await page.getByRole("button", { name: "Changes" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Undo the last change" }).click();
    await dialog.getByText("Put back: ").waitFor();
    await expect.poll(() => dialog.locator(".files code").allInnerTexts()).toEqual(["style.css"]);
    keeper.since = [{ path: "/work/shop/style.css", known: true, removed: false, lines: { from: 3, left: ["colour: blue"], now: ["colour: green"] } }];
    await dialog.getByRole("button", { name: "Undo", exact: true }).click();
    await dialog.getByText("This file changed after JUNO worked on it").waitFor();
    await expect.poll(() => dialog.locator("pre").allInnerTexts()).toEqual(["colour: blue", "colour: green"]);
    await dialog.getByRole("button", { name: "Keep it as it is" }).click();
    expect(keeper.kept[0]?.files[0]?.undone).toBe(false);
    await dialog.getByRole("button", { name: "Undo", exact: true }).click();
    await dialog.getByRole("button", { name: "Undo anyway" }).click();
    await dialog.getByText("There is nothing to undo here.").waitFor();
    expect(keeper.kept[0]?.files[0]?.undone).toBe(true);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Changes" }).waitFor({ state: "hidden" });
  });

  // proves D-767: a file another program holds is said with that program, he can try again where he is, and "nothing" and "not everything" are never said of one undo
  it("says why a file could not be put back, and lets him try again", async () => {
    keeper.kept.push({ session: "run", call_seq: 1, tool: "Write", files: [{ path: "/work/shop/hello.txt", undone: false, made: true }] });
    await stage.conversation(await stage.project("shop"), "go");
    await open();
    await page.getByRole("button", { name: "Changes" }).click();
    const dialog = page.getByRole("dialog");
    const undo = dialog.getByRole("button", { name: "Undo the last change" });
    keeper.stops = { outcome: "refused", reason: "hello.txt is open in Notepad. JUNO changed no file. Close it there, then undo again" };
    await undo.click();
    await dialog.getByText("hello.txt is open in Notepad").waitFor();
    await expect.poll(() => dialog.locator(".problem .strong").allInnerTexts()).toEqual(["Nothing was undone"]);
    keeper.stops = { outcome: "failed", reason: "b.txt is open in Notepad. Close it there, then undo again" };
    await undo.click();
    await dialog.getByText("b.txt is open in Notepad").waitFor();
    await expect.poll(() => dialog.locator(".problem .strong").allInnerTexts()).toEqual(["Not everything could be put back"]);
    await undo.click();
    await dialog.getByText("Put back: ").waitFor();
  });
});

describe("hostile text (R3)", () => {
  // proves R3 by attack: what a model says, a tool's name and a file's text are shown as text; nothing runs, loads or leaves
  it("is shown and never run", async () => {
    const attack = '<img src=x onerror="document.title=1"><script>document.title=2</script><svg onload=document.title=3><style>*{display:none}</style>';
    stage.engine.parts.set(attack, (say) => {
      for (const text of [attack, `**${attack}**`, `\`\`\`html\n${attack}\n\`\`\``, `[${attack.slice(0, 20)}](https://evil.example/)`, `![x](https://evil.example/pixel.png)`, "[x](javascript:document.title=4)", "[y](data:text/html,<script>1</script>)", "[https://bank.example](https://evil.example/login)", `| ${attack} | b |\n|---|---|\n| ${attack} | c |`]) say({ type: "text", text });
      say({ type: "tool_call", call: attack, tool: attack, input: { tool: "Edit", fields: { file_path: attack, old_string: attack, new_string: attack } } });
      say({ type: "tool_decision", tool: attack, decision: "deny", reason: attack });
      return "ended" as const;
    });
    await stage.conversation(await stage.project("shop"));
    await open();
    await write(attack);
    await page.locator(".because").waitFor();
    expect(await page.title()).toBe("JUNO");
    expect(await page.locator("img, iframe, object, embed, video, audio, link:not(head link), main script, main style, main a, main form").count()).toBe(0);
    expect(app.driver.strays).toEqual([]);
    expect(app.driver.errors).toEqual([]);
    // A link says where it truly goes, and only his click opens it, in the system's browser.
    const bank = page.locator(".link", { hasText: "https://bank.example" });
    await expect.poll(() => bank.innerText()).toContain("evil.example");
    expect(app.driver.opened).toEqual([]);
    await bank.click();
    await expect.poll(() => app.driver.opened).toEqual(["https://evil.example/login"]);
    expect(await page.locator(".link", { hasText: /^[xy]$/ }).count()).toBe(0);
  });

  // proves R3: text made to be costly to read is read all the same; the hang guard is the test's own
  it("does not hang the page", async () => {
    stage.engine.parts.set("go", (say) => {
      for (const text of ["**a".repeat(20_000), "`".repeat(50_000), "[".repeat(50_000), ">".repeat(20_000), `${"- ".repeat(5_000)}x`, "*a ".repeat(20_000), "https://a".repeat(10_000)]) say({ type: "text", text });
      say({ type: "text", text: "the end" });
      return "ended" as const;
    });
    await stage.conversation(await stage.project("shop"));
    await open();
    await write("go");
    await spoken("the end");
  });
});
