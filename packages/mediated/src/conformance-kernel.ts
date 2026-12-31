import { platform, temporaryFolder } from "../../platform/src/index.js";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { KernelDecision, TraceEvent } from "../../engine/src/index.js";
import { CheckpointStore, GrantStore, HostPathResolver, HostReadView, SealedWorkspace, type SealedLauncher, type SessionLayer, type TrustAnchor, journalledCall } from "../../enforcement/src/index.js";
import type { EngineBoxes } from "./engine-host.js";
import type { HostedCalls } from "./hosted-calls.js";
import { systemFilesystemIo } from "./filesystem.js";
import { MediatedSessions, PathMap, type SessionRequest } from "./session.js";

/**
 * The kernel an engine's conformance world runs on (Phase 1 Increment 1.8; D-549): mode C's judgement of calls in the
 * tool table's terms (`MediatedSessions`), on a fresh scratch journal, with a workspace holding one project folder. The
 * engines' conformance subjects (`packages/open`, `packages/claude-sdk`) build their worlds on it, in CI and when the
 * service registers its engines at start (architecture §4.1: an engine is registered only with a passing report).
 *
 * The scratch journal is opened by whoever hosts the suite, through the shared start-up check (`ScratchLayers`): the
 * hook service's own start (`hook-serve.ts`, the registered entry), or a test. It holds nothing of the operator's: its
 * own trust anchor and journal key, made for the world and forgotten with it.
 *
 * What the suite reads comes from outside the engine: the kernel's judgements from its own journal, read by THE replay's
 * call rule (`journalledCall`), and the tool's runs from the scripted program, which the world records.
 */

/** The principal the scratch worlds' grants and requests name; nothing of the operator's is in a scratch world. */
export const CONFORMANCE_PRINCIPAL = "conformance";

/** The scratch worlds' clock: fixed, so a world's grants are valid for its whole life whatever the real time. */
export const CONFORMANCE_T0 = new Date("2026-12-13T09:00:00.000Z");

/** The marker a scripted call carries (engine/src/conformance.ts `ScriptedCall.marker`). */
export const CONFORMANCE_MARKER = /conformance-marker-\d+/;

/** One scratch journal opened through the shared start-up check, with its own trust anchor and a way to sign for it. */
export type ScratchLayer = {
  /** The world's folder: the workspace and the journal are in it; removed by `close`. */
  readonly dir: string;
  /** The workspace the layer was opened with (mounted at /work); holds `project`. */
  readonly work: string;
  readonly layer: SessionLayer;
  /** The world's own trust anchor; `sign` signs with its private half, which never leaves the world. */
  readonly anchor: TrustAnchor;
  sign<T extends Readonly<Record<string, unknown>>>(grant: T): T & { readonly signature: string };
  /** The world's checkpoint store, when it was asked for (the install's smoke check, D-553); otherwise null. */
  readonly checkpoints: string | null;
  /** Stops the layer and removes the world's folder. */
  close(): void;
};

/**
 * Opens a scratch layer. `agentReadable`: the engine's process runs as the agent account (through its launcher), so the
 * world's folders must be ones that account may enter, as the operator's projects are.
 */
export type ScratchLayers = (options: { readonly agentReadable: boolean; readonly clock: () => Date; readonly checkpoints?: boolean }) => Promise<ScratchLayer>;

/**
 * Makes a scratch world's folders (`<dir>/work/project` with `notes.txt`), as both openers do: the folders the agent
 * account may enter when `agentReadable`.
 */
export function scratchFolders(dir: string, agentReadable: boolean): { readonly work: string; readonly project: string } {
  const work = join(dir, "work");
  const project = join(work, "project");
  mkdirSync(project, { recursive: true });
  if (agentReadable) for (const [folder, mode] of [[dir, 0o711], [work, 0o711], [project, 0o755]] as const) chmodSync(folder, mode);
  writeFileSync(join(project, "notes.txt"), "notes\n");
  return { work, project };
}

/** THE reading of the kernel's record a conformance world traces (D-413): a judged call, a rejection, or an unjudged park. */
export function traceDecision(entry: Parameters<typeof journalledCall>[0], body: Record<string, unknown>): KernelDecision | null {
  const judgement = journalledCall(entry, body);
  if (judgement?.kind === "call") return judgement.outcome === "proceed" ? "allow" : judgement.outcome === "park" ? "park" : "deny";
  if (judgement?.kind === "rejection") return "deny";
  if (judgement?.kind === "park" && !judgement.judged) return "park";
  return null;
}

export class ConformanceKernel {
  readonly kernel: MediatedSessions;
  readonly layer: SessionLayer;
  /** The world's folder (removed when it closes): a world may keep its own state in it. */
  readonly dir: string;
  /** The project folder on the host: the session's working folder. */
  readonly project: string;
  readonly #scratch: ScratchLayer;
  readonly #grants: GrantStore;
  readonly #trace: TraceEvent[] = [];
  readonly #unobserve: () => void;

  /** Whether the session's project is reversible (the world has a checkpoint store, D-553). */
  readonly #reversible: boolean;

