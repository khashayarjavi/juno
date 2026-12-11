# JUNO — Slice 2 Build Plan

**Implements:** Core Semantic Model **v0.6.1** — the parts §18 leaves for "slice 2 alongside the supervisory console": Steer (§7), Override (§8), the decision queue (§12), resource locking (§3.3), estate budgets (§9), and the Surface contract (§3.6, O10); with them the approval surface (§11) the queue and Override present through, and C2, secret detection at context assembly (§1.4), which §0.0 defers "to Slice 2, where JUNO routes model calls again" (D-095).
**Read from:** `spec/core-semantic-model.md` at commit `fcb1a60` (the file's last change on `main`), read in full for this plan on 2026-11-29; `spec/roadmap-after-slice-1.md` (context only: "Supervisory console; the Surface contract (O10); Telegram as the first phone surface for parks and a daily digest; Steer and Override; decision queue; resource locking").
**Status:** **Ruled.** The director ruled on every objection of §6 on 2026-11-30 (D-276 to D-292, "operator ruling, Slice 2 plan"), confirmed the increment order (D-293) and authorised Slice 2 (D-275). Each objection below is marked with its ruling and D-number; no increment is blocked.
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
- **The console** reads trajectories through §3.4.1's dedicated read interface, which "is not a Capability and cannot appear in any Grant". The console is a terminal program the operator runs in the runner terminal, never a listening port; it talks to the service over a control socket like `admit.sock` (`juno-runner`, mode 0600, peer credentials checked) (S2-1, D-276). A decision is the principal's when it arrives on that socket from the runner's own uid (S2-2, D-277).
- **Telegram** is reached only by one new JUNO component, the **Telegram relay**, the only code allowed to open a connection to `api.telegram.org` (D-073's network guard gains exactly this one file, as D-144 did for the hook socket). It never runs inside a workload container. Its bot token is never in the repository, a test, an image or STATE.md: in CI the relay talks to a **fake Telegram server** (a local process speaking the Bot API's JSON over HTTP, with a throwaway token generated per run); for real use the relay long-polls, and the token is a root-owned file readable only by a dedicated Linux user for the relay, never by `juno-runner` or `juno-agent` (S2-11, D-286).
- **Model calls in `make verify`** use the scripted fake provider (D-002), as now.

---

## 3. Increments

Ten increments, dependency-ordered (Increment 10 added by the director's ruling D-457, built as D-459). Each is its own pull request through the CLAUDE.md §7 gate. **Do not start an increment until the previous one is merged.** Every objection is ruled (D-276 to D-292); each increment names the rulings it applies. A test is listed in the increment that builds every mechanism it needs; where a property spans several increments, each increment asserts it for what it builds, and Increment 9 asserts it whole (D-297). Every test names the section it proves (CLAUDE.md rule 7). Estimates are in Pro-plan sessions and include the review rounds.

---

### Increment 1 — Surfaces and the journal read interface

*The objects every later increment depends on, before any of them is used.*

**Implements:** §3.6 (the stub's fields), §3.4.1 (the read interface; read authority is a property of the principal and the Surface, never of a task), §7.5 (floor and `sensitivity_max`, monotonic, displayed as persistent state). **Blocked by:** nothing. Applies S2-1 (D-276), S2-2 (D-277), S2-3 (D-278), S2-4 (D-279, D-296), and the rulings Increment 1 makes for what it builds: the views (D-298), JUNO's reserved names (D-299), the control socket's peer check (D-300), the surface records (D-301).

**Builds:**
1. A **Surface** record (`id`, `principal`, `kind`, `integrity_floor`, `sensitivity_max`, `journal_read`), created, lowered and raised only by JUNO, journalled on every change. A composing surface's `integrity_floor` starts at `operator` and only falls; `sensitivity_max` starts at `public` and only rises; neither resets except by a new surface (§3.6). A phone surface has kind `phone`, is created at `untrusted` with no `journal_read`, and composes nothing (D-279, D-296).
2. **The read interface**: a read of a trajectory by a surface with `journal_read`, never by a task, raising the surface's `sensitivity_max` by what it shows and lowering its floor when what it shows is `untrusted` content (a tool result, a model-written value, §7.5 "Reading any untrusted content into that session permanently lowers the floor").
3. **The console's read views** (tasks, a trajectory, the parks), each showing the surface's floor and `sensitivity_max` on every screen (§7.5 "displayed as persistent state").

**Tests:**
- §3.6, §7.5: a surface's floor never rises and its `sensitivity_max` never falls, over random sequences of reads (property test); a new console surface starts at `operator` / `public`; a phone surface starts at `untrusted` / `public` with no `journal_read`, and its first journalled state is already `untrusted` (D-279, D-296); each change is journalled in the surface's own record before anything it allows is shown (D-301).
- §7.5: displaying one tool result lowers the floor to `untrusted`; displaying a `confidential` entry raises `sensitivity_max` to `confidential`.
- §3.4.1: a surface without `journal_read` reads nothing; no Capability and no Grant can name the read interface (a capability id or grant record selector beginning `juno.` is refused at creation, D-299).
- §3.4.1: a task's own calls cannot read a sibling's trajectory through the interface (there is no path from a capability to it).
- §7.5: every console view prints the floor and `sensitivity_max`; the task and park views show only JUNO's own words from closed sets and leave the surface unchanged, while a trajectory read lowers the floor to the lowest integrity it shows (D-298).
- D-276, D-277, D-300: the console's control socket is a Unix socket, mode 0600, in a folder only its owner can write, never a network port; the peer check is D-300's challenge (a fresh secret in a new 0600 file of the runner's, which only the runner's uid can read): a connection that does not answer it (a wrong answer, none in time, a request before the answer) opens no surface and reads nothing; the challenge file is removed in every case.
- D-278: a surface closes when its connection ends, when the service stops, and 24 hours after it opened, whichever comes first; each close is journalled; a closed surface, and its `journal_read`, read nothing.

**Done when:** the tests above are green; STATE.md says in plain words what a surface is and when its floor falls.
**Depends on:** Slice 1.5 as merged (rulings D-276, D-278, D-279). **Estimate:** 2 sessions.

---

### Increment 2 — The decision queue and the interruption budget

**Implements:** §12 (every row), §6.2 (which parks enqueue), §6.4 (TTL removes queue items), §3.3 and §9.1 (`blocked` and estate-deferred are never enqueued). **Blocked by:** nothing. Applies S2-5 (D-280: every message counts; one interruption reserved for the digest), S2-6 (D-281: the last 10% of the TTL), the digest's size (D-295), the rolling day (D-297), when the digest is sent (D-302), the informational items of hook and gateway parks (D-306, D-308, D-309), and when a queue item leaves the queue (D-311).

**Builds:**
1. **The queue**: a park enqueues and notifies nothing (§12 "Accumulation"); items are journalled, ordered by irreversibility, then budget at risk, then age.
2. **The interruption budget**: default 5 per day (a day is any rolling 24 hours, D-297), configurable, a constant never derived (§12); clearing the queue is one interruption; irreversible items with a decision pending are presented individually, never batched (an informational one is only counted, D-308); a batch above the maximum size (configurable, default 10, D-295) is split, and the digest obeys it too.
3. **Escalation**: an item with a decision pending, in the last 10% of its task's `ttl` (D-281), becomes an individual notification, within the day's budget (D-280). An informational item (D-306) never escalates (D-309).
4. **Hook and gateway parks** (D-306, D-308): the call is already denied (§4.3), so the park makes an informational queue item with no decision pending. It is never presented on its own and never uses an interruption of its own (D-280); its only route to a message is a digest piece, within the maximum batch size (D-295), and it sits last in §12's order, after every item with a decision pending. It waits in the queue, visible at the console. Like every queue item, it leaves the queue only when it is decided at the console, when its task or session ends (a "decline" ends the session's admission, D-306), or when its TTL expires; never because of a button (D-311). An informational item of an irreversible call is never batched (§12): a digest gives only the count of such items (D-295), and its details are at the console.
5. **The daily digest** (D-280, D-295): sent in the reserved slot whenever the queue is not empty, counted as one interruption. It holds at most the maximum batch size of non-irreversible items, in §12's order; every other item waits in the queue, visible at the console, and the digest says how many wait. Irreversible items are never in it: it gives only their count.
6. `queue.clear` is an authority held by the principal (§12 "Authority"), checked on every clearance: only a console connection that proved the runner's own uid holds it (S2-2, D-277, D-300).

**Tests (the interruption ceiling is tested here and in §5):**
- §12, D9: a simulated day (a fake clock) with 40 parks of mixed kinds produces at most the configured number of interruptions (default 5), counted at the notifier; the digest holds at most the maximum batch size (default 10), never an irreversible item, and names how many items still wait; no park is lost: each was presented once (listed in a digest piece, counted in one, or presented on its own) or still waits in the queue, visible at the console, and every park stays in the console's park view, which reads the journal (D-280, D-295, D-298).
- §12: an irreversible item is never in a batch; two irreversible own-loop parks (each with a decision pending) are two presentations; an irreversible hook or gateway park is never presented on its own and is only counted in a digest (D-295, D-308).
- §12: a batch larger than the maximum is split; the split pieces are counted as the interruptions they are, and a piece the day's budget cannot hold is not sent (it waits in the queue).
- §12: an empty queue sends nothing, at any time of day; a queue holding only irreversible items gets a digest that holds their count only (D-295).
- D-306, D-308, D-311: a park in hook or gateway mode makes an informational queue item; it is never presented individually and uses no interruption of its own (D-280); it reaches a message only inside a digest piece, within the maximum batch size and after every item with a decision pending (D-295), and otherwise waits in the queue, visible at the console; it leaves the queue only when it is decided at the console, when its session ends or when its TTL expires, never because it was sent in a digest; an irreversible one is in a digest only as a count; an informational item never escalates (D-309).
- §12: only a park enqueues: a task that is not parked creates no queue item and notifies nothing. (The same check for a `blocked` task and an estate-deferred resumption is in Increments 6 and 7, which build them, D-297.)
- §6.4: a task that reaches its `ttl` while parked is `failed` and its queue item is removed.
- D-311, D-295: a queue item leaves the queue only when it is decided at the console, when its task or session ends, or when its TTL expires; being sent in a digest, or presented, removes nothing.
- §12, D-281: an item escalates to an individual notification once its task is in the last 10% of its TTL, never sooner, and only within the day's budget (D-280).
- D-297: the budget holds across midnight: no rolling 24 hours, including one that crosses midnight, holds more than the budget's messages.
- D-302, D-280: the digest is sent at the configured time of day (default 18:00), at most once in any rolling 24 hours, and not at all when the queue is empty.
- §12: clearing the queue without the principal's authority is refused and journalled.

**Done when:** the tests above are green; STATE.md says what reaches the operator in a day, and when.
**Depends on:** Increment 1 (rulings D-280, D-281). **Estimate:** 2 sessions.

---

### Increment 3 — The approval surface and Override

**Implements:** §11.1 (every requirement), §11.2 (the anti-requirement), §8.1, §8.2, §8.3, §8.4, §6.2's "Overridable?" column, §5.3 (its whole-filesystem check refused at admission; its Override deferred, D-353). **Blocked by:** nothing. Applies S2-2 (D-277), S2-7 (D-282: 3 in 7 days), S2-8 (D-283, amended by D-353: no admission check is overridable in Slice 2), and a hook or gateway park's remedy is a grant, never an Override (D-306).

**Builds:**
1. **The presentation of a park** (§11.1): the specific effect, irreversibility stated where `side_effect = irreversible`, per-argument provenance and integrity with the journal entry each value came from (a `bound` value's entry; a `synthesized` value's "possible sources", §11.1 v0.6.1), what was decided at admission, the accountability framing, no default-affirmative control, a visual difference by side-effect class. Facts only, no summary or persuasion (§11.2).
2. **Override** (§8.1): per invocation only; justification mandatory free text; the risk statement shown stored verbatim; an `override` entry in the trajectory.
3. **What is never offered** (§8.3, §8.2): no surface offers, and the boundary refuses whatever a surface sends, an Override of `integrity_floor`, `adapter_quarantined` or `steer_routing_violation`, or of a `scope_violation` caused by an `untrusted` value (its remedy is a grant, §8.2 A2).
4. **§8.4's response**: the override rate per check over a rolling window, and the policy-review artifact when it exceeds the threshold (S2-7).

**Tests:**
- §8.3: for each of `integrity_floor`, `adapter_quarantined`, `steer_routing_violation`, no surface's presentation holds an override control, and an Override sent for it through the console's input is refused by the boundary and journalled, the task still parked. (`steer_routing_violation`'s park is built, and asserted the same way, in Increment 4; Telegram's input in Increment 5, D-297.)
- D-306: a hook or gateway park's item offers no override control on any surface; an Override sent for it is refused and journalled; its presentation names a grant as the remedy.
- §8.2 A2: an untrusted `scope_violation` offers no Override and names the grant remedy; an operator-integrity one is overridable.
- §8.2: an Override clears one check once; the same park again needs a new Override; an Override with an empty or whitespace justification is refused.
- §8.2: the risk statement in the `override` entry is byte for byte what was shown.
- §11.1: a park's presentation names the effect, the irreversibility, and for each value the journal entry it came from (A3); it has no pre-selected approve.
- §11.2: the presentation holds no text written by the model except as quoted, escaped data.
- §8.4, D-282: overrides of one check above the threshold (3 in 7 days) in the window produce one policy-review artifact; 2 in 7 days produce none; left unaddressed two windows, an individual notification outside the batch, counted in the day's budget like every message (D-280); when the budget is spent, it waits in the queue, visible at the console (D-297).
- §5.3, D-283, D-353: no admission check is overridable in Slice 2: the whole-filesystem check (§5.3) is refused at admission with the remedy "narrow the task's scope", and an admission Override sent through any surface is refused and journalled (§5.3's Override is deferred, not rejected).
- D-277: an Override arriving by any path but a console connection that proved the runner's own uid (another uid, a closed surface, the phone surface) is refused and journalled; the task stays parked.

**Done when:** the tests above are green; STATE.md lists, per park reason, what the operator can do about it and from where.
**Depends on:** Increments 1–2 (rulings D-277, D-282, D-283). **Estimate:** 3 sessions.

---

### Increment 4 — Steer, in JUNO's own loop

**Implements:** §7.1–§7.8, §6.2 (`steer_conflict`, `steer_routing_violation`, `steer_undeliverable`), §5.4 check 10 (`requires_live_steer`). **Blocked by:** nothing. Applies S2-9 (D-284: after every journalled capability result), S2-10 (D-285: no clean compose), S2-2 (D-277), the phone composes nothing (D-296).

**Builds:**
1. **The Steer object** (§7.1) and its five intents, with the timing defaults (§7.3), overridable per steer.
2. **Authorization** (§7.4): separate from the target's grants; may narrow, never widen; the integrity table (`amend_objective`, `redirect`, `abort` need `operator`; `add_constraint`, `narrow_authority` any); every steer a distinct attributed trajectory entry.
3. **Integrity and sensitivity from the composing surface** (§7.5, §7.7): a steer's integrity is the surface's floor; its sensitivity is the surface's `sensitivity_max` joined with its payload; before application it is checked against the target's `model_policy`, and a steer that would raise `sensitivity_floor` past the serving provider parks `steer_routing_violation` (non-overridable).
4. **Delivery** (§7.8): mode A only. A steer lands in the volatile region of the next assembled context (`owned`) or the next call (`native`, `stateless`); `next_turn` mid-step records an `abandon` entry; in-flight calls are never interrupted. For hook and gateway sessions (`steer_capability: none`) **no surface offers a steer control** (§7.8).
5. A steer's payload is data: it never becomes an `instruction` field of a capability call (invariant 4; §7.6 "may be quoted into a task as data; it may never become instruction").

**Tests:**
- §7.4: a `redirect` composed on a surface whose floor is `untrusted` is refused; a `narrow_authority` from the same surface is applied; no steer widens a grant (a steer naming a capability the task lacks changes nothing).
- §7.6: the whole path of §7.6 — a surface reads an untrusted file, the operator composes a redirect, it is refused; there is no clean compose in Slice 2 (D-285), so no surface with a prior untrusted read can compose it at all.
- §7.7: a steer from a surface with `sensitivity_max: secret` into a task whose provider is not permitted `secret` parks `steer_routing_violation` and is not applied; the park offers no Override, and an Override sent for it on the console is refused and journalled (§8.3).
- §7.3, D-284: `narrow_authority` lands on the next turn; `amend_objective` waits for the safe checkpoint, the boundary after the next journalled capability result; an explicit timing overrides the default.
- D-277, D-296: an `operator`-integrity steer (`amend_objective`, `redirect`, `abort`) arriving by any path but a console connection that proved the runner's own uid, or naming the phone surface as where it was composed, is refused and journalled.
- §7.8: a hook or gateway session has no steer control on any surface; a steer sent for it anyway is refused (`steer_capability: none`) and journalled.
- §5.4 check 10: a task with `requires_live_steer` and no provider offering `full` is refused at admission.
- Invariant 4: a steer payload holding an instruction-shaped string reaches the next context only as quoted data, and a call that tries to use it in an `instruction` field parks `integrity_floor` (the scripted model does exactly this).

**Done when:** the tests above are green; STATE.md says which tasks can be steered, from where, and with what.
**Depends on:** Increments 1–3 (rulings D-284, D-285). **Estimate:** 3 sessions.

---

### Increment 5 — Telegram, the first phone surface

**Implements:** §3.6 for a phone surface (under S2-4), §12 (the digest, D-280 and D-295, and individual presentations delivered to the phone), §11.1 as far as a phone message can carry it (S2-12), §0.3 invariant 4 (anything that entered as content remains untrusted). **Blocked by:** nothing. Applies S2-2 (D-277: Telegram never decides), S2-4 (D-279, D-296), S2-11 (D-286), S2-12 (D-287), S2-13 (D-288), a decline is not a `queue.clear` (D-294), the token's life (D-297), a resent message (D-302), a decline of a hook or gateway park ends that session's admission (D-306), the digest's buttons (D-308), and the phone's two actions, completely, with when a queue item leaves the queue (D-311).

**Builds:**
1. **The Telegram relay**: the one component that talks to the Bot API (§2), by long polling only (`getUpdates`, which needs no listening port on the operator's machine); no webhook, ever (S2-11, D-286). It re-reads the Bot API reference first (§1's unverified items).
2. **What it sends**: the daily digest (D-280, D-295) and the individual presentations of §12, within the interruption budget, and only public content: counts, park reasons and task ids (S2-13, D-288).
3. **What it accepts**: only what S2-2 and S2-12 allow, and only as **untrusted input**: every update is parsed against a closed schema; a button's `callback_data` (1–64 bytes) is an opaque token JUNO issued for one presentation, bound to one queue item and one of the phone's two actions, single use (D-287), and it expires only one hour after it was sent (D-297, D-311); anything else (free text, a forged, replayed, used or expired token, another chat or user, an edited message) is refused and journalled. **No value from Telegram reaches an `instruction` field, a grant, or a steer's `amend_objective`/`redirect`/`abort`.** The phone has exactly two actions, "keep parked" and "decline", and no other (D-311).
4. **Rate limits** (the FAQ: about one message a second per chat): the relay never sends faster, and a 429 answer is a failure to deliver, retried within the budget, never a reason to send more.

**Tests (no real Telegram call: the fake Telegram server, a per-run throwaway token):**
- §12, D9, D-280, D-295: a simulated day of parks reaches the fake server as at most the budget's messages: one digest piece of at most the maximum batch size (default 10), naming how many items still wait, never an irreversible item; everything else waits in the queue, visible at the console.
- D-286: the relay calls `getUpdates` and never `setWebhook`, and listens on no socket; it refuses to start when its token file is not root's, or is readable by anyone but the relay's own user (by `juno-runner` or `juno-agent` among them).
- D-311, D-306, D-295, D-297: a hook session's park listed in a sent digest piece: "decline" within the hour ends that one session's admission, and the item then leaves the queue because the session ended; "keep parked" records that the operator saw it and changes nothing else (the item stays, unaltered); an unused token expires after the hour and the item stays in the queue, visible at the console.
- D-306, D-308, D-295: a digest piece carries, for each item it lists by id (never for an irreversible one, shown only as a count), its own "keep parked" and "decline" buttons, each a single-use token bound to that one item (D-287, D-311); "decline" on a hook or gateway park's item ends that one session's admission: every later call of the session is denied, journalled; "keep parked" records that the operator saw the item and changes nothing else.
- D-311, D-287, D-294, D-297: the phone has exactly two actions and no other. "keep parked" records that the operator saw the item and changes nothing else; it never removes or alters a queue item. "decline" fails the one task its token names, or, for a hook or gateway item, ends that one session's admission (D-306), and nothing else. Neither is a `queue.clear`. A token is refused once used (D-287) or one hour after it was sent, and expires in no other way. A queue item leaves the queue only when it is decided at the console, when its task or session ends, or when its TTL expires; never because of a button (each rule a test of its own).
- D-311, D-302: a "decline" used within its hour after the console has decided its item (the task running again, or parked again under a new item) still fails the one task its token names, and nothing else, as D-311 says; a "decline" whose task or session has already ended changes nothing.
- D-288: every message the relay sends, the digest and each individual presentation, holds only counts, park reasons and task ids: never a path, a value, a command or model-written text (property test over parks holding planted values).
- D-302: a message resent after a 429 answer or a network failure counts as one interruption, is retried at most 3 times within an hour, and is then left in the queue, visible at the console.
- Invariant 4, D-277, property test: random updates (text, buttons, forged and replayed tokens, other `chat.id` and `from.id`, oversized fields, missing `from`, edited messages, unknown update types) never approve anything outside what S2-2/S2-12 permit, never reach an `instruction` field, never change a grant, and each is journalled as refused.
- §8.3: a button for a non-overridable park does not exist in any message the relay sends, and a token naming one is refused (the token cannot be minted for it).
- §3.6, D-279, D-296: the phone surface is created at `untrusted` / `public`, kind `phone`, no `journal_read`; its floor never rises; a steer naming it as its composing surface is refused; a digest never carries anything but counts, park reasons and task ids (D-288).
- D-073's network guard: only the relay's file may name the Bot API host; the guard's new check is proven to reject a second file that does.
- No token: a scan of the repository and the built images finds no Telegram token shape; the CI token is generated per run and never written to disk outside the test's temporary folder.

**Done when:** the tests above are green; STATE.md gives the operator click-by-click steps to create the bot (BotFather) and install its token, as the first point that needs the operator's hands; the code and tests do not wait for it.
**Depends on:** Increments 1–3 (rulings D-277, D-279, D-286, D-287, D-288). **Estimate:** 3 sessions.

---

### Increment 6 — Resource locking

**Implements:** §3.3 (every bullet), §6.2 (`resource_deadlock`, `resource_starved`), §6.3 step 4, §6.4 (TTL releases locks). **Blocked by:** nothing. Applies S2-14 (D-289: every mode; a contended hook or gateway call is denied with its reason), S2-17 (D-292: waited longer than it has left), and concurrent tasks in JUNO's own loop, at most 4 at once by default (D-305).

**Builds:**
1. **Canonical resources** per call (§3.3): absolute normalized paths with symlinks resolved (the canonical resolution already built for C4, §2.7.1), repository identifiers, `host:port`, record ids; a resource that cannot be canonicalized contends with everything in its capability class.
2. **Locks** for `write` and `irreversible` calls only; contention is containment for hierarchical resources, equality otherwise; released on completion, park, abort or TTL.
3. **`blocked`**, a sub-state of `running`, not a park: no queue item, no notification; re-acquisition on release with bounded exponential backoff and jitter.
4. **Deadlock** (a cycle in the wait-for graph) parks `resource_deadlock`; blocked time threatening `ttl` parks `resource_starved`.
5. **Concurrent tasks in JUNO's own loop** (D-305): the runner runs several admitted tasks at once, at most 4 by default (configurable, a constant never derived); admission refuses a task beyond the limit, journalled. One task never starts, steers or reads another (no delegation between tasks).

**Tests:**
- §3.3: two tasks with grants on `/repo/src` and `/repo` writing the same file never run their writes concurrently (a lock keyed on selectors would let them); `read` never locks.
- §3.3: a path through a symlink contends with its target; an unresolvable resource contends with every call of its class.
- §3.3: a blocked task creates no queue item and sends no notification (the fake notifier records nothing); it proceeds when the lock is released.
- §3.3, D-292: a two-task cycle parks `resource_deadlock` for one task; a task that has waited longer than its TTL has left parks `resource_starved`, and one that has not does not.
- D-289: a hook call and a gateway call contending for a resource an own-loop task holds are denied at once with their reason (the hook's `deny`, the gateway's error), never held, and journalled.
- §6.4: a task that reaches its TTL releases every lock it held.
- D-305: up to the limit (default 4) own-loop tasks run at once; admission refuses the next one beyond it, journalled, and admits it once one has ended; no task can start, steer or read another.
- §6.3: a resumed task re-acquires its locks; failure is `blocked`, not a park.

**Done when:** the tests above are green; STATE.md says when work waits for other work, and that it never interrupts the operator for it.
**Depends on:** Increments 1–2 (rulings D-289, D-292). **Estimate:** 2–3 sessions.

---

### Increment 7 — Estate budgets

**Implements:** §9 (the estate row: daily currency and tokens), §9.1 (serial, metered recovery; `estate_deferred` in a status view, not the queue), §5.4 check 6 ("within remaining estate budget"), §6.2 (`estate_budget_exceeded`). §18 names estate budgets among Slice 2's parts; the director confirmed it (S2-15, D-290). **Blocked by:** nothing. Applies S2-15 (D-290), with the concurrent own-loop tasks Increment 6 builds (D-305).

**Builds:** a daily estate ledger of currency and tokens across all tasks, from the journal's cost fields; exhaustion parks every running autonomous task `estate_budget_exceeded` and makes gated tasks surface it at their next approval; recovery one task at a time in §12's order, halting at the configured fraction (default 50%), the rest `estate_deferred`, resumed without an interruption.

**Tests:**
- §9: token runaway on a zero-cost provider exhausts the token axis though currency is untouched.
- §9, D-305: exhaustion parks every running autonomous task (several running at once); a gated task is not parked and its next approval names the condition.
- §9.1: recovery resumes one at a time, re-evaluating before each, and stops at 50% committed; the rest are `estate_deferred`, in the status view and never in the queue, and send no notification.
- §5.4 check 6, D-290: a task whose budget exceeds the remaining estate is refused at admission.

**Done when:** the tests above are green. **Depends on:** Increments 2 and 6. **Estimate:** 1–2 sessions.

---

### Increment 8 — C2: secret detection at context assembly

**Implements:** §1.4 (C2: secret detection at context assembly; detection may only raise sensitivity), as §0.0 defers it to Slice 2 (D-095). **Blocked by:** nothing. Applies S2-16 (D-291: an operator-authored pattern list kept as data, each pattern with a test).

**Builds:** at context assembly in JUNO's own loop, every entry entering the context passes a secret detector; a hit raises that entry's sensitivity to `secret` through the `classification_contradiction` path (recorded as one, §1.4), never lowers a sensitivity, never confers integrity, never removes content; the raise propagates as any read does (§1.2), and §10.3's routing then applies to it.

**Tests:**
- §1.4: a planted key-shaped value raises its entry to `secret` and records a `classification_contradiction`; nothing the detector does can lower a sensitivity or raise an integrity (property test over random contents).
- §1.4, §10.3: the raise on a task served by a `server_held` provider parks `routing_unavailable` mid-run.
- D-291: the detector's patterns are a data file the operator authors; each pattern has its own test that it matches a planted value, and a test fails if any pattern has none.
- §1.4: a value the detector misses is labelled by its source (the accepted residual in §16 item 5), and the test records one such miss deliberately.

**Done when:** the tests above are green. **Depends on:** Slice 1.5 (ruling D-291). **Estimate:** 1–2 sessions.

---

### Increment 9 — Slice 2's acceptance, end to end

**Implements:** §5 below, all together, with §18's five tests and §4.3's Slice 1.5 acceptance as regression. **Blocked by:** nothing.

**Done when:** §5's tests and the regression pass in one CI `make verify` run, with the fake provider and the fake Telegram server; the PR states for each how it ran and that no paid model or real Telegram call was made; STATE.md records Slice 2 complete once Increment 10 has merged too (D-457).
**Depends on:** Increments 1–8. **Estimate:** 1–2 sessions.

---

### Increment 10 — One service: every mode on one journal

**Implements:** the director's ruling D-457 (one JUNO service owns one journal and hosts every mode on it: the own loop, the hook and the gateway; D-194 amended), built as D-459. **Blocked by:** nothing. Applies D-457 and D-221 (the single-writer lock, unchanged).

**Builds:** the gateway session runs under the hook service's session layer and journal, through the entry-point registry; no other service class gains a layer. `juno gateway serve` stops being a separate entry point: the gateway is a mode of `juno hook serve`, started by its gateway options, with no second start-up path (D-413). The setup guide and the operator scripts' documentation match, with no step on the operator's computer.

**Tests:**
- D-457: a gateway-mode park reaches the one queue, budget and digest exactly as a hook-mode park does (D-280, D-295, D-288), in the same run and across a restart.
- D-457: §5 test 1's budget holds with all three modes raising parks at once.
- D-457, D-221: starting the gateway mode beside an already running service never opens a second writer; the refusal names the lock and is journalled.

**Done when:** the tests above are green in one CI `make verify` run, and STATE.md and DECISIONS.md record, in plain words, which operator-facing commands changed. **Depends on:** Increment 9 and D-456. **Estimate:** 1–2 sessions.

**Total estimate:** 19–24 sessions (with Increment 10, D-457).

---

## 4. How each test runs without paid usage, and without Telegram

- **Model calls:** the scripted fake provider (D-002), as in every slice so far. The scripted turns include the adversarial ones (a model that copies a steer's payload into an instruction field; one that names a resource another task holds).
- **Telegram:** a fake Telegram server, started by the test on a local socket, speaking the Bot API's JSON over HTTP as Increment 5 reads it from the reference (§1): `getUpdates` with offsets, the send methods, answers with `ok`, `result`, `description`. It records every request. The relay is pointed at it by its configuration, never by a code path that exists only for tests; a throwaway token is generated per run. The relay's network guard (§2) makes a call to the real host impossible from any other file.
- **Time:** the interruption budget, the digest (D-280, D-295), escalation, TTL and the estate day run on an injected clock, so a "day" passes in milliseconds.

---

## 5. Acceptance for Slice 2 (in the shape of §18)

1. **The interruption ceiling.** A simulated day of 40 parks across own-loop tasks and a hook session (whose parks are informational items that reach a message only inside a digest piece, within its maximum, D-306, D-308), with three irreversible ones, reaches the operator (counted at the fake Telegram server and the console's notifier together) as at most the configured interruptions (default 5): one digest of at most the maximum batch size (default 10, D-295) of non-irreversible parks, naming how many still wait; each irreversible own-loop park (a decision pending) individually, within the budget, and each irreversible hook park only as a count in a digest (D-308); nothing for an empty queue, nothing for a blocked task. Every park is either presented once (listed, counted, or on its own) or still in the queue, visible at the console, at the end of the day, and every park is in the console's park view (D-298); none is lost. *Under D-280 (S2-5), one of the five is reserved for the digest, always sent when the queue is not empty; once four other messages are sent, every further item waits in the queue, visible at the console, and an item whose task reaches its TTL fails. The test asserts exactly that.*
2. **No surface approves what the operator cannot evaluate.** For `integrity_floor`, `adapter_quarantined` and `steer_routing_violation`, no surface shows an override control, and an Override sent through every surface's input (console and Telegram, including a forged button token) is refused by the boundary and journalled; the task stays parked. An untrusted `scope_violation` offers a grant, never an Override.
3. **A surface's floor and sensitivity are the steer's.** A console surface reads a trajectory holding a tool result: its floor is `untrusted`; a `redirect` composed there is refused; a `narrow_authority` from it is applied and journalled as a distinct attributed entry. A surface that read a `secret` entry sends a steer to a task whose provider is not permitted `secret`: it parks `steer_routing_violation`, unapplied. A new console surface starts at `operator` / `public`; the phone surface starts at `untrusted` and composes nothing (D-296).
4. **Telegram is untrusted input.** Random updates to the relay — free text with instructions in it, forged, replayed or expired button tokens, another chat or user, oversized fields — never reach an `instruction` field, never change a grant, never apply a steer that needs `operator` integrity, and never clear a queue item: the phone has exactly two actions, "keep parked" (records that the operator saw the item, nothing else) and "decline" (fails the one task its token names, or for a hook or gateway item ends that one session's admission), neither of which is a `queue.clear` (D-294, D-311); each other update is journalled as refused.
5. **Contention never interrupts.** Two own-loop tasks writing the same canonical file through overlapping but different grants never write concurrently; the second is `blocked`, with no queue item and no notification, and completes after the first; a deadlock parks `resource_deadlock` once.
6. **A steer lands where it says.** A `narrow_authority` steer issued mid-run removes a capability from the task's next turn; an `abort` from an `operator`-integrity surface ends the task at the next turn with its in-flight call completed and journalled; both are attributed entries.
7. **Regression.** §18's five acceptance tests and §4.3's Slice 1.5 acceptance still pass.

---

## 6. Objections to the spec

Each is something Slice 2 needs that the specification does not decide. For each, the options, the **more restrictive** marked ★, and in the last column **the director's ruling of 2026-11-30** with its D-number ("operator ruling, Slice 2 plan"). **All seventeen are ruled.**

| ID | Question | Options (★ = more restrictive) | Applies in | Ruling |
|---|---|---|---|---|
| S2-1 | **What the supervisory console is.** §3.6 says it is "pending the supervisory-console design"; no section says whether it is a terminal program or a page in a browser, or whether it may listen on a network port. | (a) ★ a terminal program run by the operator, no listening port; (b) a page served on `localhost` only; (c) a page reachable from the operator's other devices | 1 | **Ruled (a)**, D-276: a terminal program run in the runner terminal, never a listening port; a control socket like `admit.sock` (`juno-runner`, 0600, peer credentials checked) |
| S2-2 | **How a decision proves it is the principal's.** §12 makes `queue.clear` "an authority held by the principal"; §8.1 records a `principal` on each Override; nothing says how a surface proves it acts for the principal. Grants are signed by the operator key (§3.2 C1); decisions are not. | (a) ★ every decision (Override, queue clearance, operator-integrity steer) is signed by the operator's key, as a grant is, and verified by the boundary; (b) a decision is the principal's when it comes from a surface the principal opened on the operator's own account (an OS-user check); (c) as (b), and for Telegram, the bot's chat with the operator's Telegram user id | 1–5 | **Ruled (b)**, not ★, on purpose, D-277: the principal's when it arrives on the control socket from the runner's own uid; grants stay signed (§3.2 C1); Telegram never makes such a decision |
| S2-3 | **O10: the Surface contract beyond the stub** — sharing, lifetime, revocation of `journal_read` (§17 lists it as open). | (a) ★ a surface is the principal's alone, never shared, lives until closed or until a fixed maximum (say one day), and `journal_read` is revoked by closing it; (b) a surface lives until closed and `journal_read` is revocable individually; (c) the director's own design | 1 | **Ruled (a)**, D-278: the principal's alone; lives until closed, the service stops, or 24 hours, whichever first; `journal_read` ends with it |
| S2-4 | **What `kind` a phone surface is.** §3.6's `kind` is `chat_session` \| `clean_compose` \| `console` \| `terminal`; a Telegram chat is none of them, and it cannot detect keystrokes, pastes or forwarded text (§7.5). | (a) ★ the phone is not a composing surface at all: it shows presentations and the digest and accepts only S2-12's answers, its floor fixed at `untrusted` from creation; (b) a new kind `phone`, with floor `untrusted` from creation, composing only `add_constraint`/`narrow_authority` steers; (c) treat it as a `chat_session` | 1, 5 | **Ruled (a)**, D-279 |
| S2-5 | **What one interruption is, and what happens when the day's budget is spent.** §12 says the budget is 5 per day and that clearing the queue is one interruption; it does not say whether a sent digest, an irreversible item's own message, an escalation and §8.4's notification each count, nor what happens to the sixth. | (a) ★ every message the operator receives counts as one; once the day's budget is spent nothing more is sent that day, escalations included (an item that reaches its TTL fails, which is safe, §6.4); (b) as (a), but TTL escalations and §8.4's notification are sent beyond the budget; (c) irreversible items are always sent individually, beyond the budget | 2, 5 | **Ruled (a)**, D-280, plus: one of the day's interruptions is reserved for the digest, always sent if the queue is not empty; everything else waits in the queue, visible at the console; an item that reaches its TTL fails (§6.4) |
| S2-6 | **"Nearing its task's ttl"** (§12 Escalation): no threshold. | (a) ★ a fixed share of the TTL (say the last 10%), never sooner; (b) a fixed time before expiry (say 2 hours); (c) set per task at admission | 2 | **Ruled (a)**, D-281: the last 10% of the TTL |
| S2-7 | **§8.4's threshold and rolling window** for the override rate. | (a) ★ a low fixed threshold (say 3 overrides of one check in 7 days); (b) a configured threshold and window with no default; (c) a rate relative to the check's total parks | 3 | **Ruled (a)**, D-282: 3 overrides of one check in 7 days |
| S2-8 | **Which admission checks an Override may clear** (§8.1 "an admission-time check"; §5.3 names one: a whole-filesystem scope). | (a) ★ only the one §5.3 names; every other admission check is not overridable; (b) every check §5.4 lists except those whose consequence the operator cannot observe; (c) the director's list | 3 | **Ruled (a)**, D-283; amended by D-353: no admission check is overridable in Slice 2 |
| S2-9 | **The safe checkpoint for JUNO's own loop.** §7.2: "Strategy owns the definition"; JUNO's own strategy has no plan steps. | (a) ★ the boundary after every journalled capability result (each turn is a plan step); (b) only at the end of the task (a `checkpoint` steer then never lands mid-run); (c) a step boundary declared by the strategy, built with Slice 2 | 4 | **Ruled (a)**, D-284 |
| S2-10 | **Clean compose on the surfaces Slice 2 has.** §7.5 requires "keystroke-originated input only" and paste demotion; a terminal cannot always tell a paste from typing (bracketed paste is a terminal feature, not a guarantee), and a phone cannot at all. | (a) ★ no clean compose in Slice 2: `amend_objective`, `redirect` and `abort` need a surface at `operator` integrity, which only a new surface with no prior reads has, plus S2-2(a)'s signature; (b) a terminal clean compose that requires bracketed paste and treats a terminal that does not offer it as pasting everything; (c) the director's mechanism | 4 | **Ruled (a)**, D-285 (the principal's proof is D-277's peer check, not a signature) |
| S2-11 | **How the relay reaches Telegram, and where the bot token lives.** The Bot API offers long polling or a webhook (which needs a reachable HTTPS port, and a `secret_token`); the spec says nothing. | (a) ★ long polling only (no listening port), the token in a root-owned file readable by the relay's own user only, never by `juno-runner`; (b) a webhook through a tunnel, with `secret_token` checked; (c) the token in the runner's environment | 5 | **Ruled (a)**, D-286: a dedicated Linux user for the relay reads the token, never `juno-runner` or `juno-agent`; the relay receives only S2-13's content |
| S2-12 | **What the operator may answer from the phone.** | (a) ★ nothing: the phone only shows; every decision is made at the console (with S2-2's proof); (b) only "keep parked" and "fail the task" (decisions that never widen anything); (c) also approve an overridable, non-irreversible park, with a mandatory justification typed on the phone (§8.2) | 5 | **Ruled (b)**, D-287: only "keep parked" and "decline" (the task fails), each a single-use, expiring button token bound to one queue item; nothing from the phone approves, overrides, widens or steers |
| S2-13 | **What may be sent to Telegram.** Telegram's servers keep every message under a policy JUNO cannot enumerate or delete — the concern §10.3 states for providers. The spec has no clearance for a surface. | (a) ★ `public` only: the digest carries counts, park reasons and task ids, never a path, value, command or any model-written text; (b) up to `internal`; (c) a clearance the operator declares for the phone surface, which the relay enforces | 5 | **Ruled (a)**, D-288 |
| S2-14 | **Which work contends for locks, and what `blocked` means for a harness.** §3.3 assumes tasks JUNO runs; a hook or gateway session's call waits on the harness's own time limit, and §4.3 says a park there "always denies". | (a) ★ locks across every mode sharing the runner; in hook and gateway modes a contended call is **denied** with its reason (as a park is there) rather than held; (b) locks between own-loop tasks only, mediated sessions unaffected; (c) a mediated call held up to the hook's time limit, then denied | 6 | **Ruled (a)**, D-289 |
| S2-15 | **Estate budgets in Slice 2.** §18: "These land in slice 2 alongside the supervisory console" names estate budgets; the roadmap's Slice 2 line does not. This plan follows §18 (Increment 7). | (a) ★ in Slice 2, as §18 says; (b) a later slice | 7 | **Ruled (a)**, D-290 |
| S2-17 | **When blocked time "threatens" a task's `ttl`** (§3.3, §6.2 `resource_starved`): no threshold. Raised in review round 1. | (a) ★ as soon as the remaining TTL is less than the blocked time so far (the task has waited longer than it has left); (b) a fixed share of the TTL left (say the last 10%, as S2-6); (c) set per task at admission | 6 | **Ruled (a)**, D-292 |
| S2-16 | **C2's detector.** §1.4 says a hit raises the entry to `secret`; it does not name a detector or say what counts as a secret. A dependency must exist in the lockfile and install in CI (rule 13). | (a) ★ a fixed, operator-authored list of patterns, kept as data beside the registry, each with a test; (b) an existing open-source detector, pinned, after its licence and behaviour are recorded; (c) the director's choice | 8 | **Ruled (a)**, D-291 |

---

## 7. Operator decisions needed

1. ~~Rule on S2-1 to S2-17 (§6).~~ Done 2026-11-30 (D-276 to D-292).
2. ~~Confirm the increment order (§3).~~ Confirmed (D-293).
3. For real use, once Increment 5 is merged: create the Telegram bot and install its token (STATE.md will give the steps). Nothing before that needs the operator's machine.

## 8. Not in Slice 2

- The roadmap's Slice 3 (standing tasks, per-period budgets, governed memory, the GUI capability class, Bot teams) and §0.0's v0.7 items (A2A peers, payment-mandate grant fields, the delegation provenance test).
- Multi-tenancy, sharing between principals, multiple devices beyond the console and one phone (§15: v2.0).
- Steer in hook or gateway modes (§7.8: `none`).
- Any phone surface other than Telegram; voice, images (§15).
- Plugins, subagent fan-out, workflow engines (§15).

## 9. Risks

- **Telegram's API can change** (two releases in November 2026). Increment 5 re-reads the reference and records its version; the fake server is written from it, and a difference found later is a recorded change, not a silent one.
- **The interruption ceiling may starve urgent items** under S2-5(a) (D-280); the acceptance test asserts D-280's ruling, and STATE.md will say plainly what the operator may miss.
- **Concurrency is new to JUNO's own loop** (Slice 1 ran one task; D-305 allows at most 4 at once by default). Increment 6 is the first with two running tasks; its tests run on a fake clock and a real file system, and a flaky test there is a defect, not a timing tolerance to widen.
- **Every new input path is an injection path.** Each increment's review checks that nothing from a surface reaches an instruction field (invariant 4), and Increment 5's property test covers Telegram.
