import { type Sensitivity, maxSensitivity } from "../../contracts/src/index.js";
import { type Restriction, strictest } from "../../enforcement/src/index.js";
import { canonicalJson } from "../../journal/src/index.js";
import type { ExtensionControl } from "./extensions.js";
import { SERVICE_PLUGINS_MAX_FAILURES, SERVICE_PLUGINS_SENSITIVITY } from "./parameters.js";
import { type LoadedPlugin, type PluginAnswers, type PluginConnection, type PluginPoint, type PluginQuestions, RESTRICT_POINT } from "./plugins.js";
import type { ServiceNote } from "./records.js";

/** A tool call as the kernel asks about it, before it judges it. */
export type JudgedCall = { readonly tool: string; readonly input: Readonly<Record<string, unknown>>; readonly sensitivity: Sensitivity };
/** The bounds in force now: the most sensitive session a plugin is asked in, and the failures in a row that turn one off. */
export type PluginLimits = { readonly sensitivity: Sensitivity; readonly maxFailures: number };
type PluginNote = Extract<ServiceNote, { type: "service_plugin" | "service_plugin_words" }>;
/** A tool's result, for the plugins that say how it is shown. */
export type Shown = { readonly tool: string; readonly failed: boolean; readonly result: unknown; readonly sensitivity: Sensitivity };
type Addition = { readonly plugin: string; readonly title: string; readonly text: string };

type Run = {
  readonly project: string;
  /** How sensitive what the run was given of earlier work may be; the kernel counts each run from nothing. */
  readonly given: Sensitivity;
  readonly write: (note: PluginNote) => void;
  readonly connections: Map<string, { readonly hash: string; readonly connection: PluginConnection }>;
  /** What the plugins add to the model's instructions, as last asked. */
  additions: readonly Addition[];
  /** The calls plugins hold now, and the ones the operator let through once. */
  readonly held: Map<string, string>;
  readonly released: Set<string>;
  /** The plugins whose other points are skipped until the run ends, by name and hash (the plugins of one system share a hash), and the ones told of once. */
  readonly muted: Set<string>;
  readonly withheld: Set<string>;
  /** The connections JUNO closed itself, since their plugin is not on any more: a question cut off so is no failure of it. */
  readonly closed: Set<PluginConnection>;
};

/** The words that turn a plugin off, in every message that names one. */
const TURN_OFF = "To turn it off: /extensions in the JUNO app";

/** One plugin at one version: the plugins of one system share its hash. */
const runKey = ({ name, hash }: Pick<LoadedPlugin, "name" | "hash">): string => canonicalJson([name, hash]);
const callKey = ({ tool, input }: Pick<JudgedCall, "tool" | "input">): string => canonicalJson([tool, input]);
/** Whether what a run read, with what it was given of earlier work, may be sent to a plugin; not known: no. */
const within = ({ given }: Run, sensitivity: Sensitivity | null, most: Sensitivity): boolean => sensitivity !== null && maxSensitivity(maxSensitivity(sensitivity, given), most) === most;

/**
 * The plugins of each engine run (Phase 2 Increment 2.5 items 2 to 5): started on their first use, for one run only, and
 * stopped with it. Which plugins are on, and their order, is asked of the packages anew each time.
 *
 * What a failure means (item 4) is decided here, once: at `tool.call.before` it denies the call; at any other point the
 * plugin is skipped, and after `maxFailures` in a row at that point it is turned off in the project. A plugin that also
 * checks calls is never turned off by a failure, since that would lift its check: its other points are skipped instead.
 */
export class PluginRuns {
  readonly #extensions: ExtensionControl;
  readonly #limits: () => PluginLimits;
  readonly #runs = new Map<string, Run>();
  /** Failures in a row, by project, plugin version and point; asks that failed for one and the same reason count once. */
  readonly #failures = new Map<string, { count: number; last: unknown }>();

  constructor(options: { readonly extensions: ExtensionControl; readonly limits: () => PluginLimits }) {
    this.#extensions = options.extensions;
    this.#limits = options.limits;
  }

  open(run: string, { project, given, write }: Pick<Run, "project" | "given" | "write">): void {
    this.#runs.set(run, { project, given, write, connections: new Map(), additions: [], held: new Map(), released: new Set(), muted: new Set(), withheld: new Set(), closed: new Set() });
  }

