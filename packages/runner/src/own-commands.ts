import process from "node:process";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { EffectiveParameters, ParameterRegistry } from "../../config/src/index.js";
import { runMachineProgram, runProgramWithInput, systemProxy } from "../../mediated/src/index.js";
import { type EarlierJuno, platform, temporaryFolder } from "../../platform/src/index.js";
import { type SessionView, connectService } from "../../service/src/index.js";
import { approvalState } from "./approval-cli.js";
import { heldClaudeSignedIn, runClaudeLoginCli } from "./claude-login.js";
import { ownCode } from "./own-code.js";
import { keptKeyLine } from "./kept-key.js";
import { INSTALL_LAYOUT } from "./layout.js";
import { type Talk, ownDesk, systemDeskIo } from "./own-desk.js";
import { inBackground, runOwnService, systemOwnServiceIo } from "./own-service.js";
import { goesOnUnheard } from "./unheard.js";
import { type MoveIo, runMove } from "./own-move.js";
import { type SetupIo, claudePlaced, runSetup, signedInNow, runUninstall, started, tried } from "./own-setup.js";
import { claudeFolder, claudeNamed, claudeReady, claudeIn } from "./own-claude.js";
import { DOWNLOAD_PARAMETERS, type Patience, type Waiting, patienceOf, systemNet } from "./own-download.js";
import { UPDATE_AUTOMATIC, UPDATE_CHECK_HOURS, type UpdateIo, releaseOf, runUpdate, updateDue } from "./own-update.js";
import { operatorSettings } from "./settings.js";

/** `juno setup`, `juno update` and `juno uninstall` on this machine (Phase 3A Increment 3A.7; D-733, D-734). */

const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

/** The person at this terminal, or what stands in for them on the input: one line for each answer. */
export function terminalTalk(): Talk & { readonly close: () => void } {
  const { stdin } = process;
  // The window of a start may be what reads an update, and he may close it (D-792).
  goesOnUnheard();
  let kept = "";
  return {
    say,
    answer: () =>
      new Promise((resolve) => {
        const look = (): boolean => {
          const end = kept.indexOf("\n");
          if (end < 0) return false;
          const line = kept.slice(0, end).replace(/\r$/, "");
          kept = kept.slice(end + 1);
          stdin.pause();
          stdin.off("data", onData);
          stdin.off("end", onEnd);
          resolve(line);
          return true;
        };
        const onData = (chunk: Buffer): void => {
          kept += chunk.toString("utf8");
          look();
        };
        const onEnd = (): void => {
          stdin.off("data", onData);
          resolve(kept === "" ? null : kept);
          kept = "";
        };
        process.stdout.write("> ");
        if (look()) return;
        if (stdin.readableEnded) {
          onEnd();
          return;
        }
        stdin.on("data", onData);
        stdin.once("end", onEnd);
        stdin.resume();
      }),
    close: () => stdin.pause(),
  };
}

/** The sessions of JUNO's running service; none when it does not run. */
async function sessions(): Promise<readonly SessionView[]> {
  const client = await connectService(INSTALL_LAYOUT.apiSocket).catch(() => null);
  if (client === null) return [];
  try {
    return ((await client.request("sessions.list"))["result"] ?? []) as readonly SessionView[];
  } finally {
    client.close();
  }
}

/** The operator's settings; before there are any, or while JUNO refuses them, the defaults: JUNO must come all the same. */
async function patience(waiting: Waiting): Promise<Patience> {
  const parameters = await operatorSettings({ config: INSTALL_LAYOUT.operatorConfig, engines: INSTALL_LAYOUT.engines }).catch(() => EffectiveParameters.defaults(new ParameterRegistry(DOWNLOAD_PARAMETERS)));
  return patienceOf(parameters, waiting);
}

/** Anthropic's programs and JUNO's own releases come through the same proxy: the one this system is set to for the first of them. */
const net = async (waiting: Waiting): ReturnType<UpdateIo["net"]> => systemNet(await systemProxy(releaseOf(INSTALL_LAYOUT.code)?.from ?? "https://registry.npmjs.org/", runMachineProgram), (await patience(waiting)).stallMs);

const service = (): ReturnType<typeof systemOwnServiceIo> => systemOwnServiceIo(() => Promise.resolve(1));

function systemSetupIo(talk: Talk): SetupIo {
  return {
    places: INSTALL_LAYOUT,
    setup: platform().setup,
    // `app` lies in the download's folder, or in JUNO's own.
    from: dirname(ownCode()),
    talk,
    run: runMachineProgram,
    net: () => net("claude"),
    patience: () => patience("claude"),
    confinement: (parts) => platform().confinement.find(parts, temporaryFolder()),
    stop: async () => (await runOwnService(["stop"], service())) === 0,
    busy: async () => (await sessions()).some(({ state }) => state === "running"),
    approvalSetting: async () => (await approvalState()).setting,
    keptKeyLine: () => keptKeyLine(INSTALL_LAYOUT),
    signedIn: () => heldClaudeSignedIn(),
    signIn: () => runClaudeLoginCli([]),
    move: earlier() === null ? null : () => runMove([], systemMoveIo(talk)),
    now: () => new Date(),
  };
}

