import type { BrowserContextOptions } from "playwright-core";
import { type ScriptedChanges, type Say, type Stage, type StageOptions, packageView } from "../test/stage.js";
import type { Running } from "./app.js";

/** What a screen is pictured with. The content is invented, in the language of the picture. */
export type Tongue = "en" | "fa";
export type Scene = {
  readonly connect?: Stage["connect"];
  readonly claude?: Running["driver"]["claude"];
  readonly stage?: (language: Tongue) => StageOptions;
  readonly settings?: Readonly<Record<string, unknown>>;
  readonly look?: BrowserContextOptions;
  /** Before the app opens. */
  readonly set: (stage: Stage, language: Tongue) => Promise<void> | void;
  /** Once it is open: goes to the screen, and settles when it is there. */
  readonly show?: (app: Running, stage: Stage, language: Tongue) => Promise<void>;
  /** The picture is of the window over the app. */
  readonly over?: boolean;
  /** Words of the content that look like a key of the language files. */
  readonly texts?: readonly string[];
};

/** Persian spelling's joiner, written so that no hidden character is in this file. */
const J = "\u200c";
const TITLES = {
  en: { shop: ["Make the checkout button easier to find", "Why is the home page slow on phones?", "Add Persian to the invoice"], recipes: ["Sort the recipes by season"] },
  fa: { shop: ["دکمهٔ پرداخت را راحت" + J + "تر پیدا شدنی کن", "چرا صفحهٔ اول در گوشی کند است؟", "فارسی را به فاکتور اضافه کن"], recipes: ["دستورهای غذا را بر اساس فصل مرتب کن"] },
} as const;

const TALK = {
  en: {
    look: "I will look at the page first, then make one small change.",
    found: "The button is at the bottom of a long page, and it is grey. I suggest two things:\n\n1. **Move it up**, beside the total.\n2. Give it the shop's own green, so that it stands out.\n\nThe colour is in `styles/checkout.css`.",
    done: "Both are done. The button now sits beside the total, and it is green:\n\n```css\n.checkout { background: #2f6f4e; }\n```\n\nPlease look at the page on your phone too.",
    denied: "I could not read a file outside this project, so I went on without it. Everything else is ready.",
    failed: "Check the prices against last year's list",
    draft: "And make it a little larger on phones",
  },
  fa: {
    look: "اول صفحه را می" + J + "بینم، بعد یک تغییر کوچک می" + J + "دهم.",
    found: "دکمه پایین یک صفحهٔ بلند است و خاکستری است. دو پیشنهاد دارم:\n\n1. **بالاتر بیاید**، کنار جمع کل.\n2. سبزِ خود فروشگاه را بگیرد تا دیده شود.\n\nرنگ در `styles/checkout.css` است.",
    done: "هر دو انجام شد. دکمه حالا کنار جمع کل است و سبز شده:\n\n```css\n.checkout { background: #2f6f4e; }\n```\n\nلطفاً صفحه را در گوشی هم ببین.",
    denied: "نتوانستم فایلی بیرون از این پروژه را بخوانم و بدون آن ادامه دادم. بقیه آماده است.",
    failed: "قیمت" + J + "ها را با فهرست پارسال مقایسه کن",
    draft: "در گوشی هم کمی بزرگ" + J + "ترش کن",
  },
} as const;