  /**
   * What the plugins say of a call (item 2, `restrict`): all are asked at once, and THE combining function's strictest
   * answer stands. Null when none is on. `mayTell`: whether the model may be given a plugin's own words.
   */
  async before(run: string, call: JudgedCall, mayTell: boolean): Promise<Restriction | null> {
    const opened = this.#runs.get(run);
    if (opened === undefined) return { outcome: "reject", plugin: "", says: "that session's run is over, so JUNO asks its plugins nothing and lets no call of it run" };
    const answers = await Promise.all(this.#at(opened, RESTRICT_POINT).map((plugin) => this.#judged(run, opened, plugin, call, mayTell)));
    const said = strictest(answers);
    // He let this very call through, once: a hold no longer stands in its way, and a denial still does. The once is spent
    // by the call's next pass, held or not, so it never lifts a later hold.
    const once = said?.outcome !== "reject" && opened.released.delete(callKey(call));
    if (said?.outcome === "park" && once) return { ...said, outcome: "proceed" };
    return said;
  }

  async #judged(run: string, opened: Run, plugin: LoadedPlugin, { tool, input, sensitivity }: JudgedCall, mayTell: boolean): Promise<Restriction> {
    const { name, title } = plugin;
    const denied = (why: string): Restriction => ({ outcome: "reject", plugin: name, says: `the plugin ${title} (${name}) checks calls here, and ${why}, so the call is denied. ${TURN_OFF}` });
    const { sensitivity: most } = this.#limits();
    if (!within(opened, sensitivity, most)) return denied(`this session has read data more sensitive than a plugin may be sent (${most}, the parameter ${SERVICE_PLUGINS_SENSITIVITY.id})`);
    const answer = await this.#ask(run, opened, plugin, RESTRICT_POINT, { tool, input });
    if (answer === null) return denied("it failed (why is in the session's history)");
    const { decision, why } = answer;
    const because = why === "" || !mayTell ? "" : `: ${why}`;
    if (decision === "pass") return { outcome: "proceed", plugin: name, says: "" };
    return decision === "hold" ? { outcome: "park", plugin: name, says: `the plugin ${title} (${name}) holds it for you${because}` } : { outcome: "reject", plugin: name, says: `the plugin ${title} (${name}) denies it${because}. ${TURN_OFF}` };
  }

  /** The kernel parked a call because a plugin holds it. */
  held(run: string, call: Pick<JudgedCall, "tool" | "input">, says: string): void {
    this.#runs.get(run)?.held.set(callKey(call), says);
  }

