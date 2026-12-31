/**
 * The platform contract and its drivers (layer L0; spec/architecture.md §5.6; Phase 3A Increment 3A.1; D-680). The
 * package's public entry point (D-481).
 */
import process from "node:process";
import type { Platform } from "./contract.js";
import { type FilesystemIo, systemFilesystemIo as linuxFilesystemIo } from "./linux/filesystem.js";
import { linux } from "./linux/index.js";
import { macos } from "./macos/index.js";
import { windows } from "./windows/index.js";

export { placesUnder, temporaryFolder } from "./places.js";
export { folderRemoved, sealedFolderRemoved } from "./removed.js";
export { realPlace } from "./real-place.js";
export { type RoomNeeded, freeRoom, roomRefusal, roomText } from "./room.js";
export {
  type ApprovalWay,
  type ApproverPrograms,
  type BackgroundStart,
  type EarlierJuno,
  type Confines,
  type FileHolder,
  type FileIdentity,
  type FileUse,
  type FoundConfinement,
  type NamedPath,
  type OpensIn,
  PLATFORM_CONTRACT,
  PROTECTION_LEVELS,
  type Platform,
  type PlatformAccounts,
  type PlatformApproval,
  type PlatformChannels,
  type PlatformConfinement,
  type PlatformFiles,
  type PlatformLiveness,
  type PlatformPlaces,
  type PlatformProcesses,
  type PlatformPrograms,
  type PlatformSecrets,
  type PlatformService,
  type PlatformSetup,
  type ProtectionLevel,
  type SetupFile,
} from "./contract.js";
export { type PlatformProperty, type PlatformResult, runPlatformConformance } from "./conformance.js";
export { POSIX_FORM_RULE, posixFormRefusal } from "./posix.js";
export { commandText, displayLine, quoteArgument, quoted, shownName } from "./text.js";

/** Every driver, by the name Node gives the system. */
export const DRIVERS: Readonly<Partial<Record<NodeJS.Platform, Platform>>> = Object.freeze({ linux, darwin: macos, win32: windows });

export class NoDriver extends Error {
  override readonly name = "NoDriver";
}

/** THE driver of the system JUNO runs on (D-413). A system with none is refused in plain words, never run without one. */
export function platform(system: NodeJS.Platform = process.platform): Platform {
  const driver = DRIVERS[system];
  if (driver === undefined) throw new NoDriver(`JUNO does not run on this system yet (${system}): it runs on ${Object.values(DRIVERS).map((each) => each.system).join(", ")}`);
  return driver;
}

// The Linux driver's own parts that JUNO's Linux service is built from: the launcher of the separate accounts (R2), and
// the judgements of a Linux file system, whose view of the machine a test can stand in for.
export { type Led, ledTo } from "./box/links.js";
export { ownFolder } from "./box/own-folder.js";
export { BRIDGE, RELAY, boxLauncher, endBoxes } from "./box/boxed.js";
export { type AgentLaunch, type AgentLauncher, type AgentProcess, IsolationError, LaunchedProcess, agentAccountLauncher, isolationRefusal, processUids } from "./linux/agent-account.js";
export { RESERVED_VARIABLES as AGENT_RESERVED_VARIABLES, accountHome, parseConfig as parseLauncherConfig, readConfigFile as readLauncherConfig, serve as serveLauncher } from "./linux/agent-launcher.mjs";
export type { LauncherConfig } from "./linux/agent-launcher.mjs";
export { type FilesystemIo, MAX_DIRECTORIES, type Mount, caseFoldingRefusals, mountOf, parseMountinfo, readLsattr } from "./linux/filesystem.js";
/** How a file system is read to judge letter case (D-178): Linux's own ways, or the driver's judgement elsewhere (D-683). */
export const systemFilesystemIo = (lsattr?: string): FilesystemIo => (platform() === linux ? linuxFilesystemIo(lsattr) : { ...linuxFilesystemIo(lsattr), judge: platform().files.letterCaseRefusals });
export { INCOMPAT_CASEFOLD, SUPERBLOCK_OFFSET, SUPERBLOCK_SIZE, type SuperblockIo, ext4CaseFolding, splitDevice, superblockRefusals, systemSuperblockIo } from "./linux/superblock.js";
export { startTimeOfStat } from "./linux/processes.js";
export { accountInGroup } from "./linux/accounts.js";
export { makePipe } from "./linux/liveness.js";
export { BY_NAME, PROGRAM_STARTERS } from "./starting.js";
export { HeldRefused, heldWithin, heldWrite } from "./held.js";
export { partFile, partTarget } from "./part.js";
