import process from "node:process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type AgentLaunch, type AgentLauncher, type AgentProcess, Door } from "../../engine/src/index.js";
import { type FoundConfinement, boxLauncher, platform } from "../../platform/src/index.js";

/**
 * How the packages' programs run on this machine (P3A-R5; spec/architecture.md §5.6; Phase 3A Increment 3A.6): each tool
 * server and each plugin in a box of its own where the system makes one (level Strong), all as their one account where an
 * account holds them (Medium), and none at all where nothing would hold them (Basic).
 */

type Programs = Readonly<Partial<Record<"node" | "python3", string>>>;
export type LocalPrograms = { readonly hold: "own" | "shared"; readonly programs: Programs; start(own: { readonly folder: string; readonly network: readonly string[] }, launch: AgentLaunch): AgentProcess };
export type LocalHost = LocalPrograms | { readonly refused: string } | null;

/** All of them as the one account of `launcher` (P2-R4). */
export function inOneAccount(launcher: AgentLauncher, programs: Programs): LocalPrograms {
  return { hold: "shared", programs, start: (_own, launch) => launcher.launch(launch) };
}

/** What a program is told of its way out; Node.js's own calls take it only when told in its words (its variable for that would reach the box's own bridge too). */
const WAY_OUT = { HTTPS_PROXY: "JUNO_ADDRESS", https_proxy: "JUNO_ADDRESS", NO_PROXY: "127.0.0.1,localhost,::1" };
const TAKES_IT = "--use-env-proxy";

/** Each in a box of its own: a home made for it in `homes` that goes when it ends, its own files, and the hosts it declares. */
function inOwnBoxes(found: FoundConfinement, homes: string, programs: Programs): LocalPrograms {
  const launcher = boxLauncher(found, platform().accounts.self.acting);
  return {
    hold: "own",
    programs,
    start: ({ folder, network }, launch) => {
      const home = realpathSync.native(mkdtempSync(join(homes, "package-")));
      const door = new Door({ hosts: network, publicOnly: true });
      const way = network.length === 0 ? {} : { env: { ...launch.env, ...WAY_OUT }, args: [...(launch.program === programs.node && process.allowedNodeEnvironmentFlags.has(TAKES_IT) ? [TAKES_IT] : []), ...launch.args] };
      const over = (): void => {
        door.close();
        try {
          rmSync(home, { recursive: true, force: true, maxRetries: 10 });
        } catch {
          // What stays is an ended program's own folder, which no other program is given: no reason to stop the service.
        }
      };
      try {
        const started = launcher.launch({ ...launch, ...way, confines: { home, write: [], read: [folder], refuse: [], keep: [], address: network.length === 0 ? null : door.open } });
        started.once("exit", over);
        return started;
      } catch (error: unknown) {
        over();
        throw error;
      }
    },
  };
}

/** THE judgement of how the packages' programs run here (D-413). `accounts`: their one account's launcher, where the installation has one. */
export function packagePrograms(found: FoundConfinement, homes: string, accounts: LocalPrograms | null): LocalHost {
  if (found.start !== null) return inOwnBoxes(found, homes, { node: process.execPath });
  if (found.level === "basic") return { refused: `JUNO starts no package's program at protection level Basic, where nothing but JUNO's own judgement would hold it: ${found.why ?? found.how}` };
  return accounts;
}
