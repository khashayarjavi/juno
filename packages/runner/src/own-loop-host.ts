import type { HostedOwnLoop } from "../../mediated/src/console-service.js";
import type { CapabilityRegistry } from "../../registry/src/index.js";
import type { Runner } from "./runner.js";

/**
 * D-454 (operator ruling): JUNO's own loop, hosted by the hook service on the service's own journal. The console asks
 * the runner for what it holds (its presentation, its Override and its steer are the runner's own decisions, D-413); the
 * decision queue reads its parks from the shared journal, with the side effects the runner's registry declares; and the
 * estate's recovery runs once each local day, at the first tick of the day (§9.1 step 4, D-448).
 */
export function hostOwnLoop(runner: Runner, registry: CapabilityRegistry, options: { readonly utcOffsetMinutes: number }): HostedOwnLoop {
  let lastDay: string | null = null;
  const dayOf = (now: number): string => new Date(now + options.utcOffsetMinutes * 60_000).toISOString().slice(0, 10);
  return {
    console: {
      // A record the runner holds is one of its own tasks (admitted by it, rebuilt from the journal if need be, D-367).
      holds: (record) => {
        try {
          return runner.task(record) !== undefined;
        } catch {
          return false;
        }
      },
      present: (record, parkSeq) => runner.presentPark(record, parkSeq),
      override: (surfaces, surfaceId, request) => runner.override(surfaces, surfaceId, request),
      steer: (surfaces, surfaceId, request) => runner.steer(surfaces, surfaceId, request),
    },
    sideEffect: (capability) => registry.capability(capability)?.side_effect ?? null,
    tick: async (now) => {
      const day = dayOf(now);
      if (day === lastDay) return;
      lastDay = day;
      await runner.recoverEstate();
    },
    close: () => runner.close(),
  };
}
