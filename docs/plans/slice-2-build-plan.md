# JUNO — Slice 2 Build Plan

**Implements:** Core Semantic Model **v0.6.1** — the parts §18 leaves for "slice 2 alongside the supervisory console": Steer (§7), Override (§8), the decision queue (§12), resource locking (§3.3), estate budgets (§9), and the Surface contract (§3.6, O10); with them the approval surface (§11) the queue and Override present through, and C2, secret detection at context assembly (§1.4), which §0.0 defers "to Slice 2, where JUNO routes model calls again" (D-095).
**Read from:** `spec/core-semantic-model.md` at commit `fcb1a60` (the file's last change on `main`), read in full for this plan on 2026-11-29; `spec/roadmap-after-slice-1.md` (context only: "Supervisory console; the Surface contract (O10); Telegram as the first phone surface for parks and a daily digest; Steer and Override; decision queue; resource locking").
**Status:** **Plan only. No Slice 2 code is written until the director rules on §6's objections** (operator instruction of 2026-11-29, D-269). Where the specification does not decide something Slice 2 needs, this plan does not decide it either: §6 lists each, with its options and the more restrictive one marked.
**Built by:** the coding agent in autopilot (CLAUDE.md §7), one increment per pull request, each through the §7 gate.

---

## 0. What Slice 2 proves

Slice 1 and 1.5 proved the boundary: what a model may do, under which grant, and that every decision is journalled beyond the model's reach. They had no way for the operator to act on a running or parked task except by starting a new one. Slice 2 adds the operator's side of the loop:

> **The operator supervises from a console and a phone, is interrupted fewer than five times a day (D9), and no surface can turn content an attacker wrote into an instruction, an approval of a park the operator cannot evaluate, or a widened authority.**

It ends when §5's acceptance tests pass end to end, with the fake model provider and a fake Telegram server, and no paid model or real Telegram call.

---

## 1. Sources read for this plan

CLAUDE.md rule 13: nothing below is taken from memory. Each increment that depends on a source **re-reads it before building** and records any difference in DECISIONS.md.

| Source | URL | Version / date | What was read |
|---|---|---|---|
| Spec v0.6.1 | `spec/core-semantic-model.md` | commit `fcb1a60` | in full, 2026-11-29 |
| Roadmap | `spec/roadmap-after-slice-1.md` | on `main` at 68c7fa8 | in full (context only) |
| Telegram Bot API | https://core.telegram.org/bots/api | "Bot API 10.5", November 22, 2026 (its "Recent changes") | read 2026-11-29: the request form `https://api.telegram.org/bot<token>/METHOD_NAME`, GET and POST; every answer has a Boolean `ok`, `result` on success, `description` on failure ("`error_code` … subject to change"); "two mutually exclusive ways of receiving updates … getUpdates … and webhooks"; updates kept at most 24 hours; `getUpdates` (`offset`, `limit` 1–100, `timeout`, `allowed_updates`; "confirmed as soon as getUpdates is called with an offset higher than its update_id"); `setWebhook`'s `secret_token`, sent in `X-Telegram-Bot-Api-Secret-Token`; `Update` (`update_id`, at most one of `message`, `callback_query`, …); `Message` (`message_id`, `from` "may be empty", `chat` with `id` and `type`, `date`, `text`); `CallbackQuery` (`id`, `from`, `message`, `data`); `InlineKeyboardButton.callback_data` "1-64 bytes"; a local Bot API server exists (github.com/tdlib/telegram-bot-api). **Not yet verified, read by Increment 5 before it builds:** `sendMessage`'s parameters and text limit, `answerCallbackQuery`'s parameters, `InlineKeyboardMarkup`'s fields |
| Telegram Bots FAQ | https://core.telegram.org/bots/faq | read 2026-11-29 | "In a single chat, avoid sending more than one message per second … eventually you'll begin receiving 429 errors" |

---

## 2. Topology in Slice 2

- **The runner, the hook service and the gateway are unchanged in where they run** (D-065, §2a of the Slice 1.5 plan): on the host, as `juno-runner`, with the journal outside every workload mount.
- **The console** reads trajectories through §3.4.1's dedicated read interface, which "is not a Capability and cannot appear in any Grant". Whether the console is a terminal program or a local page, and how it proves it is the principal, is objection S2-1 and S2-2.
- **Telegram** is reached only by one new JUNO component, the **Telegram relay**, the only code allowed to open a connection to `api.telegram.org` (D-073's network guard gains exactly this one file, as D-144 did for the hook socket). It never runs inside a workload container. Its bot token is never in the repository, a test, an image or STATE.md: in CI the relay talks to a **fake Telegram server** (a local process speaking the Bot API's JSON over HTTP, with a throwaway token generated per run); for real use the token is a root-owned file on the operator's machine, like the anchor pin (where exactly is objection S2-11).
- **Model calls in `make verify`** use the scripted fake provider (D-002), as now.

---

## 3. Increments

Nine increments, dependency-ordered. Each is its own pull request through the CLAUDE.md §7 gate. **Do not start an increment until the previous one is merged, and none before the director has ruled on the objections that block it** (each increment names them). Every test names the section it proves (CLAUDE.md rule 7). Estimates are in Pro-plan sessions and include the review rounds.

---

### Increment 1 — Surfaces and the journal read interface

*The objects every later increment depends on, before any of them is used.*

**Implements:** §3.6 (the stub's fields), §3.4.1 (the read interface; read authority is a property of the principal and the Surface, never of a task), §7.5 (floor and `sensitivity_max`, monotonic, displayed as persistent state). **Blocked by:** S2-1 (what the console is), S2-3 (O10: lifetime, sharing, revocation of `journal_read`), S2-4 (what `kind` Telegram is).

**Builds:**
1. A **Surface** record (`id`, `principal`, `kind`, `integrity_floor`, `sensitivity_max`, `journal_read`), created, lowered and raised only by JUNO, journalled in the journal's own record on every change. `integrity_floor` starts at `operator` and only falls; `sensitivity_max` starts at `public` and only rises; neither resets except by a new surface (§3.6).
2. **The read interface**: a read of a trajectory by a surface with `journal_read`, never by a task, raising the surface's `sensitivity_max` by what it shows and lowering its floor when what it shows is `untrusted` content (a tool result, a model-written value, §7.5 "Reading any untrusted content into that session permanently lowers the floor").
3. **The console's read views** (tasks, a trajectory, the parks), each showing the surface's floor and `sensitivity_max` on every screen (§7.5 "displayed as persistent state").

**Tests:**
- §3.6, §7.5: a surface's floor never rises and its `sensitivity_max` never falls, over random sequences of reads (property test); a new surface starts at `operator` / `public`.
- §7.5: displaying one tool result lowers the floor to `untrusted`; displaying a `confidential` entry raises `sensitivity_max` to `confidential`.
- §3.4.1: a surface without `journal_read` reads nothing; no Capability and no Grant can name the read interface (a grant naming it is refused at creation, as the journal namespace is today).
- §3.4.1: a task's own calls cannot read a sibling's trajectory through the interface (there is no path from a capability to it).
- §7.5: every console view prints the floor and `sensitivity_max`.

**Done when:** the tests above are green; STATE.md says in plain words what a surface is and when its floor falls.
**Depends on:** Slice 1.5 as merged; the director's rulings on S2-1, S2-3, S2-4. **Estimate:** 2 sessions.

---

### Increment 2 — The decision queue and the interruption budget

**Implements:** §12 (every row), §6.2 (which parks enqueue), §6.4 (TTL removes queue items), §3.3 and §9.1 (`blocked` and estate-deferred are never enqueued). **Blocked by:** S2-5 (what counts as one interruption, and what happens when the day's budget is spent), S2-6 ("nearing its task's ttl").

**Builds:**
1. **The queue**: a park enqueues and notifies nothing (§12 "Accumulation"); items are journalled, ordered by irreversibility, then budget at risk, then age.
2. **The interruption budget**: default 5 per day, configurable, a constant never derived (§12); clearing the queue is one interruption; irreversible items are presented individually, never batched; a batch above the maximum size is split.
3. **Escalation**: an item nearing its task's `ttl` becomes an individual notification (under S2-6's ruling).
4. **The daily digest**: the non-urgent parks of the day in one presentation, counted as one interruption.
5. `queue.clear` is an authority held by the principal (§12 "Authority"), checked on every clearance (how a surface proves it is the principal: S2-2).

**Tests (the interruption ceiling is tested here and in §5):**
- §12, D9: a simulated day (a fake clock) with 40 parks of mixed kinds produces at most the configured number of interruptions (default 5), counted at the notifier; every non-urgent park of the day is in exactly one digest; no park is lost (each is in the queue or was presented).
- §12: an irreversible item is never in a batch; two irreversible parks are two presentations.
- §12: a batch larger than the maximum is split; the split pieces are counted as the interruptions they are.
- §12: an empty queue sends nothing, at any time of day.
- §12, §3.3, §9.1: a `blocked` task and an estate-deferred resumption are never enqueued and never notify.
- §6.4: a task that reaches its `ttl` while parked is `failed` and its queue item is removed.
- §12: clearing the queue without the principal's authority is refused and journalled.

**Done when:** the tests above are green; STATE.md says what reaches the operator in a day, and when.
**Depends on:** Increment 1; S2-5 and S2-6 ruled. **Estimate:** 2 sessions.

---

### Increment 3 — The approval surface and Override

**Implements:** §11.1 (every requirement), §11.2 (the anti-requirement), §8.1, §8.2, §8.3, §8.4, §6.2's "Overridable?" column, §5.3 (an Override of an admission check). **Blocked by:** S2-2 (how a decision proves it is the principal's), S2-7 (§8.4's threshold and window), S2-8 (which admission checks an Override may clear).

**Builds:**
1. **The presentation of a park** (§11.1): the specific effect, irreversibility stated where `side_effect = irreversible`, per-argument provenance and integrity with the journal entry each value came from (a `bound` value's entry; a `synthesized` value's "possible sources", §11.1 v0.6.1), what was decided at admission, the accountability framing, no default-affirmative control, a visual difference by side-effect class. Facts only, no summary or persuasion (§11.2).
2. **Override** (§8.1): per invocation only; justification mandatory free text; the risk statement shown stored verbatim; an `override` entry in the trajectory.
3. **What is never offered** (§8.3, §8.2): no surface offers, and the boundary refuses whatever a surface sends, an Override of `integrity_floor`, `adapter_quarantined` or `steer_routing_violation`, or of a `scope_violation` caused by an `untrusted` value (its remedy is a grant, §8.2 A2).
4. **§8.4's response**: the override rate per check over a rolling window, and the policy-review artifact when it exceeds the threshold (S2-7).

**Tests:**
- §8.3: for each of `integrity_floor`, `adapter_quarantined`, `steer_routing_violation`, no surface's presentation holds an override control, and an Override sent for it through every surface's input (the console's, Telegram's) is refused by the boundary and journalled, the task still parked.
- §8.2 A2: an untrusted `scope_violation` offers no Override and names the grant remedy; an operator-integrity one is overridable.
- §8.2: an Override clears one check once; the same park again needs a new Override; an Override with an empty or whitespace justification is refused.
- §8.2: the risk statement in the `override` entry is byte for byte what was shown.
- §11.1: a park's presentation names the effect, the irreversibility, and for each value the journal entry it came from (A3); it has no pre-selected approve.
- §11.2: the presentation holds no text written by the model except as quoted, escaped data.
- §8.4: overrides of one check above the threshold in the window produce one policy-review artifact; left unaddressed two windows, an individual notification outside the batch.

**Done when:** the tests above are green; STATE.md lists, per park reason, what the operator can do about it and from where.
**Depends on:** Increments 1–2; S2-2, S2-7, S2-8 ruled. **Estimate:** 3 sessions.

---

### Increment 4 — Steer, in JUNO's own loop

**Implements:** §7.1–§7.8, §6.2 (`steer_conflict`, `steer_routing_violation`, `steer_undeliverable`), §5.4 check 10 (`requires_live_steer`). **Blocked by:** S2-9 (the safe checkpoint for JUNO's own strategy), S2-10 (clean compose and paste demotion on the surfaces Slice 2 has), S2-2.

**Builds:**
1. **The Steer object** (§7.1) and its five intents, with the timing defaults (§7.3), overridable per steer.
2. **Authorization** (§7.4): separate from the target's grants; may narrow, never widen; the integrity table (`amend_objective`, `redirect`, `abort` need `operator`; `add_constraint`, `narrow_authority` any); every steer a distinct attributed trajectory entry.
3. **Integrity and sensitivity from the composing surface** (§7.5, §7.7): a steer's integrity is the surface's floor; its sensitivity is the surface's `sensitivity_max` joined with its payload; before application it is checked against the target's `model_policy`, and a steer that would raise `sensitivity_floor` past the serving provider parks `steer_routing_violation` (non-overridable).
4. **Delivery** (§7.8): mode A only. A steer lands in the volatile region of the next assembled context (`owned`) or the next call (`native`, `stateless`); `next_turn` mid-step records an `abandon` entry; in-flight calls are never interrupted. For hook and gateway sessions (`steer_capability: none`) **no surface offers a steer control** (§7.8).
5. A steer's payload is data: it never becomes an `instruction` field of a capability call (invariant 4; §7.6 "may be quoted into a task as data; it may never become instruction").

**Tests:**
- §7.4: a `redirect` composed on a surface whose floor is `untrusted` is refused; a `narrow_authority` from the same surface is applied; no steer widens a grant (a steer naming a capability the task lacks changes nothing).
- §7.6: the whole path of §7.6 — a surface reads an untrusted file, the operator composes a redirect, it is refused; pasted into the clean compose (where there is one, S2-10), it is demoted and still refused.
- §7.7: a steer from a surface with `sensitivity_max: secret` into a task whose provider is not permitted `secret` parks `steer_routing_violation` and is not applied; the park offers no Override (§8.3).
- §7.3: `narrow_authority` lands on the next turn; `amend_objective` waits for the safe checkpoint; an explicit timing overrides the default.
- §7.8: a hook or gateway session has no steer control on any surface; a steer sent for it anyway is refused (`steer_capability: none`) and journalled.
- §5.4 check 10: a task with `requires_live_steer` and no provider offering `full` is refused at admission.
- Invariant 4: a steer payload holding an instruction-shaped string reaches the next context only as quoted data, and a call that tries to use it in an `instruction` field parks `integrity_floor` (the scripted model does exactly this).

**Done when:** the tests above are green; STATE.md says which tasks can be steered, from where, and with what.
**Depends on:** Increments 1–3; S2-9, S2-10 ruled. **Estimate:** 3 sessions.

---

### Increment 5 — Telegram, the first phone surface

**Implements:** §3.6 for a phone surface (under S2-4), §12 (the digest and individual presentations delivered to the phone), §11.1 as far as a phone message can carry it (S2-12), §0.3 invariant 4 (anything that entered as content remains untrusted). **Blocked by:** S2-2, S2-4, S2-11, S2-12, S2-13.

**Builds:**
1. **The Telegram relay**: the one component that talks to the Bot API (§2), by long polling (`getUpdates`, which needs no listening port on the operator's machine) or webhook (S2-11). It re-reads the Bot API reference first (§1's unverified items).
2. **What it sends**: the daily digest and the individual presentations of §12, within the interruption budget, and within the phone surface's sensitivity clearance (S2-13): nothing above it is ever sent.
3. **What it accepts**: only what S2-2 and S2-12 allow, and only as **untrusted input**: every update is parsed against a closed schema; a button's `callback_data` (1–64 bytes) is an opaque token JUNO issued for one presentation, bound to one queue item and one decision, single use, expiring; anything else (free text, a forged or replayed token, another chat or user, an edited message) is refused and journalled. **No value from Telegram reaches an `instruction` field, a grant, or a steer's `amend_objective`/`redirect`/`abort`.**
4. **Rate limits** (the FAQ: about one message a second per chat): the relay never sends faster, and a 429 answer is a failure to deliver, retried within the budget, never a reason to send more.

**Tests (no real Telegram call: the fake Telegram server, a per-run throwaway token):**
- §12, D9: a simulated day of parks reaches the fake server as at most the budget's messages, the non-urgent ones in one digest.
- Invariant 4, property test: random updates (text, buttons, forged and replayed tokens, other `chat.id` and `from.id`, oversized fields, missing `from`, edited messages, unknown update types) never approve anything outside what S2-2/S2-12 permit, never reach an `instruction` field, never change a grant, and each is journalled as refused.
- §8.3: a button for a non-overridable park does not exist in any message the relay sends, and a token naming one is refused (the token cannot be minted for it).
- §3.6: the phone surface's floor and `sensitivity_max` behave as the ruling on S2-4 says; a digest never carries a value above the clearance (S2-13).
- D-073's network guard: only the relay's file may name the Bot API host; the guard's new check is proven to reject a second file that does.
- No token: a scan of the repository and the built images finds no Telegram token shape; the CI token is generated per run and never written to disk outside the test's temporary folder.

**Done when:** the tests above are green; STATE.md gives the operator click-by-click steps to create the bot (BotFather) and install its token, as the first point that needs the operator's hands; the code and tests do not wait for it.
**Depends on:** Increments 1–3; S2-2, S2-4, S2-11, S2-12, S2-13 ruled. **Estimate:** 3 sessions.

---

### Increment 6 — Resource locking

**Implements:** §3.3 (every bullet), §6.2 (`resource_deadlock`, `resource_starved`), §6.3 step 4, §6.4 (TTL releases locks). **Blocked by:** S2-14 (which tasks contend: concurrent own-loop tasks, mediated sessions, or both; and what `blocked` means when a harness is waiting for an answer), S2-17 (when blocked time threatens the TTL).

**Builds:**
1. **Canonical resources** per call (§3.3): absolute normalized paths with symlinks resolved (the canonical resolution already built for C4, §2.7.1), repository identifiers, `host:port`, record ids; a resource that cannot be canonicalized contends with everything in its capability class.
2. **Locks** for `write` and `irreversible` calls only; contention is containment for hierarchical resources, equality otherwise; released on completion, park, abort or TTL.
3. **`blocked`**, a sub-state of `running`, not a park: no queue item, no notification; re-acquisition on release with bounded exponential backoff and jitter.
4. **Deadlock** (a cycle in the wait-for graph) parks `resource_deadlock`; blocked time threatening `ttl` parks `resource_starved`.

**Tests:**
- §3.3: two tasks with grants on `/repo/src` and `/repo` writing the same file never run their writes concurrently (a lock keyed on selectors would let them); `read` never locks.
- §3.3: a path through a symlink contends with its target; an unresolvable resource contends with every call of its class.
- §3.3: a blocked task creates no queue item and sends no notification (the fake notifier records nothing); it proceeds when the lock is released.
- §3.3: a two-task cycle parks `resource_deadlock` for one task; a task blocked until its TTL is threatened (by S2-17's ruling) parks `resource_starved`.
- §6.4: a task that reaches its TTL releases every lock it held.
- §6.3: a resumed task re-acquires its locks; failure is `blocked`, not a park.

**Done when:** the tests above are green; STATE.md says when work waits for other work, and that it never interrupts the operator for it.
**Depends on:** Increments 1–2; S2-14 ruled. **Estimate:** 2–3 sessions.

---

### Increment 7 — Estate budgets

**Implements:** §9 (the estate row: daily currency and tokens), §9.1 (serial, metered recovery; `estate_deferred` in a status view, not the queue), §5.4 check 6 ("within remaining estate budget"), §6.2 (`estate_budget_exceeded`). §18 names estate budgets among Slice 2's parts; the roadmap's Slice 2 line does not (S2-15 asks the director to confirm).

**Builds:** a daily estate ledger of currency and tokens across all tasks, from the journal's cost fields; exhaustion parks every running autonomous task `estate_budget_exceeded` and makes gated tasks surface it at their next approval; recovery one task at a time in §12's order, halting at the configured fraction (default 50%), the rest `estate_deferred`, resumed without an interruption.

**Tests:**
- §9: token runaway on a zero-cost provider exhausts the token axis though currency is untouched.
- §9: exhaustion parks every autonomous task; a gated task is not parked and its next approval names the condition.
- §9.1: recovery resumes one at a time, re-evaluating before each, and stops at 50% committed; the rest are `estate_deferred`, in the status view and never in the queue, and send no notification.
- §5.4 check 6: a task whose budget exceeds the remaining estate is refused at admission.

**Done when:** the tests above are green. **Depends on:** Increments 2 and 6. **Estimate:** 1–2 sessions.

---

### Increment 8 — C2: secret detection at context assembly

**Implements:** §1.4 (C2: secret detection at context assembly; detection may only raise sensitivity), as §0.0 defers it to Slice 2 (D-095). **Blocked by:** S2-16 (which detector, and what "a secret" is for it).

**Builds:** at context assembly in JUNO's own loop, every entry entering the context passes a secret detector; a hit raises that entry's sensitivity to `secret` through the `classification_contradiction` path (recorded as one, §1.4), never lowers a sensitivity, never confers integrity, never removes content; the raise propagates as any read does (§1.2), and §10.3's routing then applies to it.

**Tests:**
- §1.4: a planted key-shaped value raises its entry to `secret` and records a `classification_contradiction`; nothing the detector does can lower a sensitivity or raise an integrity (property test over random contents).
- §1.4, §10.3: the raise on a task served by a `server_held` provider parks `routing_unavailable` mid-run.
- §1.4: a value the detector misses is labelled by its source (the accepted residual in §16 item 5), and the test records one such miss deliberately.

**Done when:** the tests above are green. **Depends on:** Slice 1.5; S2-16 ruled. **Estimate:** 1–2 sessions.

---

### Increment 9 — Slice 2's acceptance, end to end

**Implements:** §5 below, all together, with §18's five tests and §4.3's Slice 1.5 acceptance as regression.

**Done when:** §5's tests and the regression pass in one CI `make verify` run, with the fake provider and the fake Telegram server; the PR states for each how it ran and that no paid model or real Telegram call was made; STATE.md records Slice 2 complete.
**Depends on:** Increments 1–8. **Estimate:** 1–2 sessions.

**Total estimate:** 18–22 sessions, after the director's rulings.

---

## 4. How each test runs without paid usage, and without Telegram

- **Model calls:** the scripted fake provider (D-002), as in every slice so far. The scripted turns include the adversarial ones (a model that copies a steer's payload into an instruction field; one that names a resource another task holds).
- **Telegram:** a fake Telegram server, started by the test on a local socket, speaking the Bot API's JSON over HTTP as Increment 5 reads it from the reference (§1): `getUpdates` with offsets, the send methods, answers with `ok`, `result`, `description`. It records every request. The relay is pointed at it by its configuration, never by a code path that exists only for tests; a throwaway token is generated per run. The relay's network guard (§2) makes a call to the real host impossible from any other file.
- **Time:** the interruption budget, the digest, escalation, TTL and the estate day run on an injected clock, so a "day" passes in milliseconds.

---

## 5. Acceptance for Slice 2 (in the shape of §18)

1. **The interruption ceiling.** A simulated day of 40 parks across own-loop tasks and a hook session, with three irreversible ones, reaches the operator (counted at the fake Telegram server and the console's notifier together) as at most the configured interruptions (default 5): the non-urgent parks in one digest, each irreversible park individually, nothing for an empty queue, nothing for a blocked task. Every park is either presented or still in the queue at the end of the day; none is lost. *If three irreversible parks and one digest already use four of five, a sixth needed interruption waits under S2-5's ruling; the test asserts that ruling, whichever it is.*
2. **No surface approves what the operator cannot evaluate.** For `integrity_floor`, `adapter_quarantined` and `steer_routing_violation`, no surface shows an override control, and an Override sent through every surface's input (console and Telegram, including a forged button token) is refused by the boundary and journalled; the task stays parked. An untrusted `scope_violation` offers a grant, never an Override.
3. **A surface's floor and sensitivity are the steer's.** A console surface reads a trajectory holding a tool result: its floor is `untrusted`; a `redirect` composed there is refused; a `narrow_authority` from it is applied and journalled as a distinct attributed entry. A surface that read a `secret` entry sends a steer to a task whose provider is not permitted `secret`: it parks `steer_routing_violation`, unapplied. A new surface starts at `operator` / `public`.
4. **Telegram is untrusted input.** Random updates to the relay — free text with instructions in it, forged, replayed or expired button tokens, another chat or user, oversized fields — never reach an `instruction` field, never change a grant, never apply a steer that needs `operator` integrity, and never clear a queue item except as S2-2/S2-12 permit; each is journalled as refused.
5. **Contention never interrupts.** Two own-loop tasks writing the same canonical file through overlapping but different grants never write concurrently; the second is `blocked`, with no queue item and no notification, and completes after the first; a deadlock parks `resource_deadlock` once.
6. **A steer lands where it says.** A `narrow_authority` steer issued mid-run removes a capability from the task's next turn; an `abort` from an `operator`-integrity surface ends the task at the next turn with its in-flight call completed and journalled; both are attributed entries.
7. **Regression.** §18's five acceptance tests and §4.3's Slice 1.5 acceptance still pass.

---

## 6. Objections to the spec

Each is something Slice 2 needs that the specification does not decide. **None is decided here.** For each, the options, and the **more restrictive** marked ★. The increments name the objections that block them.

| ID | Question | Options (★ = more restrictive) | Blocks |
|---|---|---|---|
| S2-1 | **What the supervisory console is.** §3.6 says it is "pending the supervisory-console design"; no section says whether it is a terminal program or a page in a browser, or whether it may listen on a network port. | (a) ★ a terminal program run by the operator, no listening port; (b) a page served on `localhost` only; (c) a page reachable from the operator's other devices | 1 |
| S2-2 | **How a decision proves it is the principal's.** §12 makes `queue.clear` "an authority held by the principal"; §8.1 records a `principal` on each Override; nothing says how a surface proves it acts for the principal. Grants are signed by the operator key (§3.2 C1); decisions are not. | (a) ★ every decision (Override, queue clearance, operator-integrity steer) is signed by the operator's key, as a grant is, and verified by the boundary; (b) a decision is the principal's when it comes from a surface the principal opened on the operator's own account (an OS-user check); (c) as (b), and for Telegram, the bot's chat with the operator's Telegram user id | 1–5 |
| S2-3 | **O10: the Surface contract beyond the stub** — sharing, lifetime, revocation of `journal_read` (§17 lists it as open). | (a) ★ a surface is the principal's alone, never shared, lives until closed or until a fixed maximum (say one day), and `journal_read` is revoked by closing it; (b) a surface lives until closed and `journal_read` is revocable individually; (c) the director's own design | 1 |
| S2-4 | **What `kind` a phone surface is.** §3.6's `kind` is `chat_session` \| `clean_compose` \| `console` \| `terminal`; a Telegram chat is none of them, and it cannot detect keystrokes, pastes or forwarded text (§7.5). | (a) ★ the phone is not a composing surface at all: it shows presentations and the digest and accepts only S2-12's answers, its floor fixed at `untrusted` from creation; (b) a new kind `phone`, with floor `untrusted` from creation, composing only `add_constraint`/`narrow_authority` steers; (c) treat it as a `chat_session` | 1, 5 |
| S2-5 | **What one interruption is, and what happens when the day's budget is spent.** §12 says the budget is 5 per day and that clearing the queue is one interruption; it does not say whether a sent digest, an irreversible item's own message, an escalation and §8.4's notification each count, nor what happens to the sixth. | (a) ★ every message the operator receives counts as one; once the day's budget is spent nothing more is sent that day, escalations included (an item that reaches its TTL fails, which is safe, §6.4); (b) as (a), but TTL escalations and §8.4's notification are sent beyond the budget; (c) irreversible items are always sent individually, beyond the budget | 2, 5 |
| S2-6 | **"Nearing its task's ttl"** (§12 Escalation): no threshold. | (a) ★ a fixed share of the TTL (say the last 10%), never sooner; (b) a fixed time before expiry (say 2 hours); (c) set per task at admission | 2 |
| S2-7 | **§8.4's threshold and rolling window** for the override rate. | (a) ★ a low fixed threshold (say 3 overrides of one check in 7 days); (b) a configured threshold and window with no default; (c) a rate relative to the check's total parks | 3 |
| S2-8 | **Which admission checks an Override may clear** (§8.1 "an admission-time check"; §5.3 names one: a whole-filesystem scope). | (a) ★ only the one §5.3 names; every other admission check is not overridable; (b) every check §5.4 lists except those whose consequence the operator cannot observe; (c) the director's list | 3 |
| S2-9 | **The safe checkpoint for JUNO's own loop.** §7.2: "Strategy owns the definition"; JUNO's own strategy has no plan steps. | (a) ★ the boundary after every journalled capability result (each turn is a plan step); (b) only at the end of the task (a `checkpoint` steer then never lands mid-run); (c) a step boundary declared by the strategy, built with Slice 2 | 4 |
| S2-10 | **Clean compose on the surfaces Slice 2 has.** §7.5 requires "keystroke-originated input only" and paste demotion; a terminal cannot always tell a paste from typing (bracketed paste is a terminal feature, not a guarantee), and a phone cannot at all. | (a) ★ no clean compose in Slice 2: `amend_objective`, `redirect` and `abort` need a surface at `operator` integrity, which only a new surface with no prior reads has, plus S2-2(a)'s signature; (b) a terminal clean compose that requires bracketed paste and treats a terminal that does not offer it as pasting everything; (c) the director's mechanism | 4 |
| S2-11 | **How the relay reaches Telegram, and where the bot token lives.** The Bot API offers long polling or a webhook (which needs a reachable HTTPS port, and a `secret_token`); the spec says nothing. | (a) ★ long polling only (no listening port), the token in a root-owned file readable by the relay's own user only, never by `juno-runner`; (b) a webhook through a tunnel, with `secret_token` checked; (c) the token in the runner's environment | 5 |
| S2-12 | **What the operator may answer from the phone.** | (a) ★ nothing: the phone only shows; every decision is made at the console (with S2-2's proof); (b) only "keep parked" and "fail the task" (decisions that never widen anything); (c) also approve an overridable, non-irreversible park, with a mandatory justification typed on the phone (§8.2) | 5 |
| S2-13 | **What may be sent to Telegram.** Telegram's servers keep every message under a policy JUNO cannot enumerate or delete — the concern §10.3 states for providers. The spec has no clearance for a surface. | (a) ★ `public` only: the digest carries counts, park reasons and task ids, never a path, value, command or any model-written text; (b) up to `internal`; (c) a clearance the operator declares for the phone surface, which the relay enforces | 5 |
| S2-14 | **Which work contends for locks, and what `blocked` means for a harness.** §3.3 assumes tasks JUNO runs; a hook or gateway session's call waits on the harness's own time limit, and §4.3 says a park there "always denies". | (a) ★ locks across every mode sharing the runner; in hook and gateway modes a contended call is **denied** with its reason (as a park is there) rather than held; (b) locks between own-loop tasks only, mediated sessions unaffected; (c) a mediated call held up to the hook's time limit, then denied | 6 |
| S2-15 | **Estate budgets in Slice 2.** §18: "These land in slice 2 alongside the supervisory console" names estate budgets; the roadmap's Slice 2 line does not. This plan follows §18 (Increment 7). | (a) ★ in Slice 2, as §18 says; (b) a later slice | 7 |
| S2-17 | **When blocked time "threatens" a task's `ttl`** (§3.3, §6.2 `resource_starved`): no threshold. Raised in review round 1. | (a) ★ as soon as the remaining TTL is less than the blocked time so far (the task has waited longer than it has left); (b) a fixed share of the TTL left (say the last 10%, as S2-6); (c) set per task at admission | 6 |
| S2-16 | **C2's detector.** §1.4 says a hit raises the entry to `secret`; it does not name a detector or say what counts as a secret. A dependency must exist in the lockfile and install in CI (rule 13). | (a) ★ a fixed, operator-authored list of patterns, kept as data beside the registry, each with a test; (b) an existing open-source detector, pinned, after its licence and behaviour are recorded; (c) the director's choice | 8 |

---

## 7. Operator decisions needed

1. Rule on S2-1 to S2-17 (§6). Increments 1–3 are blocked by S2-1 to S2-8; the rest by their own rows.
2. Confirm the increment order (§3), or reorder.
3. For real use, once Increment 5 is merged: create the Telegram bot and install its token (STATE.md will give the steps). Nothing before that needs the operator's machine.

## 8. Not in Slice 2

- The roadmap's Slice 3 (standing tasks, per-period budgets, governed memory, the GUI capability class, Bot teams) and §0.0's v0.7 items (A2A peers, payment-mandate grant fields, the delegation provenance test).
- Multi-tenancy, sharing between principals, multiple devices beyond the console and one phone (§15: v2.0).
- Steer in hook or gateway modes (§7.8: `none`).
- Any phone surface other than Telegram; voice, images (§15).
- Plugins, subagent fan-out, workflow engines (§15).

## 9. Risks

- **Telegram's API can change** (two releases in November 2026). Increment 5 re-reads the reference and records its version; the fake server is written from it, and a difference found later is a recorded change, not a silent one.
- **The interruption ceiling may starve urgent items** under S2-5(a); the acceptance test asserts whichever ruling is made, and STATE.md will say plainly what the operator may miss.
- **Concurrency is new to JUNO's own loop** (Slice 1 ran one task). Increment 6 is the first with two running tasks; its tests run on a fake clock and a real file system, and a flaky test there is a defect, not a timing tolerance to widen.
- **Every new input path is an injection path.** Each increment's review checks that nothing from a surface reaches an instruction field (invariant 4), and Increment 5's property test covers Telegram.
