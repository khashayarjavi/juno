import type { Duplex, Readable, Writable } from "node:stream";
import type { EffectiveParameters, Parameter } from "../../config/src/index.js";
import type { AgentLauncher, ConformanceSubject, Engine, PageReader } from "../../engine/src/index.js";
import type { SessionLayer } from "../../enforcement/src/index.js";
import type { Confines } from "../../platform/src/index.js";
import type { ProviderControl } from "../../service/src/index.js";
import type { ScratchLayers } from "./conformance-kernel.js";
import type { MediatedSessions } from "./session.js";

/**
 * How the service hosts an engine package (Phase 1 Increment 1.8; D-549): the `provide` extension point of an engine
 * (architecture §5.4). An engine package is optional (R1, architecture §5.3), so the service loads it by name at run time
 * and finds these two exports; it never imports one.
 */

/** The operating system's own sandbox for one engine program at work in one project (level Strong; Phase 3A Increment 3A.5). */
export type EngineBox = {
  /** A folder of the box's own, its programs' home. */
  readonly home: string;
  /** What the box may use: the project, its own folder, `own.read` and `own.write`; `own.keep` it reads and never changes. */
  confines(own: { readonly read: readonly string[]; readonly write?: readonly string[]; readonly keep: readonly string[]; readonly address: () => Duplex }): Confines;
  /** The same folder in a box made anew, where what a box here may read is no longer what this one may; else null. */
  renewed(): Promise<EngineBox | null>;
  /** Removes the folder, once nothing of the box is alive. */
  remove(): void;
};

/** Makes the box of a program that works in the project at `cwd`. `home`: the folder it keeps from run to run; else a new one. */
export type EngineBoxes = (cwd: string, home?: string) => Promise<EngineBox>;

/** What the service gives an engine package to build its engine with. */
export type EngineHostContext = {
  /** The engine's own section of the operator's engines file, as written; the package checks it and refuses another shape. */
  readonly settings: unknown;
  /** The service's kernel (mode C's judgement): every tool call of every session is handed to it (architecture §4.1). */
  readonly kernel: MediatedSessions;
  /** The service's journal (its layer), which the engine reads its sessions' decisions and parks from. */
  readonly journal: SessionLayer;
  /** The service's effective parameters (its registry holds the engine's own). */
  readonly parameters: EffectiveParameters;
  /** The agent account's launcher: every process of the engine runs as that account (R2, D-511). */
  readonly launcher: AgentLauncher;
  /** The service's exchange folder for the engines' channels (D-511). */
  readonly exchange: string;
  /** Where the launcher starts each program in a box of the system's own (`launcher.boxed`): how one is made. */
  readonly boxes?: EngineBoxes;
  /** JUNO's page reader (D-798), where this copy of JUNO has it and it is on: every engine offers it to its model. */
  readonly reader?: PageReader;
  /** Opens the scratch journals the engine's conformance worlds run on (D-549). */
  readonly layers: ScratchLayers;
  /** The operator's model catalogue file, when the service has one: `changed` has the service read it again (D-594). */
  readonly models?: ModelsFile;
};

export type ModelsFile = { readonly path: string; readonly changed: () => void };

/** An engine ready to register: the engine the service runs sessions on, and the conformance subject that proves it. */
export type HostedEngine = {
  readonly engine: Engine;
  /** The same engine on another kernel and journal: a scratch world's, for the real task (D-667). */
  readonly on: (kernel: MediatedSessions, journal: SessionLayer) => Engine;
  readonly subject: ConformanceSubject;
  /** The operator's providers and their keys, when the engine has them (D-594). */
  readonly providers?: ProviderControl;
};

/** What an engine package exports for the service. */
export type EngineHostModule = {
  readonly ENGINE_PARAMETERS: readonly Parameter[];
  readonly hostEngine: (context: EngineHostContext) => Promise<HostedEngine>;
  /** The program's own sign-in, held as the engine holds the program; none: its models need none. Answers its exit code. */
  readonly signIn?: (context: SignInContext) => Promise<number>;
  /** Whether the program is signed in, asked of itself, held the same way. */
  readonly signedIn?: (context: Omit<SignInContext, "input" | "output">) => Promise<boolean>;
};

/** What an engine package signs its program in with. The person answers it at `input`; JUNO reads and keeps nothing of it. */
export type SignInContext = Pick<EngineHostContext, "settings" | "parameters" | "launcher"> & { readonly input: Readable; readonly output: Writable };
