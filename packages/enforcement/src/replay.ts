import { Sensitivity, type TrajectoryEntry } from "../../contracts/src/index.js";

/**
 * THE replay of one journal record (operator ruling 1 of 2026-11-26 on PR #70; DECISIONS.md D-266). A service's start
 * rebuilds every session from its verified record through `replaySession` (D-201): the shared layer's `resume` takes the
 * calls counted against the budget, the consecutive rejections and a stop for good from it; its start takes each
 * session's admission from it; its grant counts use its rule for a grant's use; and the hook service takes from it the
 * calls JUNO allowed whose result has not arrived. `juno journal report` replays each verified record through the very
 * same function and prints only what it answers: the per-entry judgement it makes and the state it ends in. The report
 * keeps no counting rule of its own, so the two can never judge the same entries differently (rounds 6 to 8 of PR #70,
 * D-263 to D-265: each a report reading the journal by a rule of its own).
 *
 * It only reads: it is given entries already verified, with their payloads, and changes nothing.
 */

/** One journal entry with its payload as the journal stores it (parsed JSON), or `undefined` when it cannot be read. */
export type RecoveredEntry = { readonly entry: TrajectoryEntry; readonly payload: unknown };

/** One rejection in a session's current run of consecutive rejections (§2.7.1 A4). */
export type RejectionMark = { readonly kind: string; readonly seq: number | null };

function field(payload: unknown, name: string): unknown {
  return typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>)[name] : undefined;
}

/** What one journal entry is as a tool call. */
export type CallJudgement = { readonly kind: "call"; readonly outcome: unknown } | { readonly kind: "park"; readonly judged: boolean; readonly reason: unknown; readonly command: boolean } | { readonly kind: "rejection_limit" } | { readonly kind: "rejection" } | { readonly kind: "result_missing" } | { readonly kind: "session_ended"; readonly reason: string; readonly call: boolean } | { readonly kind: "gateway_call" } | { readonly kind: "skill_read" } | { readonly kind: "lock_denied"; readonly call_seq: number | null } | { readonly kind: "change_refused"; readonly call_seq: number | null } | { readonly kind: "asker_gone"; readonly call_seq: number | null };

/**
 * What one journal entry is as a tool call (D-256 to D-258), or null when it is none. Each tool call for which JUNO
 * journalled a decision has exactly one entry of kind `call` (a judged call, with its verdict's outcome; a judged park
 * is that call's, counted as the park), `park` (a park no judged call records: the hook's own, or the budget's),
 * `rejection` (a rejection no judged call records; one that names a judged call is that call's), `result_missing` (the
 * call denied because an earlier call's result had not arrived), or `session_ended` with `call: true` (the call that
 * found the session's time to live expired, denied, D-258). `gateway_call` is a call passed to JUNO's gateway, which
 * decides it in its own journal. `rejection_limit` is the park a session makes when a rejection reaches its limit: it
 * follows that rejected call and is not a call of its own (D-257). `session_ended` with `call: false` is a session
 * stopped because its journal head could not be anchored, which can happen outside any call. **After a session ends,
 * or when its admission was refused, JUNO denies its calls; it journals only a shell command it cannot read** (D-151,
 * D-152: parked whatever the session's state), so every other such call has no entry, and no count (D-258, D-259).
 */
export function journalledCall(entry: TrajectoryEntry, payload: unknown): CallJudgement | null {
  const judged = field(payload, "call_seq") !== undefined && field(payload, "call_seq") !== null;
  if (entry.kind === "capability_call") return { kind: "call", outcome: field(field(payload, "verdict"), "outcome") };
  if (entry.kind === "park") {
    const reason = field(payload, "reason");
    if (reason === "rejection_limit") return { kind: "rejection_limit" };
    return { kind: "park", judged, reason, command: field(payload, "command") !== undefined };
  }
  if (entry.kind !== "note") return null;
  const type = field(payload, "type");
  if (type === "gateway_call") return { kind: "gateway_call" };
  // Phase 2 Increment 2.2, and D-757: a skill's file, or a look at the session's own running command, which the hook
  // service judged and allowed itself.
  if (type === "skill_read" || type === "command_look") return { kind: "skill_read" };
  if (type === "rejection" && !judged) return { kind: "rejection" };
  if (type === "result_missing") return { kind: "result_missing" };
  // D-445: the outcome of a judged call: allowed, then denied at once for a lock another task holds (not a call of its own).
  if (type === "lock_denied") return { kind: "lock_denied", call_seq: seqOrNull(field(payload, "call_seq")) ?? null };
  // D-546: the outcome of a judged call: allowed, then denied because the files it would change could not be kept.
  if (type === "change_refused") return { kind: "change_refused", call_seq: seqOrNull(field(payload, "call_seq")) ?? null };
  // D-700: nobody waited for the answer any more, so the call never ran: one not judged at all, or one judged and withdrawn.
  if (type === "asker_gone") return { kind: "asker_gone", call_seq: seqOrNull(field(payload, "call_seq")) ?? null };
  const reason = field(payload, "reason");
  // The hook's and the gateway's end of a session: only `ttl_expired` is always written while a call is handled.
  if (type === "state" && field(payload, "to") === "failed" && typeof reason === "string") return { kind: "session_ended", reason, call: reason === "ttl_expired" };
  return null;
}