  /** What holds a run's calls now, in plain words, or null. */
  holds(run: string): string | null {
    const says = [...(this.#runs.get(run)?.held.values() ?? [])];
    return says.length === 0 ? null : `${[...new Set(says)].join("; ")}. Resuming lets this one call through once, if the model makes it again and no plugin denies it. ${TURN_OFF}`;
  }

  /** The operator resumed the park: the calls that were held may go through, each once; or, declined (`through` false), stay held. */
  release(run: string, through = true): void {
    const opened = this.#runs.get(run);
    if (opened === undefined) return;
    if (through) for (const key of opened.held.keys()) opened.released.add(key);
    opened.held.clear();
  }

  /** Whether any plugin adds to the model's instructions in this run. */
  adds(run: string): boolean {
    const opened = this.#runs.get(run);
    return opened !== undefined && (opened.additions.length > 0 || this.#at(opened, "prompt.system").length > 0);
  }

  /** Asks the plugins what they add to `text`, JUNO's own instructions, which stay as they are (item 2, `transform`). */
  async prompt(run: string, text: string, sensitivity: Sensitivity | null, mayTell: boolean): Promise<void> {
    const opened = this.#runs.get(run);
    if (opened === undefined) return;
    const plugins = mayTell ? this.#tellable(opened, "prompt.system", sensitivity) : [];
    const before = opened.additions;
    const added = await Promise.all(plugins.map(async (plugin) => ({ plugin, answer: await this.#ask(run, opened, plugin, "prompt.system", { text }) })));
    opened.additions = added.flatMap(({ plugin, answer }) => (answer === null || answer.add.trim() === "" ? [] : [{ plugin: plugin.name, title: plugin.title, text: answer.add.trim() }]));
    for (const { plugin, answer } of added) {
      const now = answer?.add.trim() ?? "";
      if (now !== "" && !before.some((had) => had.plugin === plugin.name && had.text === now)) this.#words(run, opened, plugin, "prompt.system", null, now);
    }
  }

  additions(run: string): readonly Addition[] {
    return this.#runs.get(run)?.additions ?? [];
  }

  /** Tells the plugins that observe a session's events of one; nothing waits for them (item 2, `observe`). */
  event(run: string, event: Readonly<Record<string, unknown>>, sensitivity: Sensitivity | null): void {
    const opened = this.#runs.get(run);
    if (opened === undefined) return;
    for (const plugin of this.#tellable(opened, "session.events", sensitivity)) void this.#unwaited(this.#ask(run, opened, plugin, "session.events", { event }));
  }

  /**
   * Asks how a tool's result is shown (item 2, `transform`), one plugin after another. What they show is written beside
   * the result; the result, in the journal and with the model, stays as it was.
   */
  result(run: string, asked: Shown): Promise<void> {
    return this.#unwaited(this.#result(run, asked));
  }

  async #result(run: string, { tool, failed, result, sensitivity }: Shown): Promise<void> {
    const opened = this.#runs.get(run);
    if (opened === undefined) return;
    const shown: { readonly plugin: LoadedPlugin; readonly text: string }[] = [];
    for (const plugin of this.#tellable(opened, "tool.result.display", sensitivity)) {
      const answer: PluginAnswers["tool.result.display"] | null = await this.#ask(run, opened, plugin, "tool.result.display", { tool, failed, result, shown: shown.at(-1)?.text ?? null });
      if (answer?.show != null) shown.push({ plugin, text: answer.show });
    }
    const last = shown.at(-1);
    if (last !== undefined) this.#words(run, opened, last.plugin, "tool.result.display", tool, last.text);
  }

  /** Work nothing waits for: a note that cannot be journalled must not end the service; the session's own next entry fails for the same reason, and is told. */
  async #unwaited(work: Promise<unknown>): Promise<void> {
    await work.catch(() => undefined);
  }

  close(run: string): void {
    const opened = this.#runs.get(run);
    this.#runs.delete(run);
    for (const { connection } of opened?.connections.values() ?? []) connection.close();
  }

  /** Stops, in every run, each plugin that is not on in its project any more, or not at that version (D-696). */
  stopOff(): void {
    for (const opened of this.#runs.values()) this.#on(opened);
  }

  closeAll(): void {
    for (const run of [...this.#runs.keys()]) this.close(run);
  }

  /** The plugins on in the run's project now, in their order; the process of one that is not on any more is stopped. */
  #on(opened: Run): readonly LoadedPlugin[] {
    const plugins = this.#extensions.plugins(opened.project);
    for (const [name, { hash, connection }] of opened.connections) {
      if (plugins.some((plugin) => plugin.name === name && plugin.hash === hash)) continue;
      opened.connections.delete(name);
      opened.closed.add(connection);
      connection.close();
    }
    return plugins;
  }

  /** The plugins on at a point now, in their order. */
  #at(opened: Run, point: PluginPoint): readonly LoadedPlugin[] {
    return this.#on(opened).filter(({ points, name, hash }) => points.includes(point) && (point === RESTRICT_POINT || !opened.muted.has(runKey({ name, hash }))));
  }

  /** The plugins at a point that may be sent this session's data; one that may not is skipped, which is said once. */
  #tellable(opened: Run, point: PluginPoint, sensitivity: Sensitivity | null): readonly LoadedPlugin[] {
    const { sensitivity: most } = this.#limits();
    const plugins = this.#at(opened, point).filter(({ broken }) => broken === null);
    if (within(opened, sensitivity, most)) return plugins;
    for (const plugin of plugins) {
      if (sensitivity === null || opened.withheld.has(runKey(plugin))) continue;
      opened.withheld.add(runKey(plugin));
      this.#note(opened, plugin, point, "withheld", `this session has read data more sensitive than a plugin may be sent (${most}, the parameter ${SERVICE_PLUGINS_SENSITIVITY.id})`);
    }
    return [];
  }

  /** One question to one plugin, or null when it failed; the failure is journalled, and counted. */
  async #ask<P extends PluginPoint>(run: string, opened: Run, plugin: LoadedPlugin, point: P, data: PluginQuestions[P]): Promise<PluginAnswers[P] | null> {
    const key = canonicalJson([opened.project, plugin.name, plugin.hash, point]);
    let connection: PluginConnection | null = null;
    try {
      if (plugin.broken !== null) throw new Error(plugin.broken);
      connection = this.#connection(run, opened, plugin);
      const answer = await connection.ask(point, data);
      this.#failures.delete(key);
      return answer;
    } catch (error: unknown) {
      // Its next use starts it again.
      if (connection !== null && opened.connections.get(plugin.name)?.connection === connection) opened.connections.delete(plugin.name);
      connection?.close();
      if (connection !== null && opened.closed.has(connection) && point !== RESTRICT_POINT) return null;
      if (this.#runs.get(run) === opened) await this.#failed(opened, plugin, point, key, error);
      return null;
    }
  }

  #connection(run: string, opened: Run, plugin: LoadedPlugin): PluginConnection {
    const had = opened.connections.get(plugin.name);
    if (had?.hash === plugin.hash) return had.connection;
    had?.connection.close();
    const connection = this.#extensions.connectPlugin(plugin, {
      project: opened.project,
      // It broke the contract while nothing was asked of it: journalled, and its process is gone.
      broke: (why) => {
        if (opened.connections.get(plugin.name)?.connection === connection) opened.connections.delete(plugin.name);
        if (this.#runs.get(run) === opened) void this.#unwaited((async () => this.#note(opened, plugin, null, "failed", why))());
      },
    });
    opened.connections.set(plugin.name, { hash: plugin.hash, connection });
    return connection;
  }

  async #failed(opened: Run, plugin: LoadedPlugin, point: PluginPoint, key: string, error: unknown): Promise<void> {
    const counted = this.#failures.get(key) ?? { count: 0, last: null };
    if (counted.last === error) return;
    const why = error instanceof Error ? error.message : String(error);
    this.#failures.set(key, { count: counted.count + 1, last: error });
    this.#note(opened, plugin, point, "failed", why);
    const { maxFailures } = this.#limits();
    if (point === RESTRICT_POINT || counted.count + 1 < maxFailures || opened.muted.has(runKey(plugin))) return;
    opened.muted.add(runKey(plugin));
    const often = `it failed ${String(maxFailures)} times in a row (the parameter ${SERVICE_PLUGINS_MAX_FAILURES.id}); the last time: ${why}`;
    if (plugin.points.includes(RESTRICT_POINT)) return this.#note(opened, plugin, point, "skipped", `${often}. It also checks calls, so JUNO keeps it on for that. ${TURN_OFF}`);
    try {
      // Only this version: one he accepted meanwhile is other code, and may check calls.
      const off = await this.#extensions.disableFailing(plugin.name, plugin.hash, opened.project, often);
      this.#failures.delete(key);
      if (!off) return;
      opened.muted.delete(runKey(plugin));
      this.#note(opened, plugin, point, "turned_off", `${often}. Turn it on again: /extensions in the JUNO app`);
    } catch (refused: unknown) {
      this.#note(opened, plugin, point, "skipped", `${often}; it could not be turned off: ${refused instanceof Error ? refused.message : String(refused)}`);
    }
  }

  #note(opened: Run, { name, version, hash }: LoadedPlugin, point: PluginPoint | null, outcome: Extract<PluginNote, { type: "service_plugin" }>["outcome"], why: string): void {
    opened.write({ type: "service_plugin", plugin: name, version, hash, point, outcome, why });
  }

  #words(run: string, opened: Run, { name, version, hash }: LoadedPlugin, point: "prompt.system" | "tool.result.display", tool: string | null, text: string): void {
    if (this.#runs.get(run) === opened) opened.write({ type: "service_plugin_words", plugin: name, version, hash, point, tool, text });
  }
}
