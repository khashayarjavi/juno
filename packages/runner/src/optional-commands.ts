import { statSync } from "node:fs";
import process from "node:process";
import { INSTALL_LAYOUT } from "./layout.js";

/**
 * The `juno` commands an optional engine package carries (Phase 1 Increment 1.8; D-551, R1): the package is loaded here
 * by name at run time, never imported, so the core builds and runs with it removed, and the command then says so.
 */

/** Engine open's package, loaded by path at run time (R1, architecture §5.3). */
const OPEN_MODULE = "../../open/src/index.js";

type OpenCommands = {
  readonly runProviderCli: (args: readonly string[], io: { readonly paths: { readonly providers: string; readonly keys: string; readonly models: string }; readonly readSecret: (prompt: string) => Promise<string>; readonly out: (text: string) => void; readonly err: (text: string) => void }) => Promise<number>;
};

async function loadOpen(): Promise<OpenCommands | null> {
  try {
    return (await import(OPEN_MODULE)) as OpenCommands;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND") return null;
    throw error;
  }
}

const out = (text: string): void => {
  process.stdout.write(text);
};
const err = (text: string): void => {
  process.stderr.write(text);
};

/**
 * Reads one line the operator types or pastes, without showing it: on a terminal its echo is off while he types (each
 * key read raw; Enter ends, Backspace takes one back, Ctrl+C gives up); otherwise the first line of what is piped in.
 */
export function readSecretLine(prompt: string): Promise<string> {
  const input = process.stdin;
  err(prompt);
  return new Promise<string>((resolve, reject) => {
    let typed = "";
    const raw = input.isTTY;
    const finish = (error: Error | null): void => {
      input.off("data", onData);
      input.off("end", onEnd);
      if (raw) input.setRawMode(false);
      input.pause();
      err("\n");
      if (error === null) resolve(typed);
      else reject(error);
    };
    const onEnd = (): void => {
      finish(null);
    };
    const onData = (chunk: Buffer): void => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\r" || char === "\n") return finish(null);
        if (char === "\u0003") return finish(new Error("stopped: no key was kept"));
        if (char === "\u007f" || char === "\b") typed = typed.slice(0, -1);
        else typed += char;
      }
    };
    if (raw) input.setRawMode(true);
    input.on("data", onData);
    input.on("end", onEnd);
    input.resume();
  });
}

/** `juno provider ...` (engine open's; D-551): run as the service's account, on the install's files (INSTALL_LAYOUT). */
export async function runProvider(args: readonly string[]): Promise<number> {
  const open = await loadOpen();
  if (open === null) {
    err("juno provider: engine open is not part of this copy of JUNO, so it has no providers (R1)\n");
    return 1;
  }
  // The keys must be the service's own: only its account may write them (never root's, never the agent account's).
  const owner = statSync(INSTALL_LAYOUT.state, { throwIfNoEntry: false })?.uid;
  if (owner === undefined || owner !== process.getuid?.()) {
    err(`juno provider: refused: run it as ${INSTALL_LAYOUT.runner}, the account JUNO's service runs as (in the JUNO terminal, or \`sudo -u ${INSTALL_LAYOUT.runner} juno provider ...\`), so that only the service can read your key\n`);
    return 1;
  }
  return open.runProviderCli(args, { paths: { providers: INSTALL_LAYOUT.providers, keys: INSTALL_LAYOUT.providerKeys, models: INSTALL_LAYOUT.models }, readSecret: readSecretLine, out, err });
}
