import { HostAddress } from "../../contracts/src/index.js";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { EngineHostContext, HostedEngine } from "../../mediated/src/index.js";
import { openSubject } from "./conformance.js";
import { OpenEngine } from "./engine.js";
import { LiveProviders } from "./live.js";
import { type OpenCodeHost, openCodeHost } from "./opencode.js";
import { OPEN_PARAMETERS, OPEN_PROVIDER_CEILING, OPEN_PROVIDER_CHECK_SECONDS, OPEN_PROVIDER_OFFER_MINUTES, OPEN_PROVIDER_PARAMETERS } from "./parameters.js";
import { type ReachFetch, reachWithin } from "./reach.js";
import { ProviderStore, readPresets } from "./store.js";

/**
 * Engine `open` as the service hosts it (Phase 1 Increment 1.8; D-549, D-551): OpenCode, the program the operator
 * installed (`program`, root-owned, started as the agent account through its launcher), and the operator's providers,
 * read from his providers file. The providers file is the service's own (readable by its account alone): each provider in
 * OpenCode's own terms, its key named `{env:NAME}`, and where each named key is kept (a file of the service's). The
 * operator manages them in JUNO with /keys (`LiveProviders`, D-594). The keys are read into the engine's gateway, and
 * reach neither OpenCode nor the agent account (D-511).
 */

/** The engine's section of the operator's engines file. */
export const OpenHostSettings = z.strictObject({ program: HostAddress, providers: HostAddress });

/** Every parameter this package declares, for the registry of the service that hosts it. */
export const ENGINE_PARAMETERS = Object.freeze([...OPEN_PARAMETERS, ...OPEN_PROVIDER_PARAMETERS]);

/** The keys' folder: beside the providers file (INSTALL_LAYOUT names the same place for the installer). */
export function keysFolder(providersFile: string): string {
  return join(dirname(providersFile), "keys");
}

/** `call` and `host`: how providers are asked and OpenCode is started; the machine's own, unless a test stands in (D-002). */
export function hostEngine(context: EngineHostContext, call: ReachFetch = reachWithin(context.parameters.read(OPEN_PROVIDER_CHECK_SECONDS)), host: OpenCodeHost = openCodeHost(context.launcher)): Promise<HostedEngine> {
  const settings = OpenHostSettings.safeParse(context.settings);
  if (!settings.success) return Promise.reject(new Error(`engine open's settings take { program, providers }: ${settings.error.message}`));
  const { providers, program } = settings.data;
  const { parameters, models } = context;
  const live = new LiveProviders({
    // With no operator catalogue (`--models`), nothing can be kept, so the service is given no control below.
    store: new ProviderStore({ providers, keys: keysFolder(providers), models: models?.path ?? "" }),
    presets: readPresets(),
    call,
    ceiling: parameters.read(OPEN_PROVIDER_CEILING),
    offerMs: parameters.read(OPEN_PROVIDER_OFFER_MINUTES) * 60_000,
    now: () => Date.now(),
    changed: () => models?.changed(),
  });
  const on: HostedEngine["on"] = (kernel, journal) => new OpenEngine({
    host,
    program,
    kernel,
    journal,
    parameters,
    providers: live.providers,
    exchangeFolder: context.exchange,
    ...(context.boxes === undefined ? {} : { boxes: context.boxes }),
    environment: live.key,
    paid: live.paid,
  });
  return Promise.resolve({ engine: on(context.kernel, context.journal), on, subject: openSubject({ layers: context.layers }), ...(models === undefined ? {} : { providers: live }) });
}
