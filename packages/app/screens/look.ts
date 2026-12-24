import type { AppSettings } from "../src/bridge.js";
import type { Words } from "./words.js";

/** THE look of a page: the language, the direction, light or dark, and the text's size. */
export function look(settings: AppSettings, words: Words): void {
  const root = document.documentElement;
  root.lang = words.language.code;
  root.dir = words.language.direction;
  const dark = settings.theme === "dark" || (settings.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  root.dataset["theme"] = dark ? "dark" : "light";
  root.style.fontSize = `${String(settings.text_scale * 100)}%`;
}
