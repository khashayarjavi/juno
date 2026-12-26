import { commandText, junoProgramText, serviceCommand } from "../../journal/src/index.js";
import { keyOf } from "../../router/src/index.js";
import { type ProviderPaths, ProviderStore, keyRefusal, readPresets } from "./store.js";

/**
 * `juno provider` (Phase 1 Increment 1.8 item 4; D-551), for support: the operator manages his keys in JUNO itself, with
 * /keys (D-594), through the same `ProviderStore`. It adds a free provider's key for engine open, run as
 * the service's account (juno-runner), never the agent account.
 *
 *   juno provider add <name> --model <id> [--model <id> ...] --ceiling public|internal
 *       reads the key (typed or pasted, not shown) and keeps it in a file of its own, readable by the service's account
 *       alone, in the providers folder (mode 0700); names it in the providers file as `{env:JUNO_PROVIDER_<NAME>_KEY}`,
 *       which the engine reads in JUNO's own process (D-511, D-757): the key reaches no box and no agent account; and
 *       lists each model in the operator's model catalogue with the ceiling he chose (D-540)
 *   juno provider list      the providers and their models (never a key)
 *   juno provider remove <name>
 *
 * The providers JUNO knows, and where each one's keys and free models are, are data: packages/open/providers/presets.jsonc.
 */

export type ProviderCliIo = {
  readonly paths: ProviderPaths;
  /** Reads the key the operator types or pastes (not shown). */
  readonly readSecret: (prompt: string) => Promise<string>;
  readonly presets?: string;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
};

const USAGE = `usage: ${junoProgramText()} provider add <name> --model <id> [--model <id> ...] --ceiling public|internal | ${junoProgramText()} provider list | ${junoProgramText()} provider remove <name>\n`;

const RESTART = `Restart JUNO for it to take effect: ${commandText(serviceCommand("restart"))}.\n`;

async function add(args: readonly string[], io: ProviderCliIo): Promise<number> {
  const name = args[0];
  const models: string[] = [];
  let ceiling: string | undefined;
  for (let at = 1; at < args.length; at += 2) {
    const [flag, value] = [args[at], args[at + 1]];
    if (value === undefined) return usage(io);
    if (flag === "--model") models.push(value);
    else if (flag === "--ceiling") ceiling = value;
    else return usage(io);
  }
  if (name === undefined || models.length === 0 || ceiling === undefined) return usage(io);
  const presets = readPresets(io.presets);
  const preset = Object.hasOwn(presets, name) ? presets[name] : undefined;
  if (preset === undefined) return refuse(io, `JUNO does not know the provider ${JSON.stringify(name)}; it knows ${Object.keys(presets).join(", ")}`);
  const store = new ProviderStore(io.paths);
  const refused = store.refusal(name, models, ceiling);
  if (refused !== null) return refuse(io, refused);
  if (preset.account === true) return refuse(io, `${preset.name} also needs your account ID: add it in JUNO`);
  const key = preset.keyless === true ? null : (await io.readSecret(`Paste your ${preset.name} key (from ${preset.keys}), then press Enter. It is not shown: `)).trim();
  const wrong = key === null ? null : keyRefusal(key);
  if (wrong !== null) return refuse(io, wrong);
  const keyFile = store.save(name, preset, key, models, ceiling);
  const kept = key === null ? "It needs no key." : `Your key is kept in ${keyFile}, which only JUNO's service account can read.`;
  io.out(`juno provider: ${preset.name} added, with ${models.map((model) => `open/${name}/${model}`).join(", ")} (ceiling ${ceiling}). ${kept}\n${RESTART}`);
  return 0;
}

function list(io: ProviderCliIo): number {
  const kept = new ProviderStore(io.paths).models();
  const names = Object.keys(kept).sort();
  if (names.length === 0) io.out("juno provider: no providers yet. In JUNO, type /keys to add one.\n");
  for (const name of names) io.out(`${name}: ${(kept[name] ?? []).map(({ model, ceiling }) => `${keyOf({ engine: "open", model: `${name}/${model}` })}${ceiling === null ? "" : ` (ceiling ${ceiling})`}`).join(", ")}\n`);
  return 0;
}

function remove(args: readonly string[], io: ProviderCliIo): number {
  const name = args[0];
  if (name === undefined || args.length !== 1) return usage(io);
  new ProviderStore(io.paths).remove(name);
  io.out(`juno provider: ${name} removed, and its key deleted.\n${RESTART}`);
  return 0;
}

function usage(io: ProviderCliIo): number {
  io.err(USAGE);
  return 2;
}

function refuse(io: ProviderCliIo, why: string): number {
  io.err(`juno provider: refused: ${why}\n`);
  return 1;
}

export async function runProviderCli(args: readonly string[], io: ProviderCliIo): Promise<number> {
  try {
    if (args[0] === "add") return await add(args.slice(1), io);
    if (args[0] === "list" && args.length === 1) return list(io);
    if (args[0] === "remove") return remove(args.slice(1), io);
    return usage(io);
  } catch (error: unknown) {
    return refuse(io, error instanceof Error ? error.message : String(error));
  }
}
