import type { TrajectoryEntry } from "../../contracts/src/index.js";
import { type EngineEvent, kernelDecisionOf } from "../../engine/src/index.js";
import { journalledCall } from "../../enforcement/src/index.js";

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
    if (judgement?.kind === "call") events.push({ type: "tool_decision", tool, decision: kernelDecisionOf(judgement.outcome), reason: typeof verdict["reason"] === "string" ? verdict["reason"] : null });
    else if (judgement?.kind === "rejection") events.push({ type: "tool_decision", tool, decision: "deny", reason: typeof body["reason"] === "string" ? body["reason"] : null });
    else if (judgement?.kind === "park" && !judgement.judged) events.push({ type: "tool_decision", tool, decision: "park", reason: typeof judgement.reason === "string" ? judgement.reason : null });
    let parked: string | null = null;
    if (entry.kind === "park") {
      parked = typeof body["reason"] === "string" ? body["reason"] : "parked";
      events.push({ type: "parked", reason: parked });
    } else if (entry.kind === "capability_result") events.push({ type: "tool_result", tool });
    return { events, parked };
  } catch {
    return { events: [], parked: null };
  }
}
