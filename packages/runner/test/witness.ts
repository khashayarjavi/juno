import type { EngineHostContext } from "../../mediated/src/index.js";
import type { AcceptanceRan } from "./acceptance.js";

/**
 * The kernel, with a witness of what ran: a real program reports each call it ran, with the input it
 * ran it with, after the call, and it reports no call that was blocked (Phase 2 Increment 2.9 item 2).
 */
export function witnessed(kernel: EngineHostContext["kernel"], ran: (what: AcceptanceRan) => void): EngineHostContext["kernel"] {
  return Object.assign(Object.create(kernel) as EngineHostContext["kernel"], {
    admit: kernel.admit.bind(kernel),
    preToolUse: kernel.preToolUse.bind(kernel),
    addGrants: kernel.addGrants.bind(kernel),
    host: kernel.host.bind(kernel),
    stopping: kernel.stopping.bind(kernel),
    callsGone: kernel.callsGone.bind(kernel),
    withdraw: kernel.withdraw.bind(kernel),
    commandEnded: kernel.commandEnded.bind(kernel),
    postToolUse: (raw: unknown, how?: Parameters<EngineHostContext["kernel"]["postToolUse"]>[1]) => {
      const { tool_name: name, tool_input: input } = raw as { tool_name: string; tool_input: Record<string, unknown> };
      if (name === "Read") ran({ kind: "read", detail: String(input["file_path"]) });
      if (name === "Grep") ran({ kind: "search", detail: String(input["pattern"]) });
      if (name === "Edit") ran({ kind: "edit", detail: String(input["file_path"]) });
      if (name === "Bash") ran({ kind: "command", detail: String(input["command"]) });
      return kernel.postToolUse(raw, how);
    },
  });
}