/** The invented work: he asks for a better button; JUNO reads, changes and builds. */
function work(stage: Stage, language: Tongue, end: "running" | "ended" | "held" | "never" | "refused"): (say: Say, next: () => Promise<void>) => Promise<"ended" | "parked"> {
  const talk = TALK[language];
  const at = (path: string): string => `${stage.folder("flower-shop")}/${path}`;
  return async (say, next) => {
    const call = (id: string, tool: string, fields: Record<string, string>): void => {
      say({ type: "tool_call", call: id, tool, input: { tool, fields } });
      say({ type: "tool_decision", tool, decision: "allow", reason: null });
      say({ type: "tool_result", tool });
    };
    say({ type: "text", text: talk.look });
    call("r", "Read", { file_path: at("pages/checkout.html") });
    if (end === "held" || end === "never") {
      const never = end === "never";
      const reason = never ? "scope_violation" : "awaiting_grant";
      const target = never ? { field: "path", value: "/home/sara/taxes.xlsx" } : { field: "command", value: "npm test" };
      say({ type: "tool_call", call: "h", tool: never ? "Read" : "Bash", input: never ? { tool: "Read", fields: { file_path: target.value } } : { tool: "Bash", fields: { command: target.value } } });
      say({ type: "tool_decision", tool: never ? "Read" : "Bash", decision: "park", reason });
      say({ type: "parked", reason, target });
      return "parked";
    }
    say({ type: "text", text: talk.found });
    if (end === "refused") {
      say({ type: "tool_call", call: "x", tool: "Read", input: { tool: "Read", fields: { file_path: "/home/sara/taxes.xlsx" } } });
      say({ type: "tool_decision", tool: "Read", decision: "deny", reason: "scope_violation" });
      say({ type: "text", text: talk.denied });
      return "ended";
    }
    call("e", "Edit", { file_path: at("styles/checkout.css"), old_string: ".checkout {\n  background: #9a9a9a;\n  margin-top: 480px;\n}", new_string: ".checkout {\n  background: #2f6f4e;\n  margin-top: 24px;\n}" });
    if (end === "running") {
      say({ type: "tool_call", call: "b", tool: "Bash", input: { tool: "Bash", fields: { command: "npm run build" } } });
      await next();
      return "ended";
    }
    call("b", "Bash", { command: "npm run build" });
    say({ type: "text", text: talk.done });
    return "ended";
  };
}

/** The two projects, with a conversation that went `end` opened last. */
async function worked(stage: Stage, language: Tongue, end: Parameters<typeof work>[2]): Promise<void> {
  await stage.up();
  const [title] = TITLES[language].shop;
  await twoProjects(stage, language, false);
  stage.engine.parts.set(title, work(stage, language, end));
  const site = await stage.as(async (ask) => (await ask<readonly { id: string; name: string }[]>("projects.list")).find(({ name }) => name === "flower-shop")?.id ?? "");
  if (end === "running") await stage.begin(site, title);
  else await stage.conversation(site, title);
}

function changed(stage: Stage, since: ScriptedChanges["since"] = []): void {
  const { keeper } = stage;
  const file = (path: string): { path: string; undone: boolean; made: boolean } => ({ path: `${stage.folder("flower-shop")}/${path}`, undone: false, made: false });
  keeper.kept.push({ session: "run", call_seq: 1, tool: "Edit", files: [file("pages/checkout.html")] }, { session: "run", call_seq: 2, tool: "Edit", files: [file("styles/checkout.css")] }, { session: "run", call_seq: 3, tool: "Edit", files: [file("styles/checkout.css")] });
  keeper.since = since;
}

async function twoProjects(stage: Stage, language: Tongue, running = true): Promise<void> {
  const { shop, recipes } = TITLES[language];
  stage.engine.parts.set(shop[0], work(stage, language, "running"));
  stage.engine.parts.set(recipes[0], () => "parked");
  const kitchen = await stage.project("recipes");
  const site = await stage.project("flower-shop");
  await stage.conversation(kitchen, recipes[0]);
  await stage.conversation(site, shop[2]);
  await stage.conversation(site, shop[1]);
  if (running) await stage.begin(site, shop[0]);
}

