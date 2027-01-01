import { dirname, join } from "node:path";
import process from "node:process";
import { z } from "zod";
import { HostAddress } from "../../contracts/src/index.js";
import { type EngineHostContext, type HostedEngine, runMachineProgram, systemProxy } from "../../mediated/src/index.js";
import type { Ways } from "./ask.js";
import { LiveProviders } from "./live.js";
import { loopSubject } from "./loop-conformance.js";
import { LoopEngine } from "./loop.js";
import { LOOP_PARAMETERS, OPEN_OUTPUT_TOLD_TOKENS, OPEN_PICTURE_MODELS, OPEN_PROVIDER_CEILING, OPEN_PROVIDER_CHECK_SECONDS, OPEN_PROVIDER_OFFER_MINUTES, OPEN_PROVIDER_PARAMETERS, OPEN_PROVIDER_TRIAL_SECONDS } from "./parameters.js";
import { type ReachFetch, reachWithin } from "./reach.js";
import { type Send, machineSend } from "./send.js";
import { tryModel } from "./trial.js";
import { ProviderStore, readPresets } from "./store.js";

/**
 * Engine `open` as the service hosts it (D-549, D-551; Phase 3A Increment 3A.9, D-757): JUNO's own agent loop, in the
 * service's own process, on the operator's providers. The providers file is the service's own (readable by its account
 * alone): each provider with its address and its key named `{env:NAME}`, and where each named key is kept (a file of the
 * service's). The operator manages them in JUNO with /keys (`LiveProviders`, D-594). A key is read into the loop's own
 * questions to its provider, and reaches no program and no box.
 */

/** The engine's section of the operator's engines file. `program`: what an engines file from before 3A.9 also names; nothing is started from it. */
export const OpenHostSettings = z.strictObject({ program: HostAddress.optional(), providers: HostAddress });

/** Every parameter this package declares, for the registry of the service that hosts it. */
export const ENGINE_PARAMETERS = Object.freeze([...LOOP_PARAMETERS, ...OPEN_PROVIDER_PARAMETERS]);

/** The keys' folder: beside the providers file (INSTALL_LAYOUT names the same place for the installer). */
export function keysFolder(providersFile: string): string {
  return join(dirname(providersFile), "keys");
}

/** Where the engine keeps its conversations: beside the providers file, in the service's own folder, which outlives a restart. */
export function conversationsFolder(providersFile: string): string {
  return join(dirname(providersFile), "conversations");
}

/** `call` and `send`: how providers are asked for their models and for answers; the machine's own, unless a test stands in (D-002). */
export function hostEngine(context: EngineHostContext, call: ReachFetch = reachWithin(context.parameters.read(OPEN_PROVIDER_CHECK_SECONDS)), send?: Send): Promise<HostedEngine> {
  const settings = OpenHostSettings.safeParse(context.settings);
  if (!settings.success) return Promise.reject(new Error(`engine open's settings take { providers }: ${settings.error.message}`));
  const { providers } = settings.data;
  const { parameters, models } = context;
  const ways: Ways = { proxy: (url) => systemProxy(url, runMachineProgram), last: new Map(), log: (line) => void process.stdout.write(`${line}\n`) };
  const live = new LiveProviders({
    // With no operator catalogue (`--models`), nothing can be kept, so the service is given no control below.
    store: new ProviderStore({ providers, keys: keysFolder(providers), models: models?.path ?? "" }),
    presets: readPresets(),
    call,
    trial: (to) => tryModel(to, { send: send ?? machineSend, seconds: parameters.read(OPEN_PROVIDER_TRIAL_SECONDS), outputTold: parameters.read(OPEN_OUTPUT_TOLD_TOKENS), ways }),
    ceiling: parameters.read(OPEN_PROVIDER_CEILING),
    offerMs: parameters.read(OPEN_PROVIDER_OFFER_MINUTES) * 60_000,
    now: () => Date.now(),
    pictureModels: parameters.read(OPEN_PICTURE_MODELS),
    changed: () => models?.changed(),
  });
  const on: HostedEngine["on"] = (kernel, journal) => new LoopEngine({
    kernel,
    journal,
    parameters,
    providers: live.providers,
    key: live.key,
    limited: live.limited,
    paid: live.paid,
    context: live.context,
    sees: live.sees,
    launcher: context.launcher,
    ...(context.boxes === undefined ? {} : { boxes: context.boxes }),
    ...(context.reader === undefined ? {} : { reader: context.reader }),
    conversations: conversationsFolder(providers),
    ...(send === undefined ? {} : { send }),
    ways,
  });
  return Promise.resolve({ engine: on(context.kernel, context.journal), on, subject: loopSubject({ layers: context.layers }), ...(models === undefined ? {} : { providers: live }) });
}
