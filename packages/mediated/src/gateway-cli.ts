import { z } from "zod";
import { HostAddress } from "../../contracts/src/index.js";
import { commandText, junoCommand } from "../../journal/src/index.js";
import { GatewaySessionRequest } from "./gateway.js";

/**
 * The gateway session file (D-187, D-191) and the retired `juno gateway serve` (D-457).
 *
 * D-457 (director ruling A, option 1): one JUNO service owns one journal and hosts every mode on it. The gateway is a
 * mode of `juno hook serve` (`--gateway-session`, `--gateway-socket`, `--gateway-grant`), on the hook service's layer and
 * journal. `juno gateway serve` starts nothing: it says how to start the gateway mode, and exits 2 (bad usage). There is
 * no second start-up path (D-413).
 */

/** The session file: the gateway session (D-187) and the upstream it fronts. */
export const GatewaySessionFile = z.strictObject({
  session: GatewaySessionRequest,
  upstream: z.strictObject({
    /** An absolute program path, started with no shell (CLAUDE.md rule 8). */
    program: HostAddress,
    argv: z.array(z.string()).max(64).default([]),
    /** The upstream's environment, which may hold its credentials; never shown to the client (§3.2). Empty by default. */
    env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()).default({}),
  }),
});

/** What the retired command says, in plain words, with the command that replaces it. */
export function gatewayRetiredText(): string {
  const replacement = commandText(junoCommand(["hook", "serve"]), "<the service's own options> --gateway-session <file> --gateway-socket <path> --gateway-grant <file>");
  return `juno gateway serve no longer starts anything (D-457): the gateway is now a mode of the one JUNO service, on its one journal. Start it with the service:\n  ${replacement}\nThe gateway then uses the service's own journal, workspace, anchoring and lock folder.\n`;
}

/** `juno gateway ...`: retired; starts nothing, opens nothing, and says how to start the gateway mode (exit 2). */
export function runGatewayCli(_args: readonly string[], io: { readonly err: (text: string) => void }): Promise<number> {
  io.err(gatewayRetiredText());
  return Promise.resolve(2);
}
