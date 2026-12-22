import { displayLine } from "../../journal/src/index.js";
import type { DraftAnswer, ServerView, ToolLook } from "../../service/src/index.js";
import { type Words, commandFor } from "./config.js";
import { type At, Refused, call, pick, saying } from "./extensions.js";

/**
 * A tool server's tools (Phase 2 Increment 2.4 items 3, 4, 6 and 7): what JUNO does not control about it, its keys, its
 * tools as it lists them now, and his approval of them, which he gives on Windows. Numbered lists only: no tool's or
 * key's name is ever typed. Everything it shows and does is the service's (`tools.*`); a key he pastes goes to the
 * service in one request and nowhere else: it is not echoed, not printed and not kept here.
 */

type Listed = ToolLook["listed"][number];
type Class = Listed["class"];

/** The classes he may give a tool, in the order they are numbered; the service has the words of each. */
const CLASSES: readonly Class[] = ["reads", "changes", "final", "off"];

const classWords = (words: Words, look: ToolLook, of: Class): string => (of === "off" ? words.tools_class_off : look.classes[of]);
const placeWords = (words: Words, tool: Listed): string => words[`tools_state_${tool.state}`];

/** The tool servers on in the project he is in. */
async function servers(at: At): Promise<readonly ServerView[]> {
  if (at.project === null || !at.client.api.operations.includes("tools.list")) return [];
  return (await call<{ servers: ServerView[] }>(at, "tools.list", { project: at.project })).servers;
}

/** Whether a package is a tool server that is on in the project he is in. */
export async function isToolServer(at: At, name: string): Promise<boolean> {
  return (await servers(at)).some((server) => server.package === name);
}

/** One key of a server, pasted; false when he gives none. */
async function pasteKey(at: At, server: string, key: ServerView["keys"][number]): Promise<boolean> {
  const say = saying(at);
  say("text", "tools_key_paste", { key: key.name, says: key.says });
  const value = ((await at.lines.secret()) ?? "").trim();
  if (value === "") {
    say("text", "tools_key_none", { key: key.name });
    return false;
  }
  await call(at, "tools.key", { project: at.project, package: server, key: key.name, value });
  say("allow", "tools_key_kept", { key: key.name });
  return true;
}

/** One tool in full, and the class he gives it. */
async function classOf(at: At, look: ToolLook, tool: Listed, now: Class): Promise<Class> {
  const say = saying(at);
  const { words } = at.config;
  say("heading", "tools_one", { tool: tool.name });
  for (const line of tool.description.split("\n")) at.write(at.painter.paint("text", `  ${displayLine(line)}`));
  say("dim", "tools_inputs", { inputs: JSON.stringify(tool.input_schema) });
  CLASSES.forEach((each, index) => say("text", each === now ? "tools_class_now" : "tools_class_line", { number: index + 1, as: classWords(words, look, each) }));
  say("text", "tools_class_pick");
  const chosen = await pick(at, CLASSES.length);
  return chosen === null ? now : (CLASSES[chosen] ?? now);
}

/** A server that is on here: its words, the keys it still needs, then its tools, until he approves them or goes back. */
export async function approveTools(at: At, name: string): Promise<void> {
  const say = saying(at);
  if (at.project === null) return say("park", "tools_in_project", { command: commandFor(at.config, "extensions") });
  const server = (await servers(at)).find((each) => each.package === name);
  if (server === undefined) return;
  say("heading", "tools_server", { server: server.title });
  for (const line of server.says) say("park", "tools_says", { line });
  for (const key of server.keys) if (!key.set) await pasteKey(at, name, key);
  let look = await ask(at, name);
  let given = new Map(look.listed.map((tool) => [tool.name, tool.class]));
  for (;;) {
    show(at, look, given);
    const approves = look.listed.length === 0 ? [] : [{ word: "tools_do_approve" as const, key: null, drop: false }];
    const more = [...approves, ...look.keys.flatMap((key) => [{ word: key.set ? ("tools_do_replace" as const) : ("tools_do_key" as const), key, drop: false }, ...(key.set ? [{ word: "tools_do_forget" as const, key, drop: true }] : [])])];
    more.forEach(({ word, key }, index) => say("text", word, { number: look.listed.length + index + 1, key: key?.name ?? "" }));
    say("text", look.listed.length === 0 ? "ext_number" : "tools_pick");
    const chosen = await pick(at, look.listed.length + more.length);
    if (chosen === null) return;
    const tool = look.listed[chosen];
    if (tool !== undefined) {
      given.set(tool.name, await classOf(at, look, tool, given.get(tool.name) ?? tool.class));
      continue;
    }
    const act = more[chosen - look.listed.length];
    if (act === undefined) return;
    if (act.key === null) {
      const draft = await call<DraftAnswer>(at, "tools.draft", { project: at.project, package: name, seen: look.seen, classes: Object.fromEntries(given) });
      if ((await at.approve(draft.draft)) === null) continue;
      return say("allow", "tools_approved", { server: look.title, command: commandFor(at.config, "new") });
    }
    if (act.drop) {
      await call(at, "tools.key", { project: at.project, package: name, key: act.key.name, value: null });
      say("allow", "tools_key_gone", { key: act.key.name });
    } else if (!(await pasteKey(at, name, act.key))) continue;
    // Another key may show other tools: he sees them as they are now.
    look = await ask(at, name);
    given = new Map(look.listed.map((each) => [each.name, given.get(each.name) ?? each.class]));
  }
}

/** The list: each tool with the class it would have, and whether it is on now; then what was refused, and what is gone. */
function show(at: At, look: ToolLook, given: ReadonlyMap<string, Class>): void {
  const say = saying(at);
  const { words, tool_description } = at.config;
  say("heading", look.listed.length === 0 ? "tools_none" : "tools_heading", { server: look.title });
  look.listed.forEach((tool, index) => {
    say("text", "tools_line", { number: index + 1, tool: tool.name, as: classWords(words, look, given.get(tool.name) ?? tool.class), description: tool.description.replace(/\s+/g, " ").slice(0, tool_description) });
    say("dim", "tools_state", { state: placeWords(words, tool) });
  });
  for (const { name, reason } of look.refused) say("dim", "tools_refused", { tool: name, why: reason });
  for (const gone of look.gone) say("park", "tools_gone", { tool: gone });
}

/** The server's tools as it lists them now. One that does not answer is said so, and lists none: a wrong key can still be replaced. */
async function ask(at: At, name: string): Promise<ToolLook> {
  saying(at)("dim", "tools_looking");
  try {
    return await call<ToolLook>(at, "tools.look", { project: at.project, package: name });
  } catch (error: unknown) {
    const server = error instanceof Refused ? (await servers(at)).find((each) => each.package === name) : undefined;
    if (server === undefined || server.keys.length === 0) throw error;
    return { ...server, seen: "", listed: [], refused: [], gone: [], classes: { reads: "", changes: "", final: "" } };
  }
}
