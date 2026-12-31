import { boxLauncher, platform, temporaryFolder } from "../../platform/src/index.js";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { type EffectiveParameters, type Parameter, parseJsonc } from "../../config/src/index.js";
import { Sensitivity, HostAddress } from "../../contracts/src/index.js";
import { type AgentLauncher, EngineRegistry, type PageReader, type Proving, agentAccountLauncher, runConformance } from "../../engine/src/index.js";
import { type HostIo, systemHostIo } from "../../enforcement/src/index.js";
import { type EngineBoxes, type EngineHostModule, type HookServeIo, type HostedEngine, type HostedEngines, scratchLayers } from "../../mediated/src/index.js";
import { engineBoxes, serverBox } from "./boxes.js";
import { BoxedProjectServers } from "./project-servers.js";
import { SERVICE_INTERNET_SENSITIVITY, SERVICE_RUN_MINUTES, SERVICE_RUN_TOOL_CALLS, runRequest } from "../../service/src/index.js";

/**
 * The engines the service registers (Phase 1 Increment 1.8; D-549; D-537): read from the operator's engines file, which
 * `juno install` writes (root's, beside his other files in /etc/juno). Each engine is an optional package (R1,
 * architecture §5.3): it is loaded here by name at run time, never imported, so the core builds and runs with it removed,
 * and then says so. No session starts on an engine before a passing report its conformance suite made at this start
 * (architecture §4.1); one that fails is not registered, and the service says why and starts without it.
 */

/** The engine packages the service can host, by engine name: each loaded at run time from this path. */
const ENGINE_MODULES: Readonly<Record<string, string>> = { open: "../../open/src/index.js", "claude-sdk": "../../claude-sdk/src/index.js" };

const Absolute = HostAddress;

/** The operator's engines file. */
export const EnginesFile = z.strictObject({
  schema: z.literal(1),
  /**
   * The agent account's launcher (R2, D-511): its socket, and the account's uid every engine process must run as. Not
   * named where the system's own sandbox holds the engines (level Strong; Phase 3A Increment 3A.5).
   */
  launcher: z.strictObject({ socket: Absolute, account: z.int().positive() }).optional(),
  /**
   * Phase 2 Increment 2.4 (P2-R4): the tool servers' account's launcher, its uid, and the programs it lists that a local
   * tool server may be run with. Without it (an install from before 2.4) no local tool server starts, and JUNO says so.
   */
  servers: z.strictObject({ socket: Absolute, account: z.int().positive(), programs: z.strictObject({ node: Absolute.optional(), python3: Absolute.optional() }) }).optional(),
  /** The service's exchange folder for the engines' channels (D-511). */
  exchange: Absolute,
  /** Where the conformance worlds' scratch journals are made at each start (default: the system's temporary folder). */
  scratch: Absolute.optional(),
  /** Each engine to register, by name, with its own section (the engine's package reads it). */
  engines: z.record(z.string(), z.unknown()),
});
export type EnginesFile = z.output<typeof EnginesFile>;

