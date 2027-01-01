import { readFileSync } from "node:fs";
import process from "node:process";
import type { Browser, BrowserContextOptions, Page } from "playwright-core";
import { chromium } from "playwright-core";
import ts from "typescript";
import type { DraftAnswer } from "../../service/src/index.js";
import { APPROVAL_PAGE, type Approver, type ClaudeAccount, type FileKind, type PackageKind, type ReadPage, SHELL_CONTRACT_VERSION, type Shell, type ShellPage, type ShellWindow, builtPages } from "../src/index.js";

/**
 * A shell for the tests: a browser driven from outside, keeping the shell's contract as any driver must (D-1004). It
 * serves the page's files without a port: the browser's requests are answered here, and one that is not the page's own
 * is refused and written down in `strays`.
 */

/** The machine's own browser: a path, or the name of an installed one (`JUNO_APP_BROWSER`). */
export function startBrowser(): Promise<Browser> {
  const named = process.env["JUNO_APP_BROWSER"] ?? "chrome";
  // Nothing the browser does of its own accord finds a way out either: no name is looked up, and no proxy is asked.
  const args = ["--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND"];
  return chromium.launch({ args, ...(/[\\/]/.test(named) ? { executablePath: named } : { channel: named }) });
}

const compiled = new Map<string, string>();
/** The app's files from the sources: a script compiled as the build compiles it. */
export const sourcePages: ReadPage = (address) => {
  const at = (path: string): string => readFileSync(new URL(`..${path}`, import.meta.url), "utf8");
  if (address.endsWith(".woff2")) return builtPages(address);
  if (!address.endsWith(".js") || address.startsWith("/vendor/")) return at(address);
  const made = compiled.get(address) ?? ts.transpileModule(at(address.replace(/\.js$/, ".ts")), { compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true } }).outputText;
  compiled.set(address, made);
  return made;
};

const ORIGIN = "https://juno.invalid";
const ORIGIN_OVER = "https://over.invalid";

export class BrowserShell implements Shell {
  readonly version = SHELL_CONTRACT_VERSION;
  readonly name = "test browser";
  readonly strays: string[] = [];
  readonly opened: string[] = [];
  /** What went wrong in the page: a script's error, or a break of the content policy. */
  readonly errors: string[] = [];
  readonly drafts: DraftAnswer[] = [];
  folder: string | null = null;
  /** The file he picks, and every kind of file he was asked for. */
  picks: string | null = null;
  readonly kinds: FileKind[] = [];
  /** What the platform does once he said yes: his signature, or null when he does not allow it after all. */
  signs: (draft: DraftAnswer) => string | null | Promise<string | null> = () => null;
  /** Whether the window over the app is truly shown. Otherwise he says yes there at once: what most tests are not about. */
  shows = false;
  readonly approver: Approver = { ready: (draft) => void this.drafts.push(draft), sign: (draft) => Promise.resolve(this.signs(draft)) };
  /** Every folder and file that was taken in as a package, and the id each arrived under. */
  readonly taken: string[] = [];
  take = (kind: PackageKind, place: string): Promise<string> => Promise.resolve(`upload-${String(this.taken.push(`${kind} ${place}`))}`);
  /** His Claude account: null is a JUNO without Claude, which most tests are of. */
  claude: ClaudeAccount = { signedIn: () => Promise.resolve(null), signIn: () => Promise.reject(new Error("no sign-in here")) };
  page: Page | null = null;
  /** The page of the window over the app, while one is shown. */
  above: Page | null = null;
  #there: () => void = () => undefined;
  /** Settles once a window over the app is shown. */
  readonly shown = new Promise<void>((resolve) => (this.#there = resolve));
  /** Hears all that the page is told. */
  told: (text: string) => void = () => undefined;
  readonly #browser: Browser;
  readonly #look: BrowserContextOptions;

  constructor(browser: Browser, look: BrowserContextOptions = {}) {
    this.#browser = browser;
    this.#look = look;
  }

  async open(page: ShellPage): Promise<ShellWindow> {
    return this.#show(page, ORIGIN, this.#look, (made) => (this.page = made));
  }

  over({ size, ...page }: Parameters<Shell["over"]>[0]): Promise<ShellWindow> {
    if (this.shows || page.start !== APPROVAL_PAGE) return this.#show(page, ORIGIN_OVER, { ...this.#look, viewport: size }, (made) => {
      this.above = made;
      this.#there();
    });
    let close: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => (close = resolve));
    return Promise.resolve({ send: () => page.heard(JSON.stringify({ approved: true })), closed, close: () => (close(), closed) });
  }

  async #show({ start, file, heard }: ShellPage, home: string, look: BrowserContextOptions, shown: (page: Page) => void): Promise<ShellWindow> {
    const context = await this.#browser.newContext({ viewport: { width: 1180, height: 760 }, permissions: [], serviceWorkers: "block", ...look });
    await context.route("**/*", async (route) => {
      const { origin, pathname } = new URL(route.request().url());
      const given = origin === home ? file(pathname) : null;
      if (given !== null) return route.fulfill({ status: 200, body: typeof given.body === "string" ? given.body : Buffer.from(given.body), headers: { ...given.headers } });
      if (pathname !== "/favicon.ico") this.strays.push(route.request().url());
      // An answer without content leaves the page where it is.
      return route.request().isNavigationRequest() ? route.fulfill({ status: 204 }) : route.abort();
    });
    await context.exposeFunction("junoTold", heard);
    await context.addInitScript(() => {
      const bare = window as unknown as Record<string, unknown>;
      const told = bare["junoTold"] as (text: string) => void;
      const early: string[] = [];
      let listener: ((text: string) => void) | null = null;
      bare["junoTell"] = (texts: readonly string[]) => {
        for (const text of texts) if (listener === null) early.push(text);
          else listener(text);
      };
      window.open = () => null;
      for (const peer of ["RTCPeerConnection", "webkitRTCPeerConnection"]) Reflect.deleteProperty(window, peer);
      bare["juno"] = Object.freeze({
        send: (text: string) => told(text),
        listen: (hear: (text: string) => void) => {
          listener = hear;
          for (const text of early.splice(0)) hear(text);
        },
      });
    });
    const page = await context.newPage();
    shown(page);
    // Sooner than the test's own hang guard, so that what was waited for is named.
    page.setDefaultTimeout(Number(process.env["JUNO_APP_WAIT_MS"] ?? 30_000));
    page.on("pageerror", (error) => this.errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") this.errors.push(message.text());
    });
    context.on("page", (other) => void other.close());
    await page.goto(`${home}${start}`, { waitUntil: "commit" });
    // One hand-over at a time keeps the order; what gathers meanwhile goes together.
    let waiting: string[] = [];
    let handing: Promise<void> | null = null;
    const hand = async (): Promise<void> => {
      while (waiting.length > 0) {
        const texts = waiting;
        waiting = [];
        await page.evaluate((given) => (window as unknown as { junoTell: (texts: readonly string[]) => void }).junoTell(given), texts).catch(() => undefined);
      }
      handing = null;
    };
    return {
      send: (text) => {
        this.told(text);
        waiting.push(text);
        handing ??= hand();
      },
      closed: new Promise((resolve) => context.on("close", () => resolve())),
      close: () => context.close(),
    };
  }

  openLink(address: string): Promise<void> {
    this.opened.push(address);
    return Promise.resolve();
  }

  pickFolder(): Promise<string | null> {
    return Promise.resolve(this.folder);
  }

  pickFile(kind: FileKind): Promise<string | null> {
    this.kinds.push(kind);
    return Promise.resolve(this.picks);
  }
}