/**
 * What one journal entry says of a session's end (D-264), or null when it says nothing of it: a `stopped` note (the
 * session layer's stop for good, journalled when it happens, in a call or in the background: the interval's anchoring,
 * or a stop that could not anchor) or a mode's `state: failed` note, each with its reason. `stop` is true for a stop for
 * good, which a restarted service restores (`anchor_unavailable`); a `ttl_expired` end needs no restoring, as the
 * session's time to live is judged again from its admission.
 */
export function sessionEnd(entry: TrajectoryEntry, payload: unknown): { readonly reason: string; readonly stop: boolean } | null {
  if (entry.kind !== "note") return null;
  const type = field(payload, "type");
  const reason = field(payload, "reason");
  if (typeof reason !== "string") return null;
  if (type === "stopped") return { reason, stop: true };
  if (type === "state" && field(payload, "to") === "failed") return { reason, stop: reason === "anchor_unavailable" || reason === "anchor_disagrees" };
  return null;
}

/**
 * D-419 (D-413): THE fold of a record's OWN stop for good, one entry at a time: the first stop for good its own entries
 * hold (`sessionEnd`). Every reader that rebuilds a record's own stop folds it with this alone: the replay a start and
 * `juno journal report` run (`replaySession`), the plan's facts of a record (`resumeFactsOf`), and a session rebuilt
 * entry by entry (`GovernedSession.noteEntry`, the own loop). Whether the session is stopped for good is then decided by
 * `stopOf` alone, which combines this with the journal-wide stops.
 */
export function ownStopStep(stop: string | null, entry: { readonly kind: string }, payload: unknown): string | null {
  if (stop !== null) return stop;
  const end = sessionEnd(entry as TrajectoryEntry, payload);
  return end?.stop === true ? end.reason : null;
}

export type AdmissionJudgement = { readonly kind: "admitted"; readonly payload: Readonly<Record<string, unknown>>; readonly refused_before: number; readonly refused_after: number } | { readonly kind: "refused"; readonly payload: Readonly<Record<string, unknown>>; readonly attempts: number } | { readonly kind: "not_recorded" };

/**
 * What a session record's admission notes say (D-263): `admitted` when any admission note says `outcome: "admitted"`
 * (an id is admitted at most once, D-201), with the refused attempts journalled before it; `refused` when every
 * admission note is a refusal; `not_recorded` when there is none. The hook service journals a refusal only for an id
 * not yet admitted; the gateway journals one into an admitted record when an admission under the same id is asked
 * again of the gateway process that already holds it ("this gateway already holds a session"): `refused_before` counts
 * the refusals before the admission, and `refused_after` those after it (D-273, round 11 of PR #71: each is counted in
 * a figure). A refusal after the admission changes nothing of the admitted session.
 */
export function admissionOf(entries: readonly RecoveredEntry[]): AdmissionJudgement {
  const notes = entries.filter((item) => item.entry.kind === "note" && field(item.payload, "type") === "admission");
  const index = notes.findIndex((item) => field(item.payload, "outcome") === "admitted");
  const admitted = index < 0 ? undefined : notes[index];
  if (admitted !== undefined) return { kind: "admitted", payload: admitted.payload as Readonly<Record<string, unknown>>, refused_before: index, refused_after: notes.length - index - 1 };
  const first = notes[0];
  if (first === undefined) return { kind: "not_recorded" };
  return { kind: "refused", payload: first.payload as Readonly<Record<string, unknown>>, attempts: notes.length };
}

/** The grant a call used, when the entry is a call the boundary let proceed under a grant (§3.2 `max_invocations`; D-201). */
export function grantUseOf(entry: TrajectoryEntry, payload: unknown): string | null {
  if (entry.kind !== "capability_call") return null;
  const grant = field(payload, "grant");
  return typeof grant === "string" && field(field(payload, "verdict"), "outcome") === "proceed" ? grant : null;
}

/**
 * Where each kind of entry JUNO writes stands in what the replay answers (operator ruling 2 of 2026-11-26; D-266): a
 * figure it counts, or the reason it counts nothing. Keyed by the entry's kind, and for a note by `note:<type>`. Every
 * kind of entry (`ENTRY_KINDS`) and every note type any of JUNO's code writes is here: a test reads JUNO's source for
 * every note type it writes and fails on one that is not, so a kind added later is placed before it can be journalled
 * unseen. An entry of a summarised session that is not here makes the report refuse, fail-closed.
 */
