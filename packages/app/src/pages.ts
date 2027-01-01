import { readFileSync } from "node:fs";
import { readTokens, tokensCss } from "./design.js";

/**
 * THE files a shell may give the page, and the rules it gives them with (R3; D-1004). A shell asks here for every address
 * the page names and serves nothing else, so no file of the machine can be reached through the page.
 */
export type PageFile = { /** A text, or the bytes of a font. */ readonly body: string | Uint8Array; readonly headers: Readonly<Record<string, string>> };

/** The page a shell opens first. */
export const START_PAGE = "/screens/index.html";

/** The page of the approval's own window (R4; D-1018). */
export const APPROVAL_PAGE = "/screens/approve.html";

/**
 * THE content policy: this app's own scripts and styles, and nothing else from anywhere; no request of any kind can
 * leave the page, no text can become markup or a script (`trusted-types 'none'`), and nothing can frame it.
 */
export const CONTENT_POLICY = ["default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'", "img-src 'none'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'", "require-trusted-types-for 'script'", "trusted-types 'none'"].join("; ");

const HEADERS = { "content-security-policy": CONTENT_POLICY, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cross-origin-opener-policy": "same-origin", "cache-control": "no-store", "permissions-policy": "camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), clipboard-read=()" } as const;

/** Every file, by its address. A script is the built form of the source of the same name. */
export const PAGE_FILES: readonly string[] = Object.freeze([START_PAGE, APPROVAL_PAGE, "/screens/approve.js", "/screens/look.js", "/screens/sign-in.js", "/screens/app.css", "/screens/main.js", "/screens/link.js", "/screens/dom.js", "/screens/icons.js", "/screens/words.js", "/screens/prose.js", "/vendor/markdown-it.js", "/screens/state.js", "/screens/frame.js", "/screens/settings.js", "/screens/dialog.js", "/screens/parts.js", "/screens/files.js", "/screens/welcome.js", "/screens/threads.js", "/screens/composer.js", "/screens/log.js", "/screens/projects.js", "/screens/project.js", "/screens/changes.js", "/screens/held.js", "/screens/models.js", "/screens/keys.js", "/screens/library.js", "/screens/control.js", "/screens/tools.js", "/screens/conversation.js", "/screens/manage.js", "/src/bridge.js", "/fonts/vazirmatn.woff2"]);

const KINDS: Readonly<Record<string, string>> = { html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", woff2: "font/woff2" };

/** Reads one of the app's own files, by its address. */
export type ReadPage = (address: string) => PageFile["body"];
export const builtPages: ReadPage = (address) => {
  const bytes = readFileSync(new URL(`..${address}`, import.meta.url));
  return address.endsWith(".woff2") ? bytes : bytes.toString("utf8");
};

/** The headers one of the app's own files is given with, by its address. */
export const ownHeaders = (address: string): PageFile["headers"] => ({ ...HEADERS, "content-type": KINDS[address.slice(address.lastIndexOf(".") + 1)] ?? "text/plain" });

/** THE answer to one address: a file, or null for anything that is not one of the app's. */
export function pageFile(address: string, read: ReadPage = builtPages): PageFile | null {
  if (address === "/design/tokens.css") return { body: tokensCss(readTokens()), headers: ownHeaders(address) };
  return PAGE_FILES.includes(address) ? { body: read(address), headers: ownHeaders(address) } : null;
}
