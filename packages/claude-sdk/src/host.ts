import { mkdirSync, realpathSync } from "node:fs";
import { HostAddress } from "../../contracts/src/index.js";
import { z } from "zod";
import { Door } from "../../engine/src/index.js";
import type { EngineHostContext, HostedEngine, SignInContext } from "../../mediated/src/index.js";
import { claudeSdkSubject } from "./conformance.js";
import { ClaudeSdkEngine, claudeFolders, claudeInBox } from "./engine.js";
import { CLAUDE_SDK_HOSTS, CLAUDE_SDK_PARAMETERS } from "./parameters.js";
import { loadClaudeSdk } from "./sdk.js";

/**
 * Engine `claude-sdk` as the service hosts it (Phase 1 Increment 1.8; D-549): the Claude Agent SDK loaded from the
 * operator's own install (`sdk`, its `sdk.mjs`; R1, D-506: never a dependency), and the Claude Code program it starts
 * (`program`, root-owned), started as the agent account through its launcher, where the operator signed Claude Code in.
 *
 * Where the system's own sandbox holds Claude Code (level Strong; Phase 3A Increment 3A.5), `home` is the folder it keeps
 * from run to run, its sign-in in it: only a Claude Code of JUNO's, in its box, reads it there.
 */
export const ClaudeSdkHostSettings = z.strictObject({ sdk: HostAddress, program: HostAddress, home: HostAddress.optional() });

export const ENGINE_PARAMETERS = CLAUDE_SDK_PARAMETERS;

/** THE reading of the engine's section of the operator's engines file. */
function settingsIn(given: unknown): z.output<typeof ClaudeSdkHostSettings> {
  const settings = ClaudeSdkHostSettings.safeParse(given);
  if (!settings.success) throw new Error(`engine claude-sdk's settings take { sdk, program, home? }: ${settings.error.message}`);
  return settings.data;
}

const NO_HOME = "engine claude-sdk's settings name no home for Claude Code in the sandbox: set `home`, a folder of JUNO's own";

export async function hostEngine(context: EngineHostContext): Promise<HostedEngine> {
  const { sdk: file, program, home } = settingsIn(context.settings);
  const { boxes, launcher } = context;
  if (launcher.boxed && (boxes === undefined || home === undefined)) throw new Error(NO_HOME);
  const sdk = await loadClaudeSdk(file);
  const on: HostedEngine["on"] = (kernel, journal) => new ClaudeSdkEngine({ sdk, kernel, journal, parameters: context.parameters, launcher, program, ...(boxes === undefined || home === undefined ? {} : { box: { made: boxes, home } }) });
  return { engine: on(context.kernel, context.journal), on, subject: claudeSdkSubject({ layers: context.layers }) };
}

/**
 * Claude Code's own sign-in, in the sandbox its work is held by (D-712): it shows an address, the person opens it and
 * pastes the code the page gives, and Claude Code keeps the sign-in in the folder only its own box reads. It reaches the
 * addresses Claude Code's work reaches, and works in no project.
 */
export const signIn = (context: SignInContext): Promise<number> => auth("login", context, context);

/** Whether Claude Code is signed in: its own word, by its exit code. What it prints, the account's details, is read by nobody. */
export const signedIn = async (context: Omit<SignInContext, "input" | "output">): Promise<boolean> => (await auth("status", context, null)) === 0;

async function auth(what: "login" | "status", { settings, parameters, launcher }: Omit<SignInContext, "input" | "output">, person: Pick<SignInContext, "input" | "output"> | null): Promise<number> {
  const { program, home: folder } = settingsIn(settings);
  if (folder === undefined) throw new Error(NO_HOME);
  for (const each of claudeFolders(folder)) mkdirSync(each, { recursive: true, mode: 0o700 });
  const home = realpathSync.native(folder);
  const door = new Door({ hosts: parameters.read(CLAUDE_SDK_HOSTS).split(" ") });
  const child = launcher.launch({ program, args: ["auth", what], cwd: home, env: claudeInBox(home), home: "private", confines: { home, write: [], read: [program], refuse: [], keep: [], address: door.open } });
  for (const said of [child.stdout, child.stderr]) {
    if (person === null) said?.resume();
    else said?.pipe(person.output, { end: false });
  }
  if (person === null) child.stdin.end();
  else person.input.pipe(child.stdin);
  // Claude Code may end before the person has answered.
  child.stdin.on("error", () => undefined);
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("exit", resolve);
      child.started.catch(reject);
    });
    await child.gone;
    return code ?? 1;
  } finally {
    person?.input.unpipe(child.stdin);
    door.close();
  }
}
