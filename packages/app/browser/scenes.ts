import type { BrowserContextOptions } from "playwright-core";
import type { Stage, StageOptions } from "../test/stage.js";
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

async function twoProjects(stage: Stage, language: Tongue): Promise<void> {
  const { shop, recipes } = TITLES[language];
  stage.engine.parts.set(shop[0], async (_say, next) => {
    await next();
    return "ended" as const;
  });
  stage.engine.parts.set(recipes[0], () => "parked");
  const kitchen = await stage.project("recipes");
  const site = await stage.project("flower-shop");
  await stage.conversation(kitchen, recipes[0]);
  await stage.conversation(site, shop[2]);
  await stage.conversation(site, shop[1]);
  await stage.begin(site, shop[0]);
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
};
