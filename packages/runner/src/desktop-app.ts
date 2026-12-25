import { dirname } from "node:path";
import { platform } from "../../platform/src/index.js";
import { type DraftAnswer, type ServiceClient, connectService } from "../../service/src/index.js";
import type { Readable, Writable } from "node:stream";
import { heldClaudeSignedIn, heldIo, runClaudeLoginCli } from "./claude-login.js";
import { ownCode } from "./own-code.js";
import { INSTALL_LAYOUT } from "./layout.js";
import { systemUpIo } from "./optional-commands.js";
import { broughtByItself } from "./own-commands.js";
import { type DeskIo, methodOf, systemDeskIo } from "./own-desk.js";
import { type UpIo, runUp } from "./up.js";

/**
 * `juno app` (Phase 3B Increment 3B.6; D-1019): the desktop app, an optional module (packages/app, architecture §5.3) that
 * is loaded here by name at run time, never imported, so the core builds and runs with it removed, and then says so. The
 * runner gives it what only the installed JUNO has: a service that is up, the platform's approval, and the packages' inbox.
 */
const DESKTOP_APP: string = "../../app/src/index.js";

type Approver = { ready: (draft: DraftAnswer) => void; sign: (draft: DraftAnswer) => Promise<string | null> };
type Claude = { readonly signedIn: () => Promise<boolean | null>; readonly signIn: (input: Readable, output: Writable) => Promise<number> };
type DesktopModule = {
  readonly runDesktop: (args: readonly string[], io: { readonly connect: () => Promise<ServiceClient>; readonly approver: Approver; readonly take: (kind: string, place: string) => Promise<string>; readonly claude: Claude; readonly program: string; readonly folder: string; readonly err: (text: string) => void }) => Promise<number>;
};

/** The platform's approval as the app asks for it: the app has shown the words and has his yes before `sign` (R4). */
export function appApprover(desk: Pick<DeskIo, "sign">): Approver {
  return {
    ready: (draft) => void methodOf(draft),
    sign: async (draft) => {
      const signed = await desk.sign(methodOf(draft), Buffer.from(draft.signing_bytes, "base64"), draft);
      return "declined" in signed ? null : signed.signature;
    },
  };
}

/**
 * The way to the service: it is started when none runs, as the app opens and only then. A service that ends later is not
 * started from here again: an update or `juno service stop` ends it on purpose.
 */
export function serviceOnce(up: UpIo, connect: () => Promise<ServiceClient>, first: () => Promise<void>): () => Promise<ServiceClient> {
  let begun = false;
  return async () => {
    if (!begun) {
      begun = true;
      const said: string[] = [];
      if ((await runUp([], { ...up, out: () => undefined, err: (text) => void said.push(text) })) !== 0) throw new Error(said.join("").trim());
      await first();
    }
    return connect();
  };
}

/** Claude Code's own sign-in, as `juno claude-login` runs it; where there is no Claude to ask, nobody is signed in or out. */
const claude: Claude = {
  signedIn: () => heldClaudeSignedIn().catch(() => null),
  signIn: (input, output) => runClaudeLoginCli([], { ...heldIo(), input, output, err: (text) => void output.write(text) }),
};

export async function runDesktopApp(args: readonly string[]): Promise<number> {
  const err = (text: string): void => void process.stderr.write(text);
  if (platform().accounts.separate) {
    err("juno app: this JUNO has accounts of its own, so it is not one person's installation. Its app is the terminal app: juno\n");
    return 2;
  }
  let app: DesktopModule;
  try {
    app = (await import(DESKTOP_APP)) as DesktopModule;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
    err("juno: the desktop app is not part of this copy of JUNO (its package, packages/app, was removed). The terminal app works: juno\n");
    return 2;
  }
  const desk = systemDeskIo();
  const code = await app.runDesktop(args, { connect: serviceOnce(systemUpIo(), () => connectService(INSTALL_LAYOUT.apiSocket), () => broughtByItself(false)), approver: appApprover(desk), take: desk.take, claude, program: platform().setup.window(ownCode()), folder: dirname(INSTALL_LAYOUT.terminalSettings), err });
  // The window is gone and so is JUNO's app, whatever still runs of a sign-in he left.
  process.exit(code);
}