export const ENTRY_PLACEMENT: Readonly<Record<string, { readonly counted: string } | { readonly not_counted: string }>> = Object.freeze({
  // Counted: what a tool call, its result, its admission or its end is.
  capability_call: { counted: "a tool call JUNO judged: allowed, parked (with its park entry) or rejected" },
  park: { counted: "a park: a call parked (counted once, with its judged call when it names one), or the rejection limit reached (after a rejected call; not a call of its own)" },
  capability_result: { counted: "a tool result: for a call JUNO allowed, for a call the hook passed to JUNO's gateway (which judged it in its own journal), or without JUNO's decision" },
  "note:admission": { counted: "the session's admission, or a refused admission attempt" },
  "note:rejection": { counted: "a call rejected (once: with the judged call it names, or on its own when it names none)" },
  "note:result_missing": { counted: "a call denied because an earlier call's result had not arrived; the calls whose result JUNO recorded missing" },
  "note:state": { counted: "the session's end (state failed, with its reason; the call that found its time to live expired)" },
  "note:stopped": { counted: "the session's stop for good (its journal head not anchored, or a copy that contradicts the journal)" },
  "note:gateway_call": { counted: "a call passed to JUNO's gateway, which judges it in its own journal" },
  "note:gateway_error": { counted: "a message JUNO's gateway could not complete, answered with an error (fail-closed)" },
  "note:skill_read": { counted: "a skill's file JUNO judged and allowed to be read, with the skill's content hash (Phase 2 Increment 2.2)" },
  "note:command_look": { counted: "a look at a command of the session's own that runs on, or its end asked for, which JUNO allowed (D-757)" },
  "note:authorized": { counted: "a call JUNO allowed now waits for its result (matched to the result when it arrives)" },
  "note:updated_input": { counted: "a shell call JUNO allowed, with the command it rebuilt, now waits for its result (matched to the result when it arrives)" },
  // Not counted: no tool call, result, admission or end.
  "note:anchoring": { not_counted: "the session's anchoring interval and journal key (§3.4.1)" },
  "note:anchor_failed": { not_counted: "a journal head that could not be anchored (the stop it causes is counted)" },
  "note:grants_added": { not_counted: "grants the operator brought into a running session on resume (D-494)" },
  "note:checkpoint": { not_counted: "a checkpoint of a reversible workspace, taken at admission" },
  "note:checkpoint_restore": { not_counted: "an undo the operator ran (juno checkpoint restore)" },
  "note:recovered_truncation": { not_counted: "a torn final write JUNO repaired at a start (D-207)" },
  "note:server_request_refused": { not_counted: "a request from the upstream server to the client, refused (D-186); not a call of the session" },
  "note:record": { not_counted: "the journal's own record naming a record" },
  "note:recovery_epoch": { not_counted: "the journal's own record of its recovery epoch" },
  "note:journal_stopped": { not_counted: "the journal's own record of a stop for good of every session it held then (D-373); each such session's stop is counted from its own record, or from this note when its own was never written" },
  "note:stale_lock_reclaimed": { not_counted: "the journal's own record of a lock taken over at a start (D-243)" },
  "note:start_refused": { not_counted: "the journal's own record of a second start refused while the service held the journal (D-457)" },
  "note:parameters": { not_counted: "the journal's own record of the service's effective parameters, at its start and at every change (architecture §5.2, D-486)" },
  "note:stale_lock_cleared": { not_counted: "the own loop's runner record of a lock taken over" },
  "note:grant_charge": { not_counted: "the own loop's runner record of a grant charged" },
  "note:task_failed": { not_counted: "the own loop's runner record of a task failed" },
  "note:estate_deferred": { not_counted: "the own loop's runner record of tasks the estate's recovery left parked: estate_deferred, shown in the status view, not the queue (§9.1, D-448)" },
  "note:admission_deferred": { not_counted: "the own loop's runner record of an admission refused because its task limit was reached (D-305)" },
  "note:phone_token": { not_counted: "the phone's own record of a button token minted, by its hash (D-435)" },
  "note:phone_used": { not_counted: "the phone's own record of a button token used, once (D-287, D-435)" },
  "note:phone_refused": { not_counted: "the phone's own record of an update refused: untrusted input, never acted on (D-435)" },
  "note:phone_answer": { not_counted: "an answer from the phone: \"keep parked\" (seen, nothing changed), or one that changed nothing (D-311, D-435)" },
  "note:observations_opened": { not_counted: "the runner's own record, opened before the first session so a record found damaged can always be noted there (D-428)" },
  "note:record_damaged": { not_counted: "the runner's own record of a record found damaged while a service ran: the sessions it stops for good (D-428)" },
  "note:quarantine": { not_counted: "the own loop's registry record of an adapter quarantined" },
  "note:verification": { not_counted: "the own loop's verification of a task" },
  "note:verification_pins": { not_counted: "the own loop's verification pins" },
  "note:pin_files": { not_counted: "the own loop's pinned files" },
  "note:pin_hash": { not_counted: "the own loop's pin hashes" },
  "note:protected_listing": { not_counted: "the own loop's protected listing" },
  "note:checkpoint_failed": { not_counted: "the own loop's checkpoint that could not be taken" },
  "note:closure": { not_counted: "the own loop's task closure" },
  "note:sensitivity_floor": { not_counted: "the own loop's sensitivity floor raised" },
  "note:context": { not_counted: "the own loop's context item" },
  "note:content_scan": { not_counted: "a content scan that reached its deadline or failed, on content already secret: the class stays secret (§1.4, D-456)" },
  "note:lock_denied": { counted: "a call JUNO judged allowed, then denied at once because another task holds a lock on what it would change (D-289, D-445): counted as denied, not allowed" },
  // Phase 1 Increment 1.7 (D-546, D-547): a change's files kept before it ran, and the operator's undos.
  "note:change": { not_counted: "the files a write or an edit may change, kept as they were before it was handed out (D-546)" },
  "note:asker_gone": { counted: "a call whose asker (Claude Code) had stopped waiting for JUNO's answer, so it never ran (D-700): counted as denied, not allowed" },
  "note:change_refused": { counted: "a write or an edit JUNO judged allowed, then denied because the files it would change could not be kept (D-546): counted as denied, not allowed" },
  "note:change_after": { not_counted: "what a change left in its files, so an undo can tell a later change by somebody else (D-685)" },
  "note:change_undo": { not_counted: "an undo the operator asked for, with its outcome and every file it put back (D-547)" },
  // Phase 1 Increment 1.10 (D-558): a files-mode workspace's listing at admission, and what a shell command's capture could not keep.
  "note:files_checkpoint": { not_counted: "a reversible workspace listed outside its ignored paths at admission, keeping no byte: each file is kept before it is first changed (D-558)" },
  "note:shell_uncaptured": { not_counted: "the files whose change by a shell command JUNO could not keep, said before the command ran (D-558)" },
  "note:locked": { not_counted: "resources locked before a write or irreversible call: by an own-loop task until it ends or parks, or on its resume (D-444); by a hook or gateway call until its result (D-445)" },
  "note:blocked": { not_counted: "an own-loop task waiting for a lock another task holds: a sub-state of running, never a park (§3.3, D-444)" },
  "note:locks_not_retaken": { not_counted: "at a start, a Claude Code call's locks that another process took while JUNO's hook service was stopped (D-445): its end is still awaited" },
  "note:unblocked": { not_counted: "an own-loop task that took the locks it waited for (§3.3, D-444)" },
  "note:locks_released": { not_counted: "locks released: an own-loop task's when its run ended (completion, park, abort or TTL, D-444); a hook or gateway call's at its result or the session's end (D-445)" },
  "note:surface_opened": { not_counted: "a console surface opened (Slice 2, D-301): in the surface's own record, never a session's" },
  "note:surface_read": { not_counted: "a trajectory read on a console surface, with the floor and sensitivity_max it left (§7.5, D-301)" },
  // Phase 1 Increment 1.2 (D-516): the session manager's own records (juno.service.*), never a session's of the kernel.
  "note:service_listed": { not_counted: "the service's index naming a session's record (D-516)" },
  "note:service_deleted": { not_counted: "the service's index naming the conversations the operator deleted (D-793)" },
  "note:service_renamed": { not_counted: "the name the operator gave a conversation (D-795)" },
  "note:erased": { not_counted: "the journal's own record of the records whose payloads were destroyed (D-793)" },
  "note:service_project": { not_counted: "the session manager's record of a project added (D-516)" },
  "note:service_values": { not_counted: "parameter values set at a project's or a session's layer through the Service API (D-517)" },
  "note:service_grant": { not_counted: "the operator's signed grant for a project at a trust level, and the access it comes with (D-520)" },
  "note:service_session": { not_counted: "the session manager's record of a session created, with its effective parameters (D-516)" },
  "note:service_run": { not_counted: "an engine run started for a session, or refused by its engine (D-516); its calls are in the run's own record" },
  "note:service_input": { not_counted: "the operator's input to a session (D-516)" },
  "note:service_event": { not_counted: "an event an engine reported for a session (D-516); its calls are judged and counted in the run's own record" },
  "note:service_outcome": { not_counted: "where an engine's send, resume or stop ended (D-516)" },
  "note:service_decision": { not_counted: "the operator's decision on a session: resume a park, go on without the call (D-764), or stop (D-516)" },
  "note:service_route": { not_counted: "the router's choice for a session created, switched or run: the model asked, the model chosen or none, any fallback and every refusal (D-539)" },
  "note:service_switched": { not_counted: "a session's model switched in place, within its engine (D-542)" },
  "note:service_handoff": { not_counted: "a session handed off to a new session on another engine, recorded on both sides (D-544)" },
  "note:service_undo": { not_counted: "the operator's undo asked of a session through the Service API, and its outcome; the kernel's own note is in each run it undid (D-548)" },
  "note:service_interrupted": { not_counted: "a session whose engine run did not survive a start of the service (D-516)" },
  "note:service_package_installed": { not_counted: "a package, or a new version of one, put in the store with where it came from and its content hash; nothing of it ran (Phase 2 Increment 2.1)" },
  "note:service_package_decided": { not_counted: "the operator's decision on a package version that asked for more than he turned on" },
  "note:service_package_back": { not_counted: "the operator went back to the version before of a package" },
  "note:service_package_enabled": { not_counted: "the operator turned a package on, with what it asks for as he was shown it; it grants nothing (P2-R2)" },
  "note:service_package_disabled": { not_counted: "the operator turned a package off, or JUNO did after repeated failures" },
  "note:service_tools": { not_counted: "the operator's approved tools of a server, by class and hash, for a project (Phase 2 Increment 2.4)" },
  "note:service_tools_ended": { not_counted: "the operator's approvals of a tool server's tools, ended when its package was removed (Phase 2 Increment 2.4)" },
  "note:service_skills": { not_counted: "the skills a session's model was told of, and those left off the list (Phase 2 Increment 2.2)" },
  "note:service_document": { not_counted: "a system's reference document in a session: opened, given whole, or not given and why (Phase 2 Increment 2.6); the read that opened it is counted where the kernel judged it" },
  "note:service_continued": { not_counted: "JUNO had the model go on by itself once a reference document was given, or was not (Phase 2 Increment 2.6)" },
  "note:service_plugin": { not_counted: "a plugin that failed or broke its contract, and what JUNO did about it: skipped, turned off, or sent nothing (Phase 2 Increment 2.5); a call it stopped is counted where the kernel judged it" },
  "note:service_plugin_words": { not_counted: "what a plugin adds to the model's instructions, or shows for a tool's result (Phase 2 Increment 2.5)" },
  "note:service_package_damaged": { not_counted: "a package whose stored content is not what was installed, so it is not loaded" },
  "note:service_package_removed": { not_counted: "a package removed, with everything of it but the journal's record" },
  "note:queue_item": { not_counted: "the decision queue's own record: a park enqueued (Slice 2, D-316)" },
  "note:queue_skipped": { not_counted: "the decision queue's own record: a park seen and not enqueued: its task had already ended, its record was never admitted, its admission records no TTL (D-316, D-318, D-319), or it is an estate park, which resumes on its own (§9.1, D-448)" },
  "note:override_not_applied": { not_counted: "an Override journalled whose resume could not start after all: nothing was applied (D-338)" },
  "note:steer_applied": { not_counted: "a steer applied to its task at its timing (§7.2, §7.3, D-284)" },
  "note:steer_dropped": { not_counted: "a steer not applied because applying it parked the task (§7.7, D-358, D-359)" },
  "note:steer_refused": { not_counted: "a steer refused: not from the console, an intent its integrity does not allow, a task that cannot receive it (§7.4, §7.8, D-277, D-296)" },
  "note:override_refused": { not_counted: "an Override refused: not from the console, not offered, a blank justification, or another risk statement (§8.2, §8.3, D-277, D-326)" },
  "note:policy_review": { not_counted: "the decision queue's own record: a policy-review artifact, 3 overrides of one check in 7 days (§8.4, D-282)" },
  "note:policy_review_addressed": { not_counted: "the decision queue's own record: the principal addressed a policy review at the console (§8.4, D-327)" },
  "note:policy_review_refused": { not_counted: "the decision queue's own record: addressing a policy review refused, not from the console (D-277)" },
  "note:queue_step_failed": { not_counted: "the decision queue's own record: a step that failed; the service went on answering (D-323)" },
  "note:queue_step_stalled": { not_counted: "the decision queue's own record: a step still running past its limit; the service went on answering (D-323)" },
  "note:queue_removed": { not_counted: "the decision queue's own record: an item left the queue (decided, its task or session ended, or its TTL expired; D-311)" },
  "note:presentation": { not_counted: "the decision queue's own record: one message that reached the operator, an interruption (§12, D-280)" },
  "note:digest_moment": { not_counted: "the decision queue's own record: the day's digest moment acted on (D-302)" },
  "note:queue_clear": { not_counted: "the decision queue's own record: items the principal decided at the console (§12, D-316)" },
  "note:queue_clear_refused": { not_counted: "the decision queue's own record: a clearance refused, not the principal's (§12, D-277)" },
  "note:surface_closed": { not_counted: "a console surface closed: by its connection, the service stopping or its 24 hours (D-278, D-301)" },
  turn: { not_counted: "a model turn of the own loop" },
  resume: { not_counted: "the own loop's resume of a task" },
  binding_resolution: { not_counted: "the boundary's binding resolution for a judged call" },
  steer: { not_counted: "a steer received for a task in JUNO's own loop, its own attributed entry (§7.4 rule 4, Slice 2 Increment 4)" },
  block: { not_counted: "not written in Slice 1.5" },
  unblock: { not_counted: "not written in Slice 1.5" },
  override: { not_counted: "an operator's Override of a park in JUNO's own loop (§8.1, Slice 2 Increment 3, D-326)" },
  gate: { not_counted: "not written in Slice 1.5" },
  abandon: { not_counted: "the calls of a step a next_turn steer interrupted, recorded, never discarded (§7.2, Slice 2 Increment 4)" },
  classification_proposal: { not_counted: "not written in Slice 1.5" },
  classification_contradiction: { not_counted: "a context entry whose content the secret detector raised to secret: the patterns it matched, never the value (§1.4 C2, D-450)" },
});

