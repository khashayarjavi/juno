import { homedir } from "node:os";
import { connectService } from "../../service/src/index.js";

/**
 * `juno` with no command (Phase 1 Increment 1.5 item 1; D-535): the terminal app. The app is an optional module
 * (packages/tui, architecture §5.3): it is loaded here by name at run time, never imported, so the core builds and runs
 * with it removed, and then says so. `windows` is the Windows app's side, when the JUNO shortcut opened it (app-host.ts).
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
  return app.runTui(args, { input: process.stdin, output: process.stdout, cwd: process.cwd(), env: process.env, home: homedir(), connect: connectService, ...(windows === null ? {} : { windows }) });
}
