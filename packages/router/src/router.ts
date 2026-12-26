import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { type EffectiveParameters, parseJsonc } from "../../config/src/index.js";
import { Sensitivity, compareSensitivity } from "../../contracts/src/index.js";
import { CLAUDE_SDK_UNATTENDED_ALLOWED, ROUTER_FALLBACK_POLICY, ROUTER_UNLISTED_CEILING, ROUTER_UNLISTED_CONTEXT } from "./parameters.js";

/**
 * The router v1 (layer L3; spec/architecture.md §6; Phase 1 Increment 1.6 item 3; D-539, D-540): it applies the
 * operator's choice of engine and model, refuses a model whose data-class ceiling is below the session's data (spec
 * §10), enforces R3 (D-508), and falls back only by the configured policy. One function decides whether a model may
 * serve a session (`modelRefusal`) and one decides the route (`route`) (D-413); the service journals every route.
 */

/** The shipped model catalogue. */
export const SHIPPED_MODELS = fileURLToPath(new URL("../models/models.jsonc", import.meta.url));

/** The model catalogue file format's version. */
export const MODELS_SCHEMA_VERSION = 1;

/** The engine R3 binds (D-508): it draws on the operator's plan, so only a session he attends may use it. */
export const ATTENDED_ONLY_ENGINE = "claude-sdk";

/** An engine and one of its models: what the operator chooses, and what a route chooses. */
export type ModelChoice = { readonly engine: string; readonly model: string };

const ENGINE = /^[a-z][a-z0-9-]{0,31}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/;

/** THE reading of a catalogue key, `<engine>/<model>` (an engine's name holds no `/`), or null. */
export function choiceOf(key: string): ModelChoice | null {
  const slash = key.indexOf("/");
  if (slash <= 0) return null;
  const choice = { engine: key.slice(0, slash), model: key.slice(slash + 1) };
  return ENGINE.test(choice.engine) && MODEL.test(choice.model) ? choice : null;
}

/** THE key of a choice in the catalogue. */
export function keyOf(choice: ModelChoice): string {
  return `${choice.engine}/${choice.model}`;
}

const Key = z.string().refine((key) => choiceOf(key) !== null, "a model is named <engine>/<model>");
const Entry = z.strictObject({ says: z.string().min(1).max(1_000), ceiling: Sensitivity, fallback: z.array(Key).max(16).default([]), context: z.number().int().min(1).max(100_000_000).optional() });
const ModelsFile = z.strictObject({ $schema: z.string().optional(), schema: z.literal(MODELS_SCHEMA_VERSION), models: z.record(Key, Entry) });

/** One model profile of the catalogue (architecture §6: a model, its data-class ceiling, and where it may fall back to). */
export type ModelProfile = { readonly key: string; readonly says: string; readonly ceiling: Sensitivity; readonly fallback: readonly string[]; /** How many tokens it takes in one request, when known. */ readonly context?: number };

/** The model catalogue, by key. */
export type ModelCatalogue = ReadonlyMap<string, ModelProfile>;

export class ModelCatalogueError extends Error {
  override readonly name = "ModelCatalogueError";
}

/**
 * THE reading of the model catalogue (D-413): the shipped file, then each operator file over it (an entry of the same key
 * replaced whole). Refuses, with the file and the field, anything it cannot read (fail closed).
 */
