import type { BrowserContextOptions } from "playwright-core";
import type { ScriptedChanges, Say, Stage, StageOptions } from "../test/stage.js";
import type { Running } from "./app.js";

/** What a screen is pictured with. The content is invented, in the language of the picture. */
export type Tongue = "en" | "fa";
export type Scene = {
  readonly stage?: (language: Tongue) => StageOptions;
  readonly settings?: Readonly<Record<string, unknown>>;
  readonly look?: BrowserContextOptions;
  /** Before the app opens. */
  readonly set: (stage: Stage, language: Tongue) => Promise<void> | void;
  /** Once it is open: goes to the screen, and settles when it is there. */
  readonly show?: (app: Running, stage: Stage, language: Tongue) => Promise<void>;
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
};

/** To his keys, by the settings. */
async function keys({ page }: Running): Promise<void> {
  await page.locator("#open-settings").click();
  await page.locator("#open-keys").click();
  await page.locator(".keys li").first().waitFor();
}
