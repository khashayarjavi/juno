/**
 * THE platform contract (layer L0; spec/architecture.md §5.6, P9; Phase 3A Increment 3A.1; D-680): everything that
 * differs between operating systems, behind one versioned interface with one driver per system. No other package names an
 * operating system, a system path, a service manager, an account or a container program
 * (`test/lint/platform-names.test.ts`). `conformance.ts` is what every driver must pass.
 *
 * A driver answers from the system it runs on, or says it cannot: it never guesses, and a caller treats "cannot tell" as
 * a refusal. Nothing here decides what an AI may do: that is the kernel's (P4), at every protection level.
 */
import type { Stats } from "node:fs";
import type { Server, Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { AgentLaunch, AgentProcess } from "./linux/agent-account.js";

export const PLATFORM_CONTRACT = 1;

/** How strongly an AI's program is held (architecture §5.6): the system's sandbox; a separate low account; the kernel alone. */
export const PROTECTION_LEVELS = ["strong", "medium", "basic"] as const;
export type ProtectionLevel = (typeof PROTECTION_LEVELS)[number];

/**
 * What a file is opened for. Never through a link at the end of its path, in any use.
 *   read           it must be there
 *   read-at-once   as `read`, and never waiting for another program (a pipe put in a file's place must not hang JUNO)
 *   change         read and written where it is; it must be there
 *   add            written at its end; made when missing
 *   replace        emptied, then written; made when missing
 *   make           made new; refused when anything is there
 */
export type FileUse = "read" | "read-at-once" | "change" | "add" | "replace" | "make";

/** A file or folder as the system itself knows it, whatever it is called now. `ino` is a whole number a script can hold exactly. */
export type FileIdentity = { readonly dev: number; readonly ino: number };

/** Who a file belongs to and what others may do with it, in Linux's terms: 0 is the administrator's own; the last nine bits of `mode` are its owner's, group's and everyone's. */
export type FileHolder = { readonly uid: number; readonly mode: number };

export type NamedPath = { readonly what: string; readonly path: string };

/** Safe file operations: no link followed, held folders, letter case, and a sign that ends with its holder. */
export interface PlatformFiles {
  /** Where the absolute path `path` starts: `/`, or a drive. */
  top(path: string): string;
  /** The system's file that is always empty: what a program is given in place of a settings file it must not find. */
  readonly nothing: string;
  /** Whether two spellings of a name, of another letter case, may be one file here. */
  readonly folds: boolean;
  /** Whether a file keeps the mark that it is a program (its execute bit): where it does not, nobody can read or change the mark. */
  readonly programMark: boolean;
  /** Opens `path` for `use`; the descriptor. A link at its end is refused with ELOOP. `mode` counts when a file is made. */
  open(path: string, use: FileUse, mode?: number): number;
  /** Why `path` is not an absolute path in this system's own plain form, the only one JUNO judges (D-173); null when it is. */
  refusal(path: string): string | null;
  /**
   * Why `text`, a word of a command or of a tool's input that may name a path, could mean another file than it says
   * (D-173); null when it cannot. `formRule` is the rule, as JUNO tells it with the reason.
   */
  formRefusal(text: string): string | null;
  readonly formRule: string;
  /** The names that lead from the top to `path`, which `refusal` accepts. */
  names(path: string): readonly string[];
  /** The way from `folder` to `path`, its names joined by `/`: empty for the folder itself; null when it is not in it. Both as `refusal` accepts them. */
  within(path: string, folder: string): string | null;
  /** Who holds the file at `path`, whose facts the system gave as `facts`. */
  holder(path: string, facts: FileHolder): FileHolder;
  /** Whether this program could write to it. */
  writable(path: string): boolean;
  /** Opens a folder, never through a link at its end; the descriptor. `closeFolder` lets go of it. */
  openFolder(path: string): number;
  closeFolder(folder: number): void;
  /** Where a system holds a folder by something in it, `name` is what holds it from now on: every other entry can be replaced. */
  holdBy(folder: number, name: string): void;
  /** The path of an entry of a folder held open, or of the folder itself: it stays that folder, whatever is renamed. */
  held(folder: number, name?: string): string;
  /** The system's own names for what a program holds open, as Node's permission rules write them: what `held` answers lies in one of them, or below the folder's own name. */
  readonly heldPaths: readonly string[];
  /** `text` with every path of a held folder in it replaced by the folder's own name (D-243, D-247). */
  withNames(text: string): string;
  /** Gives what lies at `from` the name `to`, in place of a file there, in one step. Where another program can stand in the way for a moment (a virus scanner on Windows), it is tried again for a short time. */
  replace(from: string, to: string): void;
  /** Runs `step`, and again for a short time while the system says that another program stands in the way, as `replace` does; its last error then. */
  patiently<T>(step: () => T): T;
  /** The programs that have the file at `path` open, by the names their makers gave them, where the system tells (D-767); empty when it names none. */
  whoHolds(path: string): Promise<readonly string[]>;
  /** Flushes a folder's own entries to the disk, so a file made, renamed or removed in it survives a power loss. */
  syncFolder(path: string): void;
  /**
   * Why a name JUNO judged in these folders could open another file, for its letter case; empty when none can (D-178,
   * D-683). `tree: false` judges each folder alone (D-237).
   */
  letterCaseRefusals(paths: readonly NamedPath[], options?: { readonly tree?: boolean }): Promise<string[]>;
  /** Why letter case could be folded later on the file systems holding these paths; empty when it never can (D-242). */
  fixedLetterCaseRefusals(paths: readonly NamedPath[], rerun?: readonly string[]): string[];
}

/**
 * A sign one program holds for as long as it lives, that any other can look for (D-270): the system ends it with its
 * holder, however the holder ended.
 */
export interface PlatformLiveness {
  /** Makes the sign's file `name` in `folder` (`shown`: the folder's own path) when it is missing; why it could not, or null. */
  make(folder: string, shown: string, name: string): Promise<string | null>;
  /** Holds the sign; null when there is none to hold. Closing the descriptor lets go. */
  hold(folder: string, name: string): { readonly fd: number; readonly pipe: FileIdentity } | null;
  /** Whether a living program holds this very sign; null when the system cannot tell. */
  held(folder: string, name: string, recorded: FileIdentity): boolean | null;
}

/**
 * How one of JUNO's programs reaches another on the same machine: a file in a folder of JUNO's, which only those who may
 * read it can use. On Linux and macOS it is a Unix socket itself.
 */
export interface PlatformChannels {
  /** Listens there, then gives `mode` (and `group`) to the file. */
  listen(server: Server, path: string, mode: number, group?: number): Promise<void>;
  connect(path: string): Socket;
  /** What another's program, which knows no JUNO, connects to: the name Node takes as `socketPath`. */
  address(path: string): string;
  /** Whether what stands there is such a file. */
  is(facts: Stats): boolean;
  /** Whether `error`, from `connect`, says that the file is there and nobody listens any more. */
  left(error: Error): boolean;
  /** How long its path may be, in bytes; null: as long as any. */
  readonly longest: number | null;
}

/** Who is running, said by the system: what a lock's record is judged by (D-069, D-243). Null: it cannot tell. */
export interface PlatformProcesses {
  readonly pid: number;
  /** The environment of a program that is told nothing: only what the system itself needs to start one. */
  bareEnvironment(): Readonly<Record<string, string>>;
  /** This machine, and this copy of the system on it. */
  hostId(): string | null;
  /** The machine's current start: another value after every restart. */
  bootId(): string | null;
  /** Within which a process number names one process. Null where `startTime` cannot tell two of them apart: only the sign of life counts there. */
  pidNamespace(): string | null;
  /** Whether the machine numbers all its processes in one row, so that a number nobody has is proof that its process has ended. */
  readonly oneNumbering: boolean;
  isRunning(pid: number): boolean | null;
  /** When a process started, in the system's own count since the machine's start; null where only another program could say. */
  startTime(pid: number): number | null;
  /** Every account a process holds; null when it is gone. */
  accountsOf(pid: number): readonly number[] | null;
}

/** The system's accounts, by number. -1: the system has no such number. */
export interface PlatformAccounts {
  /** The account this program was started as, the one it acts as now, and its group. */
  readonly self: { readonly started: number; readonly acting: number; readonly group: number; readonly actingGroup: number };
  /** Whether an install gives JUNO an account of its own beside the operator's here; otherwise it runs as the operator. */
  readonly separate: boolean;
  /** An account's name; words that say its number when it has none. */
  nameOf(account: number): string;
  /** Whether the account called `name` is in `group`, as a member or by its own first group. */
  inGroup(name: string, group: number): boolean;
  /** The system's own lists, as text: what `juno hook check` judges. Null when one cannot be read. */
  lists(): { readonly accounts: string | null; readonly groups: string | null };
}

/** Programs of the system JUNO starts itself, by their full paths: never found through a search path (CLAUDE.md §2 rule 8). */
export interface PlatformPrograms {
  readonly git: string;
  /** What git is given in place of a settings file, or of a folder of hooks, it must not find. */
  readonly gitNothing: string;
  readonly ssh: string;
  /** Prints the SHA-256 of the files named: a program of the sealed container's Linux, on every system. */
  readonly hash: string;
  /** Lists a folder: the container's too. */
  readonly list: string;
  /** Prints a file. */
  readonly print: string;
  /** The container program, for who wants one (P3A-R4): found through the search path. */
  readonly containers: string;
  /** The search path JUNO's own programs get, and nothing else of the caller's. */
  readonly searchPath: string;
  /**
   * Where the program a trust level calls `name` is on this machine, `written` being where the level says it is; null when
   * it is nowhere. On the system the levels are written for, it is where they say.
   */
  find(name: string, written: string): string | null;
  /** npm's own program, which JUNO's Node.js runs (a project's own web server is one of its scripts); null when it is not there. */
  npm(): string | null;
  /**
   * The shell an AI's program runs its commands with here, where it is not the one the strict reader's words are named
   * after (§2.3.2): its name, how a judged program and its words are written for it (null: not exactly), and the program
   * itself. Null: it is that one.
   */
  readonly commandShell: { readonly name: string; readonly program: string; readonly write: (program: string, argv: readonly string[]) => string | null; /** A text he approved word for word (D-764), which this shell itself reads. */ readonly asWritten: (text: string) => string; /** The arguments of `program` with which it runs a text `write` or `asWritten` made, and ends as that ended. */ readonly run: (text: string) => readonly string[] } | null;
}

/** How JUNO's own service is run, and what the operator types about it. Argument vectors; JUNO never runs these strings. */
export interface PlatformService {
  /** The service's name with the system's service manager. */
  readonly unit: string;
  command(verb: "start" | "stop" | "restart" | "status"): readonly string[];
  /** The last lines of what it said. */
  logCommand(): readonly string[];
  /** `argv` as the machine's administrator (D-249). */
  asAdministrator(argv: readonly string[]): readonly string[];
  /** Lists running programs whose command line matches; prints nothing when none does. */
  findPrograms(pattern: string): readonly string[];
  /** `argv` in a session of its own, where neither a closed window nor Ctrl+C reaches it: how JUNO's service goes on (D-731). */
  background(argv: readonly string[]): BackgroundStart;
  /** Removes exactly these files. */
  removeFiles(paths: readonly string[]): readonly string[];
}

/** What holds an AI's program on this system today, in the words JUNO shows. */
export interface PlatformConfinement {
  readonly level: ProtectionLevel;
  /** What holds it, in plain words. */
  readonly how: string;
  /**
   * Why a started process may not serve an engine; null when it may. `account`: the one it must run as. A driver judges
   * the process itself, never what a caller says of it (R2, D-511).
   */
  refusal(pid: number, account: number): string | null;
  /**
   * The strongest level this machine really gives now: tried with a program that attacks a decoy, never assumed. `parts`
   * is the folder of the programs JUNO brings for it; `scratch`, a folder of JUNO's own to try it in.
   */
  find(parts: string, scratch: string): Promise<FoundConfinement>;
}

/** What a confined program may use, and nothing else of this machine beside what the system's own programs are made of. */
export interface Confines {
  /** Its home and its temporary folder: its own, made for it. */
  readonly home: string;
  /** Folders it may read and change. */
  readonly write: readonly string[];
  /** Folders and files it may only read, its own program's among them. */
  readonly read: readonly string[];
  /** Files in those folders it may not read, change, move or reach by another name. */
  readonly refuse: readonly string[];
  /**
   * Files and folders in those it may change that it may read and never change, make, move or remove, whether they are
   * there or not: what the operator's own programs run outside the box, such as `.git/config` (B-557).
   */
  readonly keep: readonly string[];
  /** JUNO's end of a connection to its one address, `JUNO_ADDRESS` in the program's words and environment; null: it has none. */
  readonly address: (() => Duplex) | null;
  /** Variables each program there gets, unless it is started with its own of that name. */
  readonly variables?: Readonly<Record<string, string>>;
}

export interface FoundConfinement {
  readonly level: ProtectionLevel;
  readonly how: string;
  /** Why it is no stronger, for the operator; null at the strongest. */
  readonly why: string | null;
  /** Starts a program so held; at Basic it starts it held by nothing (D-760); null where the accounts' launchers start it (Medium). */
  readonly start: ((launch: AgentLaunch, confines: Confines) => AgentProcess) | null;
  /** Looks at the folder programs are about to start in, and at what in it is closed or kept, where this machine has more than one way to hold them (D-773). */
  readonly ready?: (cwd: string, closed: readonly string[]) => Promise<void>;
}

/** Where a secret is kept so that only the user's own programs under JUNO read it. */
export interface PlatformSecrets {
  /** In plain words, for the operator. */
  readonly how: string;
  /** Keeps `text` at `path`, made new and never over another; flushed to the disk before it returns. */
  keep(path: string, text: string): void;
}

/**
 * A way the operator approves (D-584): `key` is what JUNO Setup writes after a key it makes for it, null for none. Every
 * system names every way: a trust anchor or a journal may come from another computer, and must read the same here.
 */
export type ApprovalWay<Id extends string = string> = { readonly id: Id; readonly key: string | null; readonly words: string };
export interface PlatformApproval {
  readonly ways: readonly ApprovalWay[];
}

/** A file JUNO Setup writes outside JUNO's own folders, or to start JUNO: what it says, or the file it is a copy of. */
export type SetupFile = { readonly path: string; readonly mode: number } & ({ readonly text: string } | { readonly from: string });

/** What opens when the person opens JUNO: its window, or the terminal app on a system that cannot show the window. */
export type OpensIn = "window" | "terminal";

/** What JUNO Setup needs to know of the system it sets JUNO up on, for one person (Phase 3A Increment 3A.7; D-733). */
export interface PlatformSetup {
  /** What the download for this machine is called. */
  readonly target: string;
  /** This kind of machine as npm names it: its system and its processor. */
  readonly npm: readonly [string, string];
  /** Why JUNO does not run on this version of the system, in one sentence (P3A-R1); null when it does. */
  refusal(): string | null;
  /** What the person must know before anything is installed, one paragraph each. */
  readonly before: readonly string[];
  /**
   * What an administrator does once, so that this machine holds an AI's program at Strong (D-682), in plain words and as
   * argument vectors; null when nothing JUNO knows of would change it. Asked only of a machine that gave less.
   */
  administrator(at: PlatformPlaces): { readonly says: string; readonly steps: readonly (readonly string[])[] } | null;
  /** Where the JUNO in `code` has the program of its window, which opens JUNO when it is started alone. A copy of JUNO without the app has none there. */
  window(code: string): string;
  /** The files that start JUNO, and that put it among the person's programs. */
  files(at: PlatformPlaces, opens: OpensIn): readonly SetupFile[];
  /** Every file and folder outside JUNO's own folder that `files` may have written, whatever opened then. */
  outside(at: PlatformPlaces): readonly string[];
  /** The program that puts JUNO in the system's menu, or takes it out; null where `files` do it all. `instead`: the files where it does not run. */
  menu(at: PlatformPlaces, opens: OpensIn): { readonly add: readonly string[]; readonly remove: readonly string[]; readonly instead: readonly SetupFile[] } | null;
  /** The program that makes and uses an approval key the system itself holds; null where the system has none (D-732). */
  approver(at: PlatformPlaces): ApproverPrograms | null;
  /** Takes a `.tar.gz` apart into a folder that is there, with the system's own program. */
  unpack(archive: string, folder: string): readonly string[];
  /**
   * The program that says which proxy this system is set to for `url`, and how its words are read: its whole address,
   * or null for none. A machine without the program has no such setting.
   */
  proxy(url: string): { readonly argv: readonly string[]; read(stdout: string): string | null };
  /** The JUNO this one takes the place of, installed another way on this computer (3A.7 item 5; D-736); null when there never was one. */
  earlier(at: PlatformPlaces): EarlierJuno | null;
  /** How the person opens JUNO from now on, in plain words. */
  readonly opens: Readonly<Record<OpensIn, string>>;
}

/** `through` null: `argv` becomes the program itself. Else `argv` ends once it has started it, and prints its number. */
export type BackgroundStart = { readonly argv: readonly string[]; readonly through: "starter" | null };

/** How what an earlier installation holds is reached. A program with an `input` is given that file's text on its standard input. */
export type EarlierJuno = {
  /** Where it is, as the person knows it. */
  readonly where: string;
  /** Its own list of the folders its projects came from: `{ [project]: { windows } }`. */
  readonly projects: string;
  /** Starts its service, and waits until it answers. */
  readonly start: readonly string[];
  /** Prints all it holds as one JSON object. */
  readonly read: { readonly argv: readonly string[]; readonly input: string };
  /** Sends its commits in a project back to the folder the project came from; prints `{ status, text }`. */
  sendBack(project: string): readonly string[];
  /** Writes its journal and anchors into the archive `file`. */
  journal(file: string): readonly string[];
  /** Takes it away; prints `{ left }`, the places that stayed. */
  readonly remove: { readonly argv: readonly string[]; readonly input: string };
  /** Takes away what it set up on this system beside itself. */
  readonly forget: readonly string[];
};

export type ApproverPrograms = {
  /** Prints the key as one JSON object `{ method, line }`, made when it is missing; `setting` is approval.method. */
  key(setting: string): readonly string[];
  /** Signs what `request`, a file, holds; prints the signature. Exit 11: the person did not allow it. */
  sign(method: string, request: string): readonly string[];
  /** Removes the keys. */
  readonly forget: readonly string[];
};

/** Where an installed JUNO keeps each thing (D-552). */
export type PlatformPlaces = { readonly [Place in keyof typeof import("./linux/places.js").INSTALL_LAYOUT]: string };

export interface Platform {
  readonly contract: typeof PLATFORM_CONTRACT;
  /** The system's name, as the operator reads it. */
  readonly system: string;
  readonly files: PlatformFiles;
  readonly liveness: PlatformLiveness;
  readonly channels: PlatformChannels;
  readonly processes: PlatformProcesses;
  readonly accounts: PlatformAccounts;
  readonly programs: PlatformPrograms;
  readonly service: PlatformService;
  readonly confinement: PlatformConfinement;
  readonly secrets: PlatformSecrets;
  readonly approval: PlatformApproval;
  readonly setup: PlatformSetup;
  readonly places: PlatformPlaces;
}