/** Reads the engines file; a file that does not read is refused with its field (fail closed). */
export function readEnginesFile(path: string): EnginesFile {
  const read = parseJsonc(readFileSync(path, "utf8"));
  if (!read.ok) throw new Error(`the engines file ${path} does not read: ${read.reason}`);
  const parsed = EnginesFile.safeParse(read.value);
  if (!parsed.success) throw new Error(`the engines file ${path} is refused: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "(top)"}: ${issue.message}`).join("; ")}`);
  for (const name of Object.keys(parsed.data.engines)) if (!Object.hasOwn(ENGINE_MODULES, name)) throw new Error(`the engines file ${path} names an engine JUNO does not host: ${JSON.stringify(name)} (it hosts ${Object.keys(ENGINE_MODULES).join(", ")})`);
  return parsed.data;
}

/** Loads an engine package by name; null when this copy of JUNO does not have it (it was removed, R1). */
export async function loadEngineModule(name: string): Promise<EngineHostModule | null> {
  const path = ENGINE_MODULES[name];
  if (path === undefined) return null;
  try {
    return (await import(path)) as EngineHostModule;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND") return null;
    throw error;
  }
}

/** The page reader's module (D-798): an optional package like an engine's, loaded by name, never imported. */
type ReaderModule = {
  readonly READER_PARAMETERS: readonly Parameter[];
  hostReader(options: { readonly launcher: AgentLauncher; readonly boxes: EngineBoxes | undefined; readonly parameters: EffectiveParameters }): PageReader | null;
};
const READER_MODULE = "../../reader/src/index.js";

/** Null when this copy of JUNO does not have the page reader (it was removed). */
export async function loadReaderModule(): Promise<ReaderModule | null> {
  try {
    return (await import(READER_MODULE)) as ReaderModule;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND") return null;
    throw error;
  }
}

/** What the hosting program gives `juno hook serve`: the engines' parameters, and the engines themselves at its start. */
export type EngineHosting = { readonly parameters: readonly Parameter[]; readonly engines: NonNullable<HookServeIo["engines"]> };

/**
 * The engines of the engines file at `path`, for the service: their packages are loaded now (their parameters join the
 * service's registry); at the service's start each engine is built on the service's kernel, journal and parameters, its
 * conformance suite runs on scratch journals, and it is registered with the report. `host`: the host the scratch
 * journals are checked on (the real one; a test's when a test hosts).
 */
export async function engineHosting(path: string, options: { readonly host?: HostIo; readonly modules?: (name: string) => Promise<EngineHostModule | null> } = {}): Promise<EngineHosting> {
  const file = readEnginesFile(path);
  const load = options.modules ?? loadEngineModule;
  const loaded: { readonly name: string; readonly module: EngineHostModule | null }[] = [];
  for (const name of Object.keys(file.engines).sort()) loaded.push({ name, module: await load(name) });
  const readerModule = await loadReaderModule();
  return {
    parameters: [...loaded.flatMap(({ module }) => module?.ENGINE_PARAMETERS ?? []), ...(readerModule?.READER_PARAMETERS ?? [])],
    engines: async (layer, parameters, kernel, _file, folders, { by: protection, read }, models): Promise<HostedEngines> => {
      const registry = new EngineRegistry();
      const notes: string[] = [];
      const on = new Map<string, HostedEngine["on"]>();
      let providers: HostedEngines["providers"];
      const proofs: { readonly name: string; readonly proven: Proving["proven"] }[] = [];
      /** Runs every listed engine's proof, all at once, and says which did not pass. */
      const prove = async (said: (note: string) => void): Promise<void> => {
        await Promise.all(
          proofs.map(async ({ name, proven }) => {
            const judged = await proven();
            if (!judged.registered) said(`engine ${name} is not registered: ${judged.refusals.join("; ")} (architecture §4.1)`);
          }),
        );
      };
      const boxes = protection.start === null ? null : engineBoxes(file.exchange, parameters, protection, read);
      const launcher = boxes !== null ? boxLauncher(protection, platform().accounts.self.acting) : file.launcher === undefined ? null : agentAccountLauncher(file.launcher);
      const layers = scratchLayers({ folder: file.scratch ?? temporaryFolder(), host: options.host ?? systemHostIo() });
      const reader = readerModule === null || launcher === null ? null : readerModule.hostReader({ launcher, boxes: boxes ?? undefined, parameters });
      // What cannot run here is said at the start, and again to the model that asks for it; web reading goes on.
      if (reader !== null && reader.unavailable !== null) notes.push(`JUNO's page reader does not run here: ${reader.unavailable}. Web reading goes on as before (D-798).`);
      for (const { name, module } of loaded) {
        if (module === null) {
          notes.push(`engine ${name} is not registered: its package is not part of this copy of JUNO (D-549)`);
          continue;
        }
        try {
          // At Medium the accounts' launcher starts it; an installation that names none starts nothing.
          if (launcher === null) throw new Error("the engines file names no launcher for the accounts of this installation, so JUNO does not start it");
          const hosted = await module.hostEngine({ settings: file.engines[name], kernel, journal: layer, parameters, launcher, exchange: file.exchange, layers, ...(boxes === null ? {} : { boxes }), ...(models === undefined ? {} : { models }), ...(reader === null ? {} : { reader }) });
          // Listed now, proven beside the service's start (D-786): no session starts on it before its report is in. The
          // registry checks the report is for the engine of the same name, version and contract the subject built.
          const proof = registry.prove(hosted.engine, () => runConformance(hosted.subject));
          proofs.push({ name, proven: proof.proven });
          on.set(name, (kernel, journal) => proof.gate(hosted.on(kernel, journal)));
          providers ??= hosted.providers;
        } catch (error: unknown) {
          notes.push(`engine ${name} is not registered: ${error instanceof Error ? error.message : String(error)} (D-549)`);
        }
      }
      const values = { minutes: parameters.read(SERVICE_RUN_MINUTES), toolCalls: parameters.read(SERVICE_RUN_TOOL_CALLS), internet: Sensitivity.parse(parameters.read(SERVICE_INTERNET_SENSITIVITY)) };
      return { registry, notes, on, prove, ...(providers === undefined ? {} : { providers }), ...(boxes === null || launcher === null || protection.level === "basic" ? {} : { servers: new BoxedProjectServers({ launcher, box: (cwd, files) => serverBox(file.exchange, parameters, protection, cwd, files), parameters }) }), settings: (_engine, run) => runRequest(run.protection, run.project, run.session, folders, values, run.tools, run.heard), exchange: file.exchange };
    },
  };
}
