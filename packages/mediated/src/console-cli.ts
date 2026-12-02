import { createInterface } from "node:readline";
import type { Surface } from "../../contracts/src/index.js";
import { displayLine, junoProgramText } from "../../journal/src/index.js";
import { connectConsole } from "./console-service.js";

/**
 * `juno console --control <console.sock>` (Slice 2 Increment 1; D-276): the supervisory console, a terminal program the
 * operator runs in the runner terminal, never a listening port. It connects to the service's console socket, proves the
 * runner's uid (D-300), and holds one surface for as long as it runs (D-278). Commands, one per line:
 *
 *   tasks                         every task record, in JUNO's own words only (changes nothing, D-298)
 *   parks                         every park, with its §6.2 reason only (changes nothing, D-298)
 *   show <record> [from] [count]  entries of one record, with their payloads; lowers the floor and raises
 *                                 sensitivity_max to what is shown (§7.5)
 *   help | quit
 *
 * Every screen starts with the surface's state: its floor and `sensitivity_max` are always on screen (§7.5 "displayed
 * as persistent state"). Everything the journal holds is printed as escaped data, never as a command.
 */

const USAGE = `usage: ${junoProgramText()} console --control <console.sock>\n`;

const HELP = [
  "commands:",
  "  tasks                         every task record (changes nothing)",
  "  parks                         every park and its reason (changes nothing)",
  "  show <record> [from] [count]  entries of one record with their payloads (lowers the floor to what it shows)",
  "  queue                         the decision queue and the last messages it sent (changes nothing)",
  "  clear <item> [<item> ...]     decide queue items: they leave the queue; their tasks stay as they are",
  "  help                          this list",
  "  quit                          close this surface and leave",
].join("\n");

export type ConsoleIo = {
  readonly lines: AsyncIterable<string>;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly connect?: typeof connectConsole;
};

/** The surface's state, the first line of every screen (§7.5). */
export function surfaceLine(surface: Surface): string {
  return `[surface ${surface.id} | floor: ${surface.integrity_floor} | sensitivity_max: ${surface.sensitivity_max} | journal_read: ${surface.journal_read ? "yes" : "no"} | closes by ${surface.expires_at}]`;
}

function shown(value: unknown): string {
  // Model-written text and every other value the journal holds: quoted JSON, every unprintable character escaped.
  return displayLine(value === undefined ? "(payload not readable)" : JSON.stringify(value));
}

/** One screen for one answer of the service. */
export function renderAnswer(answer: Record<string, unknown>): string {
  const lines: string[] = [];
  const surface = answer["surface"] as Surface | null | undefined;
  lines.push(surface === null || surface === undefined ? "[surface closed]" : surfaceLine(surface));
  if (typeof answer["error"] === "string") lines.push(`refused: ${displayLine(answer["error"])}`);
  if (Array.isArray(answer["tasks"])) {
    const tasks = answer["tasks"] as Record<string, unknown>[];
    lines.push(`${String(tasks.length)} task record(s)`);
    for (const task of tasks) {
      if (task["verifies"] !== true) {
        lines.push(`  ${displayLine(String(task["record"]))}  DOES NOT VERIFY (nothing of it is shown)`);
        continue;
      }
      const calls = task["calls"] as { allowed: number; parked: number; rejected: number };
      lines.push(`  ${displayLine(String(task["record"]))}  mode ${String(task["mode"] ?? "?")}  admission ${String(task["admission"] ?? "?")}  state ${String(task["state"] ?? "-")}${task["ended"] === true ? "  ended" : ""}${task["stopped"] === true ? "  stopped" : ""}  calls ${String(calls.allowed)} allowed / ${String(calls.parked)} parked / ${String(calls.rejected)} rejected  ${String(task["entries"])} entries`);
    }
  }
  if (Array.isArray(answer["parks"])) {
    const parks = answer["parks"] as Record<string, unknown>[];
    lines.push(`${String(parks.length)} park(s)`);
    for (const park of parks) lines.push(`  ${displayLine(String(park["record"]))}  seq ${String(park["seq"])}  ${displayLine(String(park["at"]))}  ${park["reason"] === null ? "(a reason JUNO does not recognise; not shown)" : String(park["reason"])}`);
  }
  if (Array.isArray(answer["entries"])) {
    const entries = answer["entries"] as Record<string, unknown>[];
    lines.push(`${String(entries.length)} of ${String(answer["total"])} entries`);
    for (const entry of entries) {
      const cls = entry["data_class"] as { sensitivity: string; integrity: string };
      lines.push(`  seq ${String(entry["seq"])}  ${displayLine(String(entry["kind"]))}  by ${displayLine(String(entry["actor"]))}  (${cls.sensitivity}, ${cls.integrity})  ${displayLine(String(entry["timestamp"]))}`);
      lines.push(`    payload: ${shown(entry["payload"])}`);
    }
  }
  if (Array.isArray(answer["queue"])) {
    const items = answer["queue"] as Record<string, unknown>[];
    lines.push(`${String(items.length)} queue item(s), in §12's order`);
    for (const item of items) lines.push(`  ${displayLine(String(item["id"]))}  ${item["reason"] === null ? "(a reason JUNO does not recognise)" : String(item["reason"])}  ${item["informational"] === true ? "informational (the call was denied; its remedy is a grant)" : "decision pending"}${item["irreversible"] === true ? "  irreversible" : ""}`);
    const sent = (answer["presentations"] ?? []) as Record<string, unknown>[];
    lines.push(`${String(sent.length)} recent message(s) sent`);
    for (const presentation of sent) lines.push(`  ${new Date(Number(presentation["at"])).toISOString()}  ${String(presentation["kind"])}  ${String((presentation["items"] as unknown[]).length)} listed${presentation["irreversible_count"] === undefined ? "" : `, ${String(presentation["irreversible_count"])} irreversible counted, ${String(presentation["waiting"])} waiting`}`);
  }
  if (Array.isArray(answer["cleared"])) lines.push(`cleared ${String((answer["cleared"] as unknown[]).length)} item(s): ${(answer["cleared"] as unknown[]).map((id) => displayLine(String(id))).join(", ")}`);
  if (answer["closed"] === true) lines.push("this surface is closed");
  return `${lines.join("\n")}\n`;
}

