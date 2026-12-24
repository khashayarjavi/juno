import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startBrowser } from "./shell.js";

/** What the window puts before every page (`shell/src/port.js`), on a web view that is older than Trusted Types. */
const PORT = readFileSync(fileURLToPath(new URL("../shell/src/port.js", import.meta.url)), "utf8");

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await startBrowser();
  page = await browser.newPage();
  await page.addInitScript("delete globalThis.trustedTypes; globalThis.ipc = { postMessage() {} };");
  await page.addInitScript(PORT);
  await page.goto("about:blank");
});
afterAll(() => browser.close());

describe("the window's port on an older web view (D-1015)", () => {
  // proves R3 where the page's policy cannot: macOS 15's WebKit knows no Trusted Types, so the ways from text to markup are shut
  it.each([
    "document.createElement('div').innerHTML = '<b>x</b>'",
    "document.body.appendChild(document.createElement('div')).outerHTML = '<b>x</b>'",
    "document.createElement('div').attachShadow({ mode: 'open' }).innerHTML = '<b>x</b>'",
    "document.createElement('div').attachShadow({ mode: 'open' }).setHTMLUnsafe('<b>x</b>')",
    "document.body.insertAdjacentHTML('beforeend', '<b>x</b>')",
    "document.body.setHTMLUnsafe('<b>x</b>')",
    "document.createElement('iframe').srcdoc = '<b>x</b>'",
    "document.createElement('iframe').setAttribute('SrcDoc', '<b>x</b>')",
    "document.createElement('iframe').setAttributeNS(null, 'srcdoc', '<b>x</b>')",
    "document.createElement('iframe').toggleAttribute('srcdoc')",
    "document.createElement('iframe').setAttributeNode(document.createAttribute('srcdoc'))",
    "document.createElement('iframe').setAttributeNodeNS(document.createAttribute('srcdoc'))",
    "document.createElement('iframe').attributes.setNamedItem(document.createAttribute('srcdoc'))",
    "document.createElement('iframe').attributes.setNamedItemNS(document.createAttribute('srcdoc'))",
    "document.write('<b>x</b>')",
    "document.writeln('<b>x</b>')",
    "document.execCommand('insertHTML', false, '<b>x</b>')",
    "document.createRange().createContextualFragment('<b>x</b>')",
    "new DOMParser().parseFromString('<b>x</b>', 'text/html')",
    "Document.parseHTMLUnsafe('<b>x</b>')",
  ])("refuses %s", async (attempt) => {
    await expect(page.evaluate(attempt)).rejects.toThrow("no text becomes markup here");
  });
});
