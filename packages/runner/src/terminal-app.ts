import { homedir } from "node:os";
import { platform } from "../../platform/src/index.js";
import { connectService } from "../../service/src/index.js";
import { INSTALL_LAYOUT } from "./layout.js";
import { lookForUpdate } from "./own-commands.js";
import { runUpCommand } from "./optional-commands.js";
import { ownDesk, systemDeskIo } from "./own-desk.js";

/**
 * `juno` with no command (Phase 1 Increment 1.5 item 1; D-535): the terminal app. The app is an optional module
 * (packages/tui, architecture §5.3): it is loaded here by name at run time, never imported, so the core builds and runs
 * with it removed, and then says so. `windows` is the Windows app's side, when the JUNO shortcut opened it (app-host.ts).
 * Where JUNO is installed for one person (D-731, D-732) it starts JUNO's service first when none runs, opens the last
 * project or the list, and asks the person here, in its own window.
 */
const TERMINAL_APP: string = "../../tui/src/index.js";

type TerminalAppModule = { readonly runTui: (args: readonly string[], io: Record<string, unknown>) => Promise<number> };

export async function runTerminalApp(args: readonly string[], windows: unknown = null): Promise<number> {
  let app: TerminalAppModule;
  try {
    app = (await import(TERMINAL_APP)) as TerminalAppModule;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
    process.stderr.write("juno: the terminal app is not part of this copy of JUNO (its package, packages/tui, was removed). The other commands work: juno project, juno hook serve, juno journal, ...\n");
    return 2;
  }
  const own = !platform().accounts.separate;
  if (own && !args.includes("--api")) {
    const up = await runUpCommand([]);
    if (up !== 0) return up;
    await lookForUpdate();
  }
  const given = own ? [...(args.includes("--api") ? [] : ["--api", INSTALL_LAYOUT.apiSocket]), ...(args.includes("--last") ? [] : ["--last", INSTALL_LAYOUT.lastProject]), ...args] : args;
  return app.runTui(given, { input: process.stdin, output: process.stdout, cwd: process.cwd(), env: process.env, home: homedir(), connect: connectService, ...(windows !== null ? { windows } : own ? { windows: ownDesk(systemDeskIo()), here: true } : {}) });
}