/** The placement key of an entry: its kind, or `note:<type>` for a note (`note:` with no type for a note with none). */
export function placementKey(entry: TrajectoryEntry, payload: unknown): string {
  if (entry.kind !== "note") return entry.kind;
  const type = field(payload, "type");
  return `note:${typeof type === "string" ? type : ""}`;
}

/** A call JUNO allowed that waits for its result, as the hook service holds it (plan item 8; D-201). */
export type PendingCall = {
  readonly call_seq: number | null;
  readonly reads: Sensitivity;
  readonly gateway: boolean;
  /** The call's own `tool_use_id`, or null when Claude Code gave it none: then the key it waits under is JUNO's label (`call-<seq>`, `gateway-<seq>`). */
  readonly tool_use_id: string | null;
};

/** What the replay judges a tool result to be. */
export type ResultJudgement =
  /** The result of a call JUNO allowed (`call_seq`, or null for a call passed to the gateway). */
  | { readonly authorized: true; readonly call_seq: number | null; readonly gateway: boolean }
  /**
   * A result no call JUNO allowed was waiting for: the harness ran it without JUNO's decision (D-142). `recorded_missing`
   * is the `result_missing` note that recorded this very call's result missing, when one did (its result came later).
   */
  | { readonly authorized: false; readonly recorded_missing: number | null };