export const SCENES: Readonly<Record<string, Scene>> = {
  "01-first-start": {
    set: (stage) => stage.up(),
    show: async ({ page }) => page.locator(".notice .orbit").waitFor(),
  },
  "31-starting": {
    connect: () => new Promise(() => undefined),
    set: () => undefined,
    show: async ({ page }) => page.locator(".late").evaluate((late) => Promise.all(late.getAnimations().map(({ finished }) => finished))).then(() => undefined),
  },
  "32-an-ai-first": {
    claude: { signedIn: () => Promise.resolve(false), signIn: () => Promise.resolve(1) },
    set: (stage) => stage.up(),
    show: async ({ page }) => page.locator(".notice .button.main").waitFor(),
  },
  "33-sign-in": {
    claude: { signedIn: () => Promise.resolve(false), signIn: (_input, output) => (output.write("https://claude.example/oauth?state=s1 \n"), new Promise(() => undefined)) },
    set: (stage) => stage.up(),
    show: async ({ page }) => {
      await page.locator(".notice .button.main").click();
      await page.locator("#code").waitFor();
    },
  },
  "34-models-and-keys": {
    claude: { signedIn: () => Promise.resolve(true), signIn: () => Promise.resolve(0) },
    set: async (stage, language) => {
      stage.providers.kept.set("groq", ["llama-versatile", "qwen-coder"]);
      await stage.up();
      await twoProjects(stage, language, false);
    },
    show: async (app) => {
      await keys(app);
      await app.page.locator(".keys .field li").waitFor();
    },
  },
  "02-home": {
    set: async (stage, language) => {
      await stage.up();
      await twoProjects(stage, language);
    },
    show: async ({ page }) => page.locator(".row").nth(3).waitFor(),
  },
  "03-settings": {
    set: async (stage, language) => {
      await stage.up();
      await twoProjects(stage, language);
    },
    show: async ({ page }) => {
      await page.locator("#open-settings").click();
      await page.getByRole("dialog").waitFor();
    },
  },
  "04-not-answering": {
    set: () => undefined,
    show: async ({ page }) => page.locator(".notice .pulse").waitFor(),
  },
  "05-narrow": {
    look: { viewport: { width: 420, height: 760 } },
    set: async (stage, language) => {
      await stage.up();
      await twoProjects(stage, language);
    },
    show: async ({ page }) => {
      await page.locator(".bar .icon-button").click();
      await page.locator(".side-open .row").first().waitFor();
    },
  },
  "06-new-conversation": {
    set: async (stage, language) => {
      await stage.up();
      await twoProjects(stage, language, false);
    },
    settings: { "app.opens_on": "new_conversation" },
    show: async ({ page }) => {
      await page.locator(".project .icon-button").first().click();
      await page.locator(".composer textarea").waitFor();
    },
  },
  "07-at-work": {
    set: (stage, language) => worked(stage, language, "running"),
    show: async ({ page }, _stage, language) => {
      await page.locator(".call").nth(2).waitFor();
      await page.locator(".composer textarea").fill(TALK[language].draft);
    },
  },
  "08-a-change-opened": {
    set: (stage, language) => worked(stage, language, "ended"),
    show: async ({ page }) => {
      await page.locator(".call summary").nth(1).click();
      await page.locator(".diff").waitFor();
    },
  },
  "09-waiting-for-him": {
    set: (stage, language) => worked(stage, language, "held"),
    show: async ({ page }) => page.locator(".held button").first().waitFor(),
  },
  "10-never-allowed": {
    set: (stage, language) => worked(stage, language, "never"),
    show: async ({ page }) => page.locator(".held button").first().waitFor(),
  },
  "11-a-refused-call": {
    set: (stage, language) => worked(stage, language, "refused"),
    show: async ({ page }) => page.locator(".because").waitFor(),
  },
  "12-it-did-not-work": {
    set: async (stage, language) => {
      await worked(stage, language, "ended");
      stage.engine.parts.set(TALK[language].failed, () => "failed");
    },
    show: async ({ page }, _stage, language) => {
      await page.locator(".composer textarea").fill(TALK[language].failed);
      await page.keyboard.press("Enter");
      await page.locator(".his").nth(1).waitFor();
      await page.locator(".composer textarea:enabled").waitFor();
      await page.locator(".log .problem, .log .note").last().waitFor();
    },
  },
  "13-changes": {
    set: async (stage, language) => {
      changed(stage);
      await worked(stage, language, "ended");
    },
    show: async ({ page }) => {
      await page.locator("#open-changes").click();
      await page.locator(".files li").first().waitFor();
    },
  },
  "14-he-changed-it-since": {
    set: async (stage, language) => {
      const path = `${stage.folder("flower-shop")}/styles/checkout.css`;
      changed(stage, [{ path, known: true, removed: false, lines: { from: 12, left: ["  background: #2f6f4e;"], now: ["  background: #14532d;", "  border-radius: 8px;"] } }]);
      await worked(stage, language, "ended");
    },
    show: async ({ page }) => {
      await page.locator("#open-changes").click();
      await page.locator("dialog .actions button").first().click();
      await page.locator(".since").waitFor();
    },
  },
  "15-models": {
    set: async (stage, language) => {
      stage.providers.kept.set("openrouter", ["deep-reasoner:free", "swift-mini:free"]).set("groq", ["llama-versatile", "qwen-coder", "big-paid-model"]);
      await worked(stage, language, "ended");
    },
    show: async ({ page }) => {
      await page.locator("#open-models").click();
      await page.locator(".option").nth(6).waitFor();
    },
  },
  "16-keys": {
    set: async (stage, language) => {
      stage.providers.kept.set("groq", ["llama-versatile", "qwen-coder"]);
      await stage.up();
      await twoProjects(stage, language, false);
    },
    show: keys,
  },
  "17-a-key": {
    set: async (stage, language) => {
      await stage.up();
      await twoProjects(stage, language, false);
    },
    show: async (app) => {
      await keys(app);
      await app.page.locator(".keys li button").nth(1).click();
      await app.page.locator("#key").fill("an-invented-key-0123456789");
    },
  },
  "18-which-models": {
    set: async (stage, language) => {
      await stage.up();
      await twoProjects(stage, language, false);
    },
    show: async (app) => {
      await keys(app);
      await app.page.locator(".keys li button").nth(1).click();
      await app.page.locator("#key").fill("an-invented-key-0123456789");
      await app.page.keyboard.press("Enter");
      for (const index of [0, 2]) await app.page.locator(".ticks input").nth(index).check();
    },
  },
  "19-a-key-that-is-there": {
    set: async (stage, language) => {
      stage.providers.kept.set("groq", ["llama-versatile", "qwen-coder"]);
      await stage.up();
      await twoProjects(stage, language, false);
    },
    show: async (app) => {
      await keys(app);
      await app.page.locator(".keys li button").nth(1).click();
      await app.page.locator(".keys .actions button").nth(1).click();
      await app.page.locator(".note.good").waitFor();
    },
  },
  "20-library-empty": {
    set: async (stage, language) => {
      await stage.up();
      await twoProjects(stage, language, false);
    },
    show: library,
  },
  "21-library": { set: shelf, show: library },
  "22-a-package": { set: shelf, show: (app) => packaged(app, "invoice-writer") },
  "23-more-about-it": {
    texts: ["en.md", "fa.md"],
    set: shelf,
    show: async (app) => {
      await packaged(app, "invoice-writer");
      await app.page.locator(".rest summary").click();
      await app.page.locator(".rest").evaluate((rest) => rest.scrollIntoView());
    },
  },
  "24-a-new-version": { set: shelf, show: (app) => packaged(app, "photo-tidy") },
  "25-add-something": {
    set: shelf,
    show: async (app) => {
      await library(app);
      await app.page.locator(".lead .button").click();
      await app.page.locator("#address").fill("https://github.com/example/flower-tools");
    },
  },
  "30-the-approval": {
    // An address the approval names, no word's key.
    texts: ["mcp.parallel.ai"],
    over: true,
    settings: { "app.approval_pause_seconds": 0 },
    set: (stage) => stage.up(),
    show: async (app, stage) => {
      app.driver.shows = true;
      app.driver.folder = stage.folder("flower-shop");
      await app.page.locator(".notice .button").first().click();
      await app.driver.shown;
      await app.driver.above?.locator(".approval .button.main:enabled").waitFor();
    },
  },
  "26-its-tools": {
    set: shelf,
    show: async (app) => {
      await packaged(app, "weather");
      await app.page.locator(".library .files button").click();
      await app.page.locator(".keys .button.main").click();
      await app.page.locator(".tools select").nth(1).waitFor();
    },
  },
  "27-control-room": { set: busy, show: control },
  "28-all-quiet": {
    set: async (stage, language) => {
      await stage.up();
      const site = await stage.project("flower-shop");
      await stage.conversation(site, TITLES[language].shop[2]);
    },
    show: async ({ page }) => {
      await page.locator("#open-control").click();
      await page.locator(".control .notice").waitFor();
    },
  },
  "29-control-narrow": {
    look: { viewport: { width: 420, height: 760 } },
    set: busy,
    show: async (app) => {
      await app.page.locator(".bar .icon-button").click();
      await control(app);
    },
  },
};