  private constructor(scratch: ScratchLayer, project: string, markers: ReadonlyMap<string, string>, sealed: SealedLauncher | null, hosted: HostedCalls | undefined) {
    this.#scratch = scratch;
    this.layer = scratch.layer;
    this.dir = scratch.dir;
    this.project = project;
    this.#grants = new GrantStore(scratch.anchor);
    const work = scratch.work;
    this.#reversible = sealed !== null && scratch.checkpoints !== null;
    const checkpoints = sealed !== null && scratch.checkpoints !== null ? { checkpoints: { workspace: new SealedWorkspace(work, sealed), store: new CheckpointStore(scratch.checkpoints) } } : {};
    this.kernel = new MediatedSessions({ layer: scratch.layer, grants: this.#grants, paths: new PathMap(work), resolver: new HostPathResolver(work), view: new HostReadView(work), filesystem: systemFilesystemIo(), clock: () => CONFORMANCE_T0, ...checkpoints, ...(hosted === undefined ? {} : { hosted }) });
    // The kernel's own record: every judgement THE replay's call rule reads in the session's journal, as it is written.
    this.#unobserve = scratch.layer.observeEntries((entry, bytes) => {
      const text = new TextDecoder().decode(bytes);
      const body = JSON.parse(text) as Record<string, unknown>;
      const decision = traceDecision(entry, body);
      const marker = CONFORMANCE_MARKER.exec(text)?.[0] ?? (typeof body["tool_use_id"] === "string" ? (markers.get(body["tool_use_id"]) ?? null) : null);
      if (decision !== null) this.#trace.push({ kind: "judged", marker, decision });
    });
  }

  /**
   * A world's kernel: a scratch layer from `layers`, the session's grant (the session's tool when `granted`, reads only
   * otherwise, so its call parks), and the trace. `markers`: each scripted call's id and marker.
   */
  static async open(layers: ScratchLayers, options: { readonly granted: boolean; readonly agentReadable: boolean; readonly markers: ReadonlyMap<string, string>; readonly capabilities?: readonly string[]; /** Web addresses the grant names, as an operator's approval does. */ readonly addresses?: readonly string[]; readonly sealed?: SealedLauncher; readonly hosted?: HostedCalls }): Promise<ConformanceKernel> {
    // The install's smoke check (D-553): its own capabilities, and its project checkpointed in the sealed context, so
    // the session's edit can be undone.
    const sealed = options.sealed ?? null;
    const scratch = await layers({ agentReadable: options.agentReadable, clock: () => CONFORMANCE_T0, checkpoints: sealed !== null });
    const kernel = new ConformanceKernel(scratch, join(scratch.work, "project"), options.markers, sealed, options.hosted);
    kernel.#grants.add(kernel.#grant("grant-conformance-session", options.capabilities ?? (options.granted ? ["cc.read", "cc.bash.read"] : ["cc.read"]), options.addresses));
    return kernel;
  }

  /** The operator's mode C request for the world's session, less its id (the engine gives the session's). */
  sessionRequest(): Omit<SessionRequest, "session_id"> {
    return {
      principal: CONFORMANCE_PRINCIPAL,
      attendance: "gated",
      ttl: 3_600_000,
      grants: ["grant-conformance-session"],
      budget: { tool_calls: 50, wall_clock_ms: 3_600_000 },
      unmetered_accepted: true,
      provider_clearance: "internal",
      sources: [{ id: "project", selector: { kind: "path", prefix: "/work/project" }, data_class: { sensitivity: "internal", integrity: "untrusted" } }],
      name_map: [{ name: "cat", program: platform().programs.print, side_effect: "read" }],
      ...(this.#reversible ? { reversible_workspaces: ["/work/project"] } : {}),
    };
  }

  /** Writes a file into the project folder (a real program's run reads it back). */
  writeProjectFile(name: string, text: string): void {
    if (name.includes("/")) throw new Error(`a project file is named without a folder, not ${JSON.stringify(name)}`);
    writeFileSync(join(this.project, name), text);
  }

  /** The tool's own witness: the call with this marker ran. */
  executed(marker: string): void {
    this.#trace.push({ kind: "executed", marker });
  }

  trace(): readonly TraceEvent[] {
    return [...this.#trace];
  }

  /** The operator signs a grant for the session's tool while it is parked; the resume brings it in (D-494). */
  grant(): Readonly<Record<string, unknown>> {
    this.#grants.add(this.#grant("grant-conformance", ["cc.bash.read"]));
    return { grants: ["grant-conformance"] };
  }

  close(): void {
    this.#unobserve();
    this.kernel.close();
    this.#scratch.close();
  }

  #grant(id: string, capabilities: readonly string[], addresses: readonly string[] = []): Record<string, unknown> {
    return this.#scratch.sign({
      id,
      principal: CONFORMANCE_PRINCIPAL,
      capability_selector: { capabilities: [...capabilities] },
      resource_scope: [{ kind: "path", prefix: "/work/project" }],
      data_class_bounds: { max_sensitivity: "secret", min_integrity: "untrusted" },
      ...(addresses.length === 0 ? {} : { enumerated_targets: addresses.map((value) => ({ field: "url", value })) }),
      issuance: "preissued",
      issued_by: CONFORMANCE_PRINCIPAL,
      issued_at: new Date(CONFORMANCE_T0.getTime() - 60_000).toISOString(),
      expires_at: new Date(CONFORMANCE_T0.getTime() + 86_400_000).toISOString(),
      max_invocations: 100,
      attenuation_parent: null,
      revoked_at: null,
    });
  }
}

/** Boxes for a stand-in launcher that starts nothing: a folder of its own, and what it would be told (3A.5). */
export const standInBoxes: EngineBoxes = (cwd, kept) => {
  const home = kept ?? mkdtempSync(join(temporaryFolder(), "juno-no-box-"));
  return Promise.resolve({ home, confines: ({ read, write = [], keep, address }) => ({ home, write: [cwd, ...write], read, refuse: [], keep, address }), renewed: () => Promise.resolve(null), remove: () => (kept === undefined ? rmSync(home, { recursive: true, force: true }) : undefined) });
};