/**
 * One call a `result_missing` note recorded (D-266, review round 9). `tool_use_id` is the call's own id, as the call
 * waiting for its result held it; null when it had none, and then `label` is the key JUNO recorded it under (its own
 * label, never Claude Code's id). Only a call with an id can be matched to a result that came later (`result_seq`): a
 * result with no id names no call, exactly as the hook service matches it.
 */
export type MissingCall = { readonly tool_use_id: string | null; readonly label: string | null; readonly call_seq: number | null; readonly recorded_at: number; readonly result_seq: number | null };

export type EntryJudgement = {
  readonly entry: TrajectoryEntry;
  readonly payload: unknown;
  /** Its place in `ENTRY_PLACEMENT`, or null when it has none (the report then refuses). */
  readonly placement: string | null;
  readonly call: CallJudgement | null;
  readonly end: { readonly reason: string; readonly stop: boolean } | null;
  readonly result: ResultJudgement | null;
  readonly grant_use: string | null;
  /** For a park or rejection that names a judged call (`call_seq`): that call's entry and payload. */
  readonly judged_call: RecoveredEntry | null;
  /** For a `gateway_error` note: the message JUNO's gateway could not complete (D-268). */
  readonly gateway_error: { readonly method: string | null } | null;
};

export type CallCounts = {
  /** Calls JUNO let proceed (`capability_call` with outcome `proceed`). */
  readonly allowed: number;
  /** Parks journalled (`park` entries other than the rejection limit), whichever check made them. */
  readonly parked: number;
  /** Calls JUNO rejected (`rejection` notes naming no judged call, and `capability_call` entries with outcome `reject`). */
  readonly rejected: number;
  /** The call that found the session's time to live expired, denied (D-258); later calls are not journalled. */
  readonly denied_session_ended: number;
  /** Calls denied because an earlier call's result had not arrived when they came (`result_missing`, plan item 8). */
  readonly denied_result_missing: number;
  /**
   * Calls JUNO judged allowed, then denied at once because another task holds a lock on what they would change (D-289,
   * D-445): never run, and not counted in `allowed`.
   */
  readonly denied_locked: number;
  /** D-546: writes and edits allowed, then denied because the files they would change could not be kept. */
  readonly denied_unkept: number;
  /** Calls whose asker had stopped waiting for the answer (`asker_gone`, D-700): never judged, or judged and withdrawn. */
  readonly denied_asker_gone: number;
  /** Calls the hook passed to JUNO's gateway, which judged them there and journals them in its own journal (D-190). */
  readonly passed_to_gateway: number;
  /** Times the session parked at its rejection limit: each after a rejected call counted above, not a call of its own (D-257). */
  readonly rejection_limit_reached: number;
  /** Messages JUNO's gateway could not complete (`gateway_error`): each answered with an error, fail-closed (D-268). */
  readonly gateway_errors: number;
};