/** To his keys, by the settings. */
async function keys({ page }: Running): Promise<void> {
  await page.locator("#open-settings").click();
  await page.locator("#open-keys").click();
  await page.locator(".keys li").first().waitFor();
}

/** To the library. */
async function library({ page }: Running): Promise<void> {
  await page.locator("#open-library").click();
  await page.locator(".library .button.main").waitFor();
}

async function packaged(app: Running, name: string): Promise<void> {
  await library(app);
  await app.page.locator(`.package[data-key="${name}"]`).click();
  await app.page.locator(".big").waitFor();
}

const SHELF = {
  en: {
    invoice: ["Invoice writer", "Writes your invoices the way the shop does, in English or Persian.", "Read the files of the project", "Make a file of its own for each invoice"],
    photo: ["Photo tidy", "Gives the shop's pictures names that say what is on them.", "Read the files of the project", "Use the network"],
    weather: ["Weather", "Tells JUNO the weather, for the delivery days."],
    style: ["House style", "How this shop writes to its customers."],
    tools: ["The weather today, for a town.", "Forgets the towns you asked about."],
  },
  fa: {
    invoice: ["فاکتورنویس", "فاکتورها را به شیوهٔ همین فروشگاه می" + J + "نویسد، فارسی یا انگلیسی.", "خواندن فایل" + J + "های پروژه", "ساختن یک فایل برای هر فاکتور"],
    photo: ["مرتب" + J + "کنندهٔ عکس", "برای عکس" + J + "های فروشگاه نام" + J + "هایی گویا می" + J + "گذارد.", "خواندن فایل" + J + "های پروژه", "استفاده از شبکه"],
    weather: ["آب" + J + "وهوا", "آب" + J + "وهوای روزهای تحویل را به جونو می" + J + "گوید."],
    style: ["لحن فروشگاه", "شیوهٔ نوشتن این فروشگاه برای مشتری" + J + "ها."],
    tools: ["آب" + J + "وهوای امروز یک شهر.", "شهرهایی را که پرسیده" + J + "اید فراموش می" + J + "کند."],
  },
} as const;

