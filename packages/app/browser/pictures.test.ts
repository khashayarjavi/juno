import { mkdirSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import type { Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Stage } from "../test/stage.js";
import { runApp } from "./app.js";
import { SCENES } from "./scenes.js";
import { startBrowser } from "./shell.js";

/**
 * Every screen of the app, in English and Farsi, light and dark, with invented content (the phase plan's DESIGN). Each is
 * held to what a finished screen is: no error, nothing cut off sideways, no word missing. With `JUNO_APP_PICTURES` set to
 * a folder, a picture of each is kept there.
 */
let browser: Browser;
beforeAll(async () => {
  browser = await startBrowser();
});
afterAll(() => browser.close());

const folder = process.env["JUNO_APP_PICTURES"];
if (folder !== undefined) mkdirSync(folder, { recursive: true });

describe("every screen (3B, DESIGN)", () => {
  for (const [name, scene] of Object.entries(SCENES))
    // proves R5 and the plan's DESIGN: each screen stands in both languages and both looks
    it(`${name}: whole in English and Farsi, light and dark`, async () => {
      for (const language of ["en", "fa"] as const) {
        const stage = new Stage({ claude: true, ...scene.stage?.(language) });
        try {
          await scene.set(stage, language);
          const settings = { "app.language": language, "app.reconnect_seconds": 60, ...scene.settings };
          const app = await runApp(browser, stage, { ...(scene.connect === undefined ? {} : { connect: scene.connect }), ...(scene.claude === undefined ? {} : { claude: scene.claude }), settings, look: { deviceScaleFactor: 2, reducedMotion: "reduce", colorScheme: "light", ...scene.look } });
          await scene.show?.(app, stage, language);
          const page = (scene.over === true ? app.driver.above : null) ?? app.page;
          for (const theme of ["light", "dark"] as const) {
            await page.emulateMedia({ colorScheme: theme });
            await page.locator(`html[data-theme=${theme}]`).waitFor();
            if (folder !== undefined) await page.screenshot({ path: join(folder, `${name}-${language}-${theme}.png`) });
          }
          expect(app.driver.errors, `${name} ${language}`).toEqual([]);
          expect(app.driver.strays, `${name} ${language}`).toEqual([]);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} ${language} is cut off sideways`).toBe(true);
          // A word that is missing shows its key, such as `side.none`.
          expect((await page.locator("body").innerText()).match(/(?<![\w./])[a-z]+(?:_[a-z]+)*\.[a-z_]+(?:\.[a-z_]+)*(?=\s|$)/gm)?.filter((word) => !scene.texts?.includes(word)) ?? [], `${name} ${language} has a word missing`).toEqual([]);
          await app.window.close();
        } finally {
          await stage.close();
        }
      }
    });
});