export type SessionReplay = {
  readonly admission: AdmissionJudgement;
  /** The admitting note's admission time in milliseconds, or null when it records none a start can read (`resume` refuses then). */
  readonly admitted_at: number | null;
  /** The admitting note's mode (`hook`, `gateway`, `own_loop`), or the first refusal's; null when none names one. */
  readonly mode: string | null;
  /** One judgement per entry, in the record's order. */
  readonly judged: readonly EntryJudgement[];
  readonly calls: CallCounts;
  /** The calls counted against the session's budget (`turns`), as the shared layer restores them. */
  readonly turns: number;
  /** The session's current run of consecutive rejections (§2.7.1 A4). */
  readonly rejections: readonly RejectionMark[];
  /** The first stop for good the record journals (a restarted service restores it), or null. */
  readonly stop: string | null;
  /** The session's first end (`sessionEnd`), with the entry that journalled it, or null. */
  readonly end: { readonly reason: string; readonly stop: boolean; readonly seq: number; readonly at: string } | null;
  /** The last `state` note's `to` when it is text, or null (a start's repair judges a session open unless it is closed). */
  readonly state: string | null;
  /** The calls JUNO allowed whose result the record does not hold, keyed as the hook service keys them. */
  readonly pending: ReadonlyMap<string, PendingCall>;
  /** Each call a `result_missing` note recorded, with the result the record holds for it later. */
  readonly missing: readonly MissingCall[];
  /** Why an entry that records a call waiting for its result could not be read (a hook session is then not rebuilt). */
  readonly malformed: readonly string[];
  /** Each grant's uses in this record: one per call that proceeded under it. */
  readonly grant_use: ReadonlyMap<string, number>;
};