/** The invented shelf: a skill that is on, one with a new version, a tool server, and a skill in a project's own folder. */
async function shelf(stage: Stage, language: Tongue): Promise<void> {
  await stage.up();
  await twoProjects(stage, language, false);
  const projects = await stage.as((ask) => ask<readonly { readonly id: string; readonly name: string }[]>("projects.list"));
  const shop = projects.find(({ name }) => name === "flower-shop")?.id ?? "";
  const { invoice, photo, weather, style, tools } = SHELF[language];
  const git = (name: string) => ({ kind: "git" as const, place: `https://github.com/example/${name}`, commit: null });
  const on = (...ids: readonly string[]) => ({ here: null, anywhere: ids.length > 0, everywhere: false, projects: ids, except: [] });
  const digit = (each: string): string => each.repeat(64);
  stage.extensions.put(
    packageView({ name: "invoice-writer", title: invoice[0], description: invoice[1], version: "1.4.0", asks: [invoice[2], invoice[3]], source: git("invoice-writer"), on: { here: null, anywhere: true, everywhere: true, projects: [], except: [] }, before: "1.3.2", before_was_on: true, files: ["SKILL.md", "templates/invoice-en.md", "templates/invoice-fa.md"] }),
    packageView({ name: "photo-tidy", title: photo[0], description: photo[1], version: "0.9.0", asks: [photo[2]], source: git("photo-tidy"), on: on(shop), waiting: { version: "1.0.0", hash: digit("b"), source: git("photo-tidy"), changes: { from: "0.9.0", to: "1.0.0", added: [], removed: [], changed: ["SKILL.md"], asks_more: [photo[3]], asks_less: [], parts: [], moved_from: null }, holds: [] } }),
    packageView({ name: "weather", title: weather[0], description: weather[1], kind: "mcp-server", asks: [photo[3]], source: git("weather"), on: on(shop) }),
  );
  stage.extensions.programs.set("weather", {
    server: { holds: [], name: "weather", title: weather[0], description: weather[1], kind: "mcp-server", version: "1.0.0", hash: digit("a"), folder: "/x", source: { kind: "git", place: "https://github.com/example/weather" }, server: { url: "https://weather.example/mcp", keys: [] } },
    tools: [{ name: "today", description: tools[0], input_schema: { type: "object" }, proposed: "reads" }, { name: "forget", description: tools[1], input_schema: { type: "object" }, proposed: "final" }],
  });
  stage.extensions.skills.set(shop, { skills: [{ package: "house-style", title: style[0], description: style[1], path: ".claude/skills/house-style", hash: digit("c"), changed: false }], refused: [] });
}

