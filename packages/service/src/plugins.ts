import { z } from "zod";
import type { LoadedPackage } from "./extensions.js";
import { ServerDefinition } from "./tools.js";

/**
 * Plugins as the service knows them (Phase 2 Increment 2.5; architecture §5.4): third-party code that JUNO asks at the
 * points it declares, and that has no other way in. What each point takes and answers is typed here, so an answer can
 * hold nothing else: no argument, grant, budget, parameter or label. The optional package `packages/extensions` starts
 * a plugin and speaks to it (`PluginConnection`); `PluginRuns` decides when it is asked and what a failure means.
 */

/** THE points a plugin may be asked at in this version of the contract. */
export const PLUGIN_POINTS = ["session.events", "prompt.system", "tool.result.display", "tool.call.before"] as const;
export type PluginPoint = (typeof PLUGIN_POINTS)[number];

/** The point whose plugins are asked before a tool call runs: the only one whose failure denies a call. */
export const RESTRICT_POINT = "tool.call.before" satisfies PluginPoint;

/** What a plugin package runs, as its `plugin.jsonc` says: a program of its own files, as a local tool server's. */
export const PluginDefinition = z.strictObject({ network: ServerDefinition.options[0].shape.network, run: ServerDefinition.options[0].shape.run });
export type PluginDefinition = z.output<typeof PluginDefinition>;

/** What each point sends a plugin. */
export type PluginQuestions = {
  readonly "session.events": { readonly event: Readonly<Record<string, unknown>> };
  /** `text`: JUNO's own standing instructions to the model, to add to. */
  readonly "prompt.system": { readonly text: string };
  /** `shown`: what a plugin before it shows for the result, or null. */
  readonly "tool.result.display": { readonly tool: string; readonly failed: boolean; readonly result: unknown; readonly shown: string | null };
  readonly "tool.call.before": { readonly tool: string; readonly input: Readonly<Record<string, unknown>> };
};

/** What each point may answer: these fields and no other. An answer with anything else breaks the contract. */
export const PLUGIN_ANSWERS = {
  "session.events": z.strictObject({}),
  "prompt.system": z.strictObject({ add: z.string() }),
  "tool.result.display": z.strictObject({ show: z.string().nullable() }),
  "tool.call.before": z.strictObject({ decision: z.enum(["pass", "hold", "deny"]), why: z.string().max(500).default("") }),
} as const satisfies Record<PluginPoint, z.ZodType>;
export type PluginAnswers = { readonly [P in PluginPoint]: z.output<(typeof PLUGIN_ANSWERS)[P]> };

/**
 * A plugin on in a project now. `broken`: why it cannot be asked (its stored content changed, or it holds no program),
 * or null; a broken one is still here, because a plugin that checks calls must fail closed.
 */
export type LoadedPlugin = LoadedPackage & { readonly plugin: PluginDefinition | null; readonly points: readonly PluginPoint[]; readonly broken: string | null };

/** One plugin's process for one engine run. A failed question rejects with the reason, and ends the process. */
export interface PluginConnection {
  ask<P extends PluginPoint>(point: P, data: PluginQuestions[P]): Promise<PluginAnswers[P]>;
  close(): void;
}