/** A non-negative integer or null, as a call's `call_seq` and a missing call's are; undefined when it is neither. */
function seqOrNull(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  return Number.isInteger(value) ? (value as number) : undefined;
}

function idOrNull(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : undefined;
}

/**
 * Replays one verified record. The calls counted against the budget, the consecutive rejections and the stop are what
 * the shared layer's `resume` restores; the pending calls are what the hook service restores. A tool result is the
 * result of a call JUNO allowed when that call is waiting for it: keyed by its `tool_use_id` as the hook service keys
 * it (an `authorized`, `updated_input` or `gateway_call` note sets it waiting, a `result_missing` note clears every
 * waiting call, a result takes it); and, in a mode that journals each result right after the call it ran and names
 * that call (the gateway, the own loop), the call its `call_seq` names when that call proceeded and has no result yet.
 * Any other result was run without JUNO's decision.
 */
export function replaySession(entries: readonly RecoveredEntry[]): SessionReplay {
  const admission = admissionOf(entries);
  const mode = admission.kind === "not_recorded" ? null : typeof admission.payload["mode"] === "string" ? admission.payload["mode"] : null;
  const judged: EntryJudgement[] = [];
  const counts = { allowed: 0, parked: 0, rejected: 0, denied_session_ended: 0, denied_result_missing: 0, denied_locked: 0, denied_unkept: 0, denied_asker_gone: 0, passed_to_gateway: 0, rejection_limit_reached: 0, gateway_errors: 0 };
  const admittedAt = admission.kind === "admitted" ? Date.parse(String(admission.payload["admitted_at"])) : Number.NaN;
  const proceeded = new Map<number, boolean>();
  const calls = new Map<number, RecoveredEntry>();
  const pending = new Map<string, PendingCall>();
  const missing: { tool_use_id: string | null; label: string | null; call_seq: number | null; recorded_at: number; result_seq: number | null }[] = [];
  const malformed: string[] = [];
  const grantUse = new Map<string, number>();
  let turns = 0;
  let rejections: RejectionMark[] = [];
  let stop: string | null = null;
  let end: SessionReplay["end"] = null;
  let state: string | null = null;
  for (const item of entries) {
    const { entry, payload } = item;
    const key = placementKey(entry, payload);
    const call = journalledCall(entry, payload);
    const ended = sessionEnd(entry, payload);
    const grant = grantUseOf(entry, payload);
    let result: ResultJudgement | null = null;
    // The budget's calls and the consecutive rejections, exactly as a restarted service counts them (D-201, D-256).
    if (call !== null) {
      if (call.kind === "call") {
        turns += 1;
        if (call.outcome === "reject") rejections.push({ kind: "call", seq: entry.seq });
        else if (call.outcome === "proceed") rejections = [];
      } else if (call.kind === "park") {
        if (!call.judged && call.reason !== "budget_exceeded" && !call.command) turns += 1;
        rejections = [];
      } else if (call.kind === "rejection_limit") rejections = [];
      else if (call.kind === "gateway_call") turns += 1;
      else if (call.kind === "skill_read") {
        turns += 1;
        rejections = [];
      }
      else if (call.kind === "rejection") {
        turns += 1;
        rejections.push({ kind: "call", seq: entry.seq });
      }
    }
    // What each entry counts as a tool call (D-256 to D-258).
    if (call?.kind === "call") {
      calls.set(entry.seq, item);
      proceeded.set(entry.seq, call.outcome === "proceed");
      if (call.outcome === "proceed") counts.allowed += 1;
      else if (call.outcome === "reject") counts.rejected += 1;
    } else if (call?.kind === "rejection") counts.rejected += 1;
    else if (call?.kind === "gateway_call") counts.passed_to_gateway += 1;
    else if (call?.kind === "skill_read") counts.allowed += 1;
    else if (call?.kind === "result_missing") counts.denied_result_missing += 1;
    else if (call?.kind === "lock_denied") {
      // D-445: the judged call it names was allowed, then denied for a lock another task holds: it never ran, so it is
      // counted as denied, not allowed.
      if (call.call_seq !== null && proceeded.get(call.call_seq) === true) {
        counts.allowed -= 1;
        proceeded.set(call.call_seq, false);
      }
      counts.denied_locked += 1;
    } else if (call?.kind === "change_refused") {
      // D-546: allowed, then denied because its files could not be kept: it never ran.
      if (call.call_seq !== null && proceeded.get(call.call_seq) === true) {
        counts.allowed -= 1;
        proceeded.set(call.call_seq, false);
      }
      counts.denied_unkept += 1;
    } else if (call?.kind === "asker_gone") {
      // D-700: what was allowed and then withdrawn never ran: it is taken out of what it was counted as, and no result
      // of it is waited for. One never judged was still a call of the session's budget.
      const waiting = idOrNull(field(payload, "tool_use_id")) ?? null;
      const held = waiting === null ? undefined : pending.get(waiting);
      if (waiting !== null) pending.delete(waiting);
      if (call.call_seq !== null) {
        if (proceeded.get(call.call_seq) === true) counts.allowed -= 1;
        proceeded.set(call.call_seq, false);
      } else if (held === undefined) turns += 1;
      else if (held.gateway) counts.passed_to_gateway -= 1;
      else counts.allowed -= 1;
      counts.denied_asker_gone += 1;
    }
    else if (call?.kind === "rejection_limit") counts.rejection_limit_reached += 1;
    else if (call?.kind === "session_ended") {
      if (call.call) counts.denied_session_ended += 1;
    } else if (call?.kind === "park") counts.parked += 1;
    if (ended !== null) {
      if (end === null) end = { ...ended, seq: entry.seq, at: entry.timestamp };
      stop = ownStopStep(stop, entry, payload);
    }
    if (grant !== null) grantUse.set(grant, (grantUse.get(grant) ?? 0) + 1);
    const type = entry.kind === "note" ? field(payload, "type") : undefined;
    if (entry.kind === "note" && type === "state") {
      const to = field(payload, "to");
      state = typeof to === "string" ? to : null;
    }
    // The calls waiting for their result, exactly as the hook service holds them (plan item 8, D-201).
    if (entry.kind === "note" && (type === "authorized" || type === "updated_input" || type === "gateway_call" || type === "skill_read" || type === "command_look")) {
      const callSeq = seqOrNull(field(payload, "call_seq"));
      const toolUseId = idOrNull(field(payload, "tool_use_id"));
      const reads = Sensitivity.safeParse(field(payload, "reads"));
      if (callSeq === undefined || toolUseId === undefined || !reads.success) malformed.push(`entry ${String(entry.seq)} records a call waiting for its result that cannot be read`);
      else pending.set(toolUseId ?? (type === "gateway_call" ? `gateway-${String(entry.seq)}` : type === "skill_read" ? `skill-${String(entry.seq)}` : type === "command_look" ? `command-${String(entry.seq)}` : `call-${String(callSeq)}`), type === "gateway_call" ? { call_seq: null, reads: reads.data, gateway: true, tool_use_id: toolUseId } : { call_seq: callSeq, reads: reads.data, gateway: false, tool_use_id: toolUseId });
    } else if (entry.kind === "note" && type === "result_missing") {
      const listed = field(payload, "calls");
      for (const listedCall of Array.isArray(listed) ? listed : []) {
        // The hook service records each waiting call under the key it waited by; the call's own id is the one it held.
        // A key no waiting call held is taken as JUNO's label, never as an id (restrictive: it can then match no result).
        const key = idOrNull(field(listedCall, "tool_use_id")) ?? null;
        const held = key === null ? undefined : pending.get(key);
        const own = held?.tool_use_id ?? null;
        missing.push({ tool_use_id: own, label: own === null ? key : null, call_seq: seqOrNull(field(listedCall, "call_seq")) ?? null, recorded_at: entry.seq, result_seq: null });
      }
      pending.clear();
    } else if (entry.kind === "capability_result") {
      const toolUseId = field(payload, "tool_use_id");
      const waiting = typeof toolUseId === "string" ? toolUseId : "";
      const held = pending.get(waiting);
      const named = seqOrNull(field(payload, "call_seq"));
      if (held !== undefined) {
        pending.delete(waiting);
        result = { authorized: true, call_seq: held.call_seq, gateway: held.gateway };
      } else if (mode !== "hook" && typeof named === "number" && proceeded.get(named) === true) {
        proceeded.set(named, false);
        result = { authorized: true, call_seq: named, gateway: false };
      } else {
        const late = typeof toolUseId === "string" ? missing.find((item) => item.tool_use_id === toolUseId && item.result_seq === null) : undefined;
        if (late !== undefined) late.result_seq = entry.seq;
        result = { authorized: false, recorded_missing: late?.recorded_at ?? null };
      }
    }
    const gatewayError = entry.kind === "note" && type === "gateway_error" ? { method: typeof field(payload, "method") === "string" ? (field(payload, "method") as string) : null } : null;
    if (gatewayError !== null) counts.gateway_errors += 1;
    const callSeq = field(payload, "call_seq");
    const judgedCall = (call?.kind === "park" || entry.kind === "note") && typeof callSeq === "number" && entry.kind !== "capability_result" ? (calls.get(callSeq) ?? null) : null;
    judged.push({ entry, payload, placement: Object.hasOwn(ENTRY_PLACEMENT, key) ? key : null, call, end: ended, result, grant_use: grant, judged_call: judgedCall, gateway_error: gatewayError });
  }
  return { admission, admitted_at: Number.isFinite(admittedAt) ? admittedAt : null, mode, judged, calls: counts, turns, rejections, stop, end, state, pending, missing, malformed, grant_use: grantUse };
}
