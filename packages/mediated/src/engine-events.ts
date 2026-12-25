import { GRANT_TARGET_CHARACTERS, type TrajectoryEntry } from "../../contracts/src/index.js";
import { type EngineEvent, type ParkTarget, kernelDecisionOf } from "../../engine/src/index.js";
import { ASKER_GONE } from "./hosted-calls.js";
import { journalledCall } from "../../enforcement/src/index.js";
import { shownName } from "../../journal/src/index.js";

/**
 * THE reading of one entry of a mode C session's journal record as the Engine contract's events (D-413; Phase 0
 * Increment 0.5, D-499): every engine hosted on mode C's judgement (`claude-sdk`, `open`) reports what the kernel decided
 * through this one function, read by THE replay's call rule (`journalledCall`). `parked` is the park's reason when the
 * entry parks the session, else null. Never throws: an entry it cannot read gives no event (the journal still holds it).
 */
export function hookEngineEvents(entry: TrajectoryEntry, bytes: Uint8Array): { readonly events: readonly EngineEvent[]; readonly parked: string | null } {
  try {
    const body = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    const events: EngineEvent[] = [];
    const judgement = journalledCall(entry, body);
    const tool = typeof body["capability"] === "string" ? body["capability"] : typeof body["tool"] === "string" ? body["tool"] : "unknown";
    const verdict = typeof body["verdict"] === "object" && body["verdict"] !== null ? (body["verdict"] as Record<string, unknown>) : {};
    if (judgement?.kind === "call") events.push({ type: "tool_decision", tool, decision: kernelDecisionOf(judgement.outcome), reason: saysOf(verdict) });
    else if (judgement?.kind === "rejection") events.push({ type: "tool_decision", tool, decision: "deny", reason: typeof body["reason"] === "string" ? body["reason"] : null });
    else if (judgement?.kind === "park" && !judgement.judged) events.push({ type: "tool_decision", tool, decision: "park", reason: saysOf(body) });
    else if (judgement?.kind === "skill_read") {
      const [skill, version, hash, file] = [body["skill"], body["version"], body["hash"], body["file"]];
      events.push({ type: "tool_decision", tool, decision: "allow", reason: null });
      if (typeof skill === "string" && typeof version === "string" && typeof hash === "string" && typeof file === "string") events.push({ type: "skill", skill, version, hash, file });
    }
    // Increment 1.10 (D-558): what a shell command's capture could not keep, said before the command runs. Each path is
    // a name the agent chose, escaped as a name (D-249); its reason was escaped when the sealed program answered.
    if (entry.kind === "note" && body["type"] === "shell_uncaptured" && Array.isArray(body["files"])) {
      const files = (body["files"] as unknown[]).flatMap((item) => (typeof item === "object" && item !== null && typeof (item as Record<string, unknown>)["path"] === "string" ? [`${shownName(String((item as Record<string, unknown>)["path"]))} (${String((item as Record<string, unknown>)["why"])})`] : []));
      events.push({ type: "tool_decision", tool: "Bash", decision: "allow", reason: `JUNO cannot undo this command's changes to: ${files.join("; ")}` });
    }
    // D-700: an allowed call whose answer nobody took: said again, as what it came to.
    if (judgement?.kind === "asker_gone" && judgement.call_seq !== null) events.push({ type: "tool_decision", tool, decision: "deny", reason: ASKER_GONE });
    let parked: string | null = null;
    if (entry.kind === "park") {
      parked = typeof body["reason"] === "string" ? body["reason"] : "parked";
      const target = parkTarget(body);
      events.push({ type: "parked", reason: parked, ...(target === null ? {} : { target }) });
    } else if (entry.kind === "capability_result") events.push({ type: "tool_result", tool });
    return { events, parked };
  } catch {
    return { events: [], parked: null };
  }
}

/** Why a call was not let through: a plugin's answer in plain words (Phase 2 Increment 2.5), else the kernel's reason. */
function saysOf(judged: Record<string, unknown>): string | null {
  const says = judged["says"] ?? judged["reason"];
  return typeof says === "string" ? says : null;
}

/** One character more than an approval holds, so that a text cut here is known to be too long for one. */
const SHOWN = GRANT_TARGET_CHARACTERS + 1;

/**
 * What a park needs allowed, when its journal entry names it (D-522, D-764): the command or the web address of the call,
 * whole, with the folder a command would run in and why no approval opens it, where the kernel says so; or the first
 * target value §2.2.2 refused (its `detail.effects[].refused[]`). Null otherwise.
 */
function parkTarget(body: Record<string, unknown>): ParkTarget | null {
  const text = (key: string): string | null => (typeof body[key] === "string" ? body[key] : null);
  const [command, url, cwd, never] = [text("command"), text("url"), text("cwd"), text("never")];
  if (command !== null) return { field: "command", value: command.slice(0, SHOWN), ...(cwd === null ? {} : { cwd }), ...(never === null ? {} : { never }) };
  if (url !== null) return { field: "url", value: url.slice(0, SHOWN) };
  const detail = typeof body["detail"] === "object" && body["detail"] !== null ? (body["detail"] as Record<string, unknown>) : {};
  const effects = Array.isArray(detail["effects"]) ? (detail["effects"] as unknown[]) : [];
  for (const effect of effects) {
    const refused = typeof effect === "object" && effect !== null && Array.isArray((effect as Record<string, unknown>)["refused"]) ? ((effect as Record<string, unknown>)["refused"] as unknown[]) : [];
    for (const item of refused) {
      if (typeof item !== "object" || item === null) continue;
      const { field, value } = item as Record<string, unknown>;
      if (typeof field === "string" && (typeof value === "string" || typeof value === "number" || typeof value === "boolean")) return { field, value: String(value).slice(0, SHOWN) };
    }
  }
  return null;
}