const earlier = (): EarlierJuno | null => platform().setup.earlier(INSTALL_LAYOUT);

function systemMoveIo(talk: Talk): MoveIo {
  const desk = systemDeskIo();
  const own = { places: INSTALL_LAYOUT, run: runMachineProgram, talk };
  return {
    ...own,
    earlier: earlier(),
    give: runProgramWithInput,
    connect: () => connectService(INSTALL_LAYOUT.apiSocket),
    desk: (request) => ownDesk(desk)(request, new AbortController().signal, talk),
    take: desk.take,
    settingsRefused: () => operatorSettings({ config: INSTALL_LAYOUT.operatorConfig, engines: INSTALL_LAYOUT.engines }).then(() => null, (error: unknown) => (error instanceof Error ? error.message : String(error))),
    restart: async () => ((await runOwnService(["stop"], service())) === 0 ? started(own) : "its service is still stopping"),
    tried: () => tried(own),
    home: homedir(),
  };
}

/** Refuses where JUNO has accounts of its own, as CI's machines give it: nothing of a person's own installation is there. */
async function own(command: string, run: () => Promise<number>): Promise<number> {
  if (!platform().accounts.separate) return run();
  process.stderr.write(`juno ${command}: this JUNO has accounts of its own, so it is not one person's installation\n`);
  return 2;
}

const withTalk = async (run: (io: SetupIo) => Promise<number>): Promise<number> => {
  const talk = terminalTalk();
  try {
    return await run(systemSetupIo(talk));
  } finally {
    talk.close();
  }
};
/** Ends this program once `work` is done and its words are out: a connection that a proxy took and never answered would keep it, and he, or the JUNO that waits for its end, would wait with it. */
const ending = async (work: Promise<number>): Promise<number> => {
  const code = await work;
  await new Promise<void>((resolve) => process.stdout.write("", () => resolve()));
  process.exit(code);
};
export const runSetupCommand = (args: readonly string[]): Promise<number> => ending(own("setup", () => withTalk((io) => runSetup(args, io))));
export const runUninstallCommand = (args: readonly string[]): Promise<number> => own("uninstall", () => withTalk((io) => runUninstall(args, io)));
export const runMoveCommand = (args: readonly string[]): Promise<number> => own("move", async () => {
  const talk = terminalTalk();
  try {
    return await runMove(args, systemMoveIo(talk));
  } finally {
    talk.close();
  }
});

const systemUpdateIo = (waiting: Waiting): UpdateIo => ({ places: INSTALL_LAYOUT, setup: platform().setup, net: () => net(waiting), patience: () => patience(waiting), run: runMachineProgram, now: () => Date.now() });
export const runUpdateCommand = (args: readonly string[]): Promise<number> => ending(own("update", () => runUpdate(args, systemUpdateIo(args.length > 0 ? "nobody" : "person"), say)));

/**
 * What JUNO does by itself when it is opened (D-734, D-755): Claude's programs that did not come with Setup are put in place
 * once they are here and no AI is at work, and one program of its own fetches what is still to come: a newer JUNO when it is
 * time to look for one, and Claude's programs. JUNO's window never waits for it (P3A-R7). `terminal`: he reads along here,
 * and can sign in to Claude; the desktop window shows the sign-in in its own place.
 */
export async function broughtByItself(terminal: boolean): Promise<void> {
  const wanted = (): boolean => claudeNamed(INSTALL_LAYOUT, INSTALL_LAYOUT.code) !== null;
  if (wanted() && claudeReady(INSTALL_LAYOUT)) {
    const first = claudeIn(claudeFolder(INSTALL_LAYOUT)) === null;
    const place = async (io: SetupIo): Promise<number> => {
      if (await io.busy()) return 0;
      io.talk.say("Claude's programs are here. JUNO puts them in place...");
      if ((await claudePlaced(io)) && terminal && first && !(await io.signedIn())) await signedInNow(io);
      return 0;
    };
    await (terminal ? withTalk(place) : place(systemSetupIo({ say: () => undefined, answer: () => Promise.resolve(null) })));
  }
  const parameters = await operatorSettings({ config: INSTALL_LAYOUT.operatorConfig, engines: INSTALL_LAYOUT.engines }).catch(() => null);
  if (parameters?.read(UPDATE_AUTOMATIC) === true && updateDue(INSTALL_LAYOUT, parameters.read(UPDATE_CHECK_HOURS), Date.now())) await inBackground(["update", "--fetch"]);
  else if (wanted() && !claudeReady(INSTALL_LAYOUT)) await inBackground(["update", "--claude"]);
  if (terminal && wanted() && !claudeReady(INSTALL_LAYOUT) && claudeIn(claudeFolder(INSTALL_LAYOUT)) === null) say("Claude's programs are not here yet. JUNO fetches them by itself while you work with its other AIs.");
}