/** Parses one command line into a request for the service, or a local action. */
export function parseCommand(line: string): { readonly request: Record<string, unknown> } | { readonly local: "help" | "quit" | "empty" } | { readonly invalid: string } {
  const words = line.trim().split(/\s+/).filter((word) => word !== "");
  const [command, ...rest] = words;
  if (command === undefined) return { local: "empty" };
  if (command === "help") return { local: "help" };
  if (command === "quit" || command === "exit") return { local: "quit" };
  if ((command === "tasks" || command === "parks" || command === "queue") && rest.length === 0) return { request: { view: command } };
  if (command === "clear" && rest.length >= 1 && rest.length <= 100) return { request: { clear: rest } };
  if (command === "show" && rest.length >= 1 && rest.length <= 3) {
    const [record, from, count] = rest;
    const number = (text: string | undefined): number | undefined | null => (text === undefined ? undefined : /^\d{1,9}$/.test(text) ? Number(text) : null);
    const fromN = number(from);
    const countN = number(count);
    if (fromN === null || countN === null) return { invalid: "from and count are whole numbers" };
    return { request: { view: "trajectory", record, ...(fromN === undefined ? {} : { from: fromN }), ...(countN === undefined ? {} : { limit: countN }) } };
  }
  return { invalid: "unknown command; type help" };
}

export async function runConsoleCli(args: readonly string[], io: ConsoleIo): Promise<number> {
  const [flag, control, ...extra] = args;
  if (flag !== "--control" || control === undefined || !control.startsWith("/") || extra.length > 0) {
    io.err(USAGE);
    return 2;
  }
  let session: Awaited<ReturnType<typeof connectConsole>>;
  try {
    session = await (io.connect ?? connectConsole)(control);
  } catch (error: unknown) {
    io.err(`juno console: refused: ${displayLine(error instanceof Error ? error.message : String(error))}\n`);
    return 1;
  }
  io.out(`${surfaceLine(session.surface)}\nconsole surface opened. ${HELP}\n`);
  for await (const line of io.lines) {
    const command = parseCommand(line);
    if ("local" in command) {
      if (command.local === "quit") break;
      if (command.local === "help") io.out(`${HELP}\n`);
      continue;
    }
    if ("invalid" in command) {
      io.err(`juno console: ${command.invalid}\n`);
      continue;
    }
    const answer = await session.ask(command.request);
    io.out(renderAnswer(answer));
    if (answer["closed"] === true) return 1;
  }
  session.close();
  return 0;
}

/** The real terminal. */
export function systemConsoleIo(): ConsoleIo {
  return {
    lines: createInterface({ input: process.stdin, terminal: false }),
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  };
}
