import { isHostPath } from "../../contracts/src/index.js";
import { createInterface } from "node:readline";
import type { Surface } from "../../contracts/src/index.js";
import { type OverrideSection, STATUS_UNKNOWN, isShownStatus, overrideLines, statusWords } from "../../enforcement/src/index.js";
import { displayLine, junoProgramText, quoted } from "../../journal/src/index.js";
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
  "  present <record> <park seq>   the presentation of one park: its effect, each value's source, the risk",
  "  override <record> <park seq> <risk hash> <justification ...>   override that one park, once (typed; nothing is pre-selected)",
  "  review <check>                address the policy reviews of one check (§8.4)",
  "  steer <task> narrow <grant ...>        remove grants from one of JUNO's own tasks (§7.4)",
  "  steer <task> constraint <text ...>     add a constraint to it, as quoted data (§7.6)",
  "  steer <task> redirect <objective ...>  change its objective (needs a console that has read nothing, §7.4)",
  "  steer <task> abort <reason ...>        end it at its next turn (needs a console that has read nothing, §7.4)",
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
  // Model-written text and every other value the journal holds: through the one quoting helper (D-336).
  return value === undefined ? "(payload not readable)" : quoted(value);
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
        lines.push(`  ${quoted(String(task["record"]))}  DOES NOT VERIFY (nothing of it is shown)`);
        continue;
      }
      const calls = task["calls"] as { allowed: number; parked: number; rejected: number };
      lines.push(`  ${quoted(String(task["record"]))}  mode ${String(task["mode"] ?? "?")}  admission ${String(task["admission"] ?? "?")}  state ${String(task["state"] ?? "-")}${task["ended"] === true ? "  ended" : ""}${task["stopped"] === true ? "  stopped" : ""}  calls ${String(calls.allowed)} allowed / ${String(calls.parked)} parked / ${String(calls.rejected)} rejected  ${String(task["entries"])} entries`);
    }
  }
  if (Array.isArray(answer["parks"])) {
    const parks = answer["parks"] as Record<string, unknown>[];
    lines.push(`${String(parks.length)} park(s)`);
    for (const park of parks) lines.push(`  ${quoted(String(park["record"]))}  seq ${String(park["seq"])}  ${displayLine(String(park["at"]))}  ${park["reason"] === null ? "(a reason JUNO does not recognise; not shown)" : String(park["reason"])}`);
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
    // D-398, D-403: each item's task as its plan said it at the moment of showing, in the one set of words for a status;
    // an item with no status (an answer from another build) is said as one whose plan cannot be read.
    for (const item of items) lines.push(`  ${displayLine(String(item["id"]))}  ${item["reason"] === null ? "(a reason JUNO does not recognise)" : String(item["reason"])}  ${displayLine(statusWords(isShownStatus(item["status"]) ? item["status"] : { kind: "unknown", why: STATUS_UNKNOWN }))}${item["irreversible"] === true ? "  irreversible" : ""}`);
    const sent = (answer["presentations"] ?? []) as Record<string, unknown>[];
    lines.push(`${String(sent.length)} recent message(s) sent`);
    for (const presentation of sent) lines.push(`  ${new Date(Number(presentation["at"])).toISOString()}  ${String(presentation["kind"])}  ${String((presentation["items"] as unknown[]).length)} listed${presentation["irreversible_count"] === undefined ? "" : `, ${String(presentation["irreversible_count"])} irreversible counted, ${String(presentation["waiting"])} waiting`}`);
  }
  const presentation = answer["presentation"] as Record<string, unknown> | undefined;
  if (presentation !== undefined) {
    const effect = presentation["effect"] as { capability: string; side_effect: string; irreversible: boolean; call_seq: number; arguments: { argument: string; value: unknown; class: string; integrity: string; sensitivity: string; source: Record<string, unknown> }[] } | null;
    lines.push(`${String(presentation["mark"])}  park ${quoted(String(presentation["record"]))} entry ${String(presentation["park_seq"])}: ${String(presentation["reason"] ?? "(a reason JUNO does not recognise)")}`);
    if (effect === null) lines.push("  the park names no call");
    else {
      lines.push(`  effect: ${quoted(effect.capability)} (call entry ${String(effect.call_seq)}), side effect ${displayLine(String(effect.side_effect))}${effect.irreversible ? ": IT CANNOT BE UNDONE" : ""}`);
      for (const arg of effect.arguments) {
        const source = "entry" in arg.source ? `from entry ${String(arg.source["entry"])}` : "possible_sources" in arg.source ? `typed by the model; untrusted content in context: ${(arg.source["possible_sources"] as { seq: number; kind: string }[]).map((p) => `entry ${String(p.seq)} (${displayLine(String(p.kind))})`).join(", ") || "none"}` : "constant" in arg.source ? `the operator's constant ${quoted(String(arg.source["constant"]))}` : "source unknown";
        // D-336: the argument's name and its value, both through the one quoting helper.
        lines.push(`  ${quoted(arg.argument)} = ${quoted(arg.value)}  [${displayLine(String(arg.class))}, ${displayLine(String(arg.integrity))}, ${displayLine(String(arg.sensitivity))}; ${source}]`);
      }
    }
    lines.push(`  admission decided: ${shown(presentation["admission"])}`);
    // D-334: the Override section, printed by its one renderer: Override words only where an Override is offered.
    for (const line of overrideLines(presentation["override"] as OverrideSection)) lines.push(`  ${displayLine(line)}`);
  }
  if (typeof answer["addressed"] === "number") lines.push(`addressed ${String(answer["addressed"])} policy review(s)`);
  if (Array.isArray(answer["reviews"])) {
    const reviews = answer["reviews"] as { check: string; at: number; tasks: string[]; addressed: boolean }[];
    lines.push(`${String(reviews.length)} policy review(s) (§8.4)`);
    for (const review of reviews) lines.push(`  ${displayLine(review.check)}  since ${new Date(review.at).toISOString()}  ${String(review.tasks.length)} task(s)  ${review.addressed ? "addressed" : "WAITING: address it with: review " + displayLine(review.check)}`);
  }
  if (Array.isArray(answer["cleared"])) lines.push(`cleared ${String((answer["cleared"] as unknown[]).length)} item(s): ${(answer["cleared"] as unknown[]).map((id) => displayLine(String(id))).join(", ")}`);
  if (typeof answer["steer"] === "object" && answer["steer"] !== null) {
    const steer = answer["steer"] as Record<string, unknown>;
    lines.push(`steer received: ${displayLine(String(steer["intent"]))}, entry ${displayLine(String(steer["seq"]))}; it lands at its timing (§7.3)`);
  }
  if (typeof answer["outcome"] === "object" && answer["outcome"] !== null) {
    const outcome = answer["outcome"] as Record<string, unknown>;
    lines.push(`override applied: task ${quoted(String(outcome["task_id"]))} is now ${displayLine(String(outcome["state"]))}`);
  }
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
  if (command === "present" && rest.length === 2 && /^\d{1,9}$/.test(rest[1] ?? "")) return { request: { view: "present", record: rest[0], park_seq: Number(rest[1]) } };
  if (command === "override" && rest.length >= 3 && /^\d{1,9}$/.test(rest[1] ?? "")) {
    const justification = line.trim().split(/\s+/).slice(4).join(" ");
    return { request: { override: { record: rest[0], park_seq: Number(rest[1]), risk_hash: rest[2], justification } } };
  }
  if (command === "review" && rest.length === 1) return { request: { review: rest[0] } };
  // D-454: a steer for one of JUNO's own tasks, which the service's hosted runner receives or refuses (§7.4 to §7.8).
  if (command === "steer" && rest.length >= 3) {
    const [task, kind, ...words] = rest;
    const text = words.join(" ");
    const payload = kind === "narrow" ? { intent: "narrow_authority", remove_grants: words } : kind === "constraint" ? { intent: "add_constraint", constraint: text } : kind === "redirect" ? { intent: "redirect", objective: text } : kind === "abort" ? { intent: "abort", reason: text } : null;
    if (payload === null) return { invalid: "steer <task> narrow|constraint|redirect|abort ..." };
    return { request: { steer: { target_task: task, payload } } };
  }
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
  if (flag !== "--control" || control === undefined || !isHostPath(control) || extra.length > 0) {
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