export function readModelCatalogue(files: readonly { readonly source: string; readonly text: string }[]): ModelCatalogue {
  const catalogue = new Map<string, ModelProfile>();
  for (const { source, text } of files) {
    const read = parseJsonc(text);
    if (!read.ok) throw new ModelCatalogueError(`${source}: ${read.reason}`);
    const parsed = ModelsFile.safeParse(read.value);
    if (!parsed.success) throw new ModelCatalogueError(`${source}: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "(file)"}: ${issue.message}`).join("; ")}`);
    for (const [key, entry] of Object.entries(parsed.data.models)) {
      if (entry.fallback.includes(key)) throw new ModelCatalogueError(`${source}: models.${key}.fallback: a model cannot fall back to itself`);
      catalogue.set(key, { key, says: entry.says, ceiling: entry.ceiling, fallback: [...entry.fallback], ...(entry.context === undefined ? {} : { context: entry.context }) });
    }
  }
  return catalogue;
}

/** Reads the shipped catalogue and the operator's files, from disk. */
export function loadModelCatalogue(operatorFiles: readonly string[] = []): ModelCatalogue {
  return readModelCatalogue([SHIPPED_MODELS, ...operatorFiles].map((path) => ({ source: path, text: readFileSync(path, "utf8") })));
}

/** THE data-class ceiling of a model (spec §10): its catalogue entry's, else the operator's ceiling for unlisted models. */
export function ceilingOf(choice: ModelChoice, catalogue: ModelCatalogue, parameters: EffectiveParameters): Sensitivity {
  return catalogue.get(keyOf(choice))?.ceiling ?? Sensitivity.parse(parameters.read(ROUTER_UNLISTED_CEILING));
}

/** THE context size of a model, in tokens (D-413; Phase 2 Increment 2.6): its catalogue entry's, else the operator's figure for a model with none. */
export function contextOf(choice: ModelChoice, catalogue: ModelCatalogue, parameters: EffectiveParameters): number {
  return catalogue.get(keyOf(choice))?.context ?? parameters.read(ROUTER_UNLISTED_CONTEXT);
}

/** What the router needs to judge a model for one session. */
export type RouteContext = {
  /** The models a registered engine offers (its `describe().models`), or null when no engine has the name. */
  readonly offered: (engine: string) => readonly string[] | null;
  readonly catalogue: ModelCatalogue;
  /** The session's effective parameters (the router's own are operator-layer). */
  readonly parameters: EffectiveParameters;
  /** Whether the operator attends the session (R3). */
  readonly attended: boolean;
  /** The most sensitive data the session may hold: its project's grant's (spec §3.2 `data_class_bounds`). */
  readonly sensitivity: Sensitivity;
};

/**
 * THE rule whether a model may serve a session (D-413), or null when it may: the plain reason when it may not. In order:
 * the engine is registered; it offers the model; R3 (an unattended session never runs on `claude-sdk` unless the
 * operator allows it); the model's ceiling is not below the session's data.
 */
export function modelRefusal(choice: ModelChoice, context: RouteContext): string | null {
  const offered = context.offered(choice.engine);
  if (offered === null) return `no engine named ${choice.engine} is registered`;
  if (!offered.includes(choice.model)) return `engine ${choice.engine} has no model ${choice.model} (it has ${offered.join(", ") || "none"})`;
  if (choice.engine === ATTENDED_ONLY_ENGINE && !context.attended && !context.parameters.read(CLAUDE_SDK_UNATTENDED_ALLOWED)) return `engine ${ATTENDED_ONLY_ENGINE} is for sessions the operator attends, and this one is unattended (R3; ${CLAUDE_SDK_UNATTENDED_ALLOWED.id} is false)`;
  const ceiling = ceilingOf(choice, context.catalogue, context.parameters);
  if (compareSensitivity(ceiling, context.sensitivity) < 0) return `the model may receive data up to ${ceiling}, and this session's project admits ${context.sensitivity} data, or its conversation holds some (spec §10)`;
  return null;
}

/** A routing decision, as the service journals it (architecture §6: "every routing decision is journalled"). */
export type Route = {
  readonly asked: ModelChoice;
  /** The model the session runs on, or null when the router refused every candidate. */
  readonly chosen: ModelChoice | null;
  /** Whether the chosen model is a fallback, not the one asked for. */
  readonly fallback: boolean;
  readonly policy: "never" | "listed";
  readonly attended: boolean;
  readonly sensitivity: Sensitivity;
  /** The chosen model's ceiling, when one was chosen. */
  readonly ceiling: Sensitivity | null;
  /** Every candidate refused, in the order tried, with why. */
  readonly refusals: readonly (ModelChoice & { readonly reason: string })[];
};

/**
 * THE route of a session (D-413; plan item 3): the asked model when it may serve the session; else, only when the
 * operator's policy is `listed`, the first of the catalogue's fallbacks for it that may; else none. A fallback is never
 * silent: the route says it is one, and the service journals it.
 */
export function route(asked: ModelChoice, context: RouteContext): Route {
  const policy = context.parameters.read(ROUTER_FALLBACK_POLICY) === "listed" ? "listed" : "never";
  const fallbacks = policy === "listed" ? (context.catalogue.get(keyOf(asked))?.fallback ?? []).map(choiceOf).filter((choice): choice is ModelChoice => choice !== null) : [];
  const refusals: (ModelChoice & { reason: string })[] = [];
  for (const [index, candidate] of [asked, ...fallbacks].entries()) {
    const reason = modelRefusal(candidate, context);
    if (reason === null) return { asked, chosen: candidate, fallback: index > 0, policy, attended: context.attended, sensitivity: context.sensitivity, ceiling: ceilingOf(candidate, context.catalogue, context.parameters), refusals };
    refusals.push({ ...candidate, reason });
  }
  return { asked, chosen: null, fallback: false, policy, attended: context.attended, sensitivity: context.sensitivity, ceiling: null, refusals };
}

/** A refused route in plain words: each candidate and why. */
export function routeRefusalText(refused: Route): string {
  return refused.refusals.map((refusal) => `${keyOf(refusal)}: ${refusal.reason}`).join("; ");
}