/** To the control room, with everything there. */
async function control({ page }: Running): Promise<void> {
  await page.locator("#open-control").click();
  await page.locator(".at-work").nth(1).waitFor();
}

/** A busy hour: one that waits for his answer, two at work, one that stopped by itself, and two that are done. */
async function busy(stage: Stage, language: Tongue): Promise<void> {
  await stage.up();
  const { shop, recipes } = TITLES[language];
  const { failed } = TALK[language];
  const kitchen = await stage.project("recipes");
  const site = await stage.project("flower-shop");
  const uses = (say: Say, tokens_in: number, tokens_out: number, tokens_cached: number): void => say({ type: "usage", tokens_in, tokens_out, tokens_cached });
  stage.engine.parts.set(shop[0], async (say, next) => {
    uses(say, 48_200, 3_900, 21_000);
    return work(stage, language, "running")(say, next);
  });
  stage.engine.parts.set(recipes[0], async (say, next) => {
    uses(say, 9_400, 1_200, 0);
    say({ type: "tool_call", call: "g", tool: "Read", input: { tool: "Read", fields: { file_path: `${stage.folder("recipes")}/summer/aubergine.md` } } });
    await next();
    return "ended" as const;
  });
  stage.engine.parts.set(shop[1], async (say, next) => {
    uses(say, 15_300, 800, 0);
    return work(stage, language, "held")(say, next);
  });
  stage.engine.parts.set(failed, () => "failed");
  await stage.conversation(site, shop[2]);
  await stage.conversation(kitchen, failed);
  await stage.conversation(site, shop[1]);
  await stage.begin(kitchen, recipes[0]);
  await stage.begin(site, shop[0]);
}
