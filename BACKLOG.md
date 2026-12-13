# BACKLOG

Every non-blocking finding lives here (NS-5, `CLAUDE.md` §6): a review note, a recorded residual, or a "for later" item that no current phase plan asks for. An entry here does not block a merge and is not work for the current phase unless that phase's plan names it.

**Format.** One entry per finding: the date it was raised (or, for an item moved at adoption, the date of its source), its source (pull request and review round, or the D-number or document that recorded it), the layer (`spec/architecture.md` §2), and one plain sentence. Where the source holds the detail, the entry points to it; nothing is deleted from the source.

**Adding an entry.** Append it at the end of the right section, with the next number. **Closing an entry.** Leave it in place and add `Closed: <date>, <PR or D-number>` after its sentence.

---

## Moved at adoption (Phase 0, Increment 0.1, D-482)

The open residuals, notes and "for later" items of the old `STATE.md` (archived word for word in `docs/history/STATE-slices-1-to-2.md`) and of `DECISIONS.md` up to D-475, moved here by reference.

| # | Date | Source | Layer | Finding |
|---|---|---|---|---|
| B-1 | 2026-11-10 | `docs/evidence/slice-1.5.md` "Residuals recorded during Slice 1.5" (residuals 1 to 56, D-202 onward) | L1, L2 | Every residual of the kernel and the guest modes recorded during Slice 1.5 stays listed in that document, one by one; each is a known limit, none lets JUNO allow what it should deny without control of the runner account or root (D-211, D-241, D-429). |
| B-2 | 2026-11-05 | `docs/evidence/slice-1.5.md` "What each mode does not protect" (§4.3) | L2 | Each guest mode's stated limits (for example, Claude Code's shell can choose a program through a startup-file function named with an absolute path, D-150, D-152) stay as stated there. |
| B-3 | 2026-11-04 | D-124 | L0 | The runner's check that it cannot write its own trust anchor uses `access(2)`, which does not read Windows ACLs, so the runner would refuse to start on native Windows (fail-closed). |
| B-4 | 2026-11-13 | D-217 | L1 | Pinning the journal's public key where only root can change it was offered by a reviewer and not built; a replaced key already fails every anchor signed by the original. |
| B-5 | 2026-11-25 | D-259; old STATE "Residual (recorded)" | L1 | A session the service could not rebuild after a restart is refused in memory, and nothing more about it is journalled. |
| B-6 | 2026-12-05 | Old STATE, review round 10 notes in PR #80's record (D-280, D-298, D-306, D-308) | L8 | Three readings left "for the increments that build them", to be checked against Slice 2 Increments 5 and 6, which may have settled them: whether Telegram's reply to a button press counts as a message, D-306's "only in the daily digest" read through D-308, and "no park is lost" resting on the console's park view. |
| B-7 | 2026-12-04 | D-357 | L6 | Re-routing and withdrawal (spec §7.7's remedies) are not built in the own loop, so a task parked for a routing violation stays parked until its TTL ends. |
| B-8 | 2026-12-05 | D-386 | L1 | If the container runtime refuses a rename and then does not confirm a kill, the container keeps its first name, and only the launcher that gave up on it refuses it. |
| B-9 | 2026-12-08 | D-445 "Residuals, recorded" | L1 | Five recorded limits of resource locking across restarts (locks not re-taken, locks held too long after a crash, a busy table pausing the hook service up to 2 s, the runner's own in-memory table). |
| B-10 | 2026-12-09 | D-448 | L1 | The estate ledger re-reads every admitted record's journal at each check, so its cost grows with the journal (performance only). |
| B-11 | 2026-12-10 | Old STATE, Increment 9 "Residuals carried" (D-455) | L0, L2 | `juno hook serve` has no option to start the own loop in real use. |
| B-12 | 2026-12-10 | Old STATE, Increment 9 review round 3 notes | L1 | The console decides "the runner holds this record" by asking the runner, while the journal read and queue decide a record's mode by replay; a disagreement fails closed, but no D-413 structural test ties the two. |
| B-13 | 2026-12-10 | Old STATE, Increment 9 review round 3 notes | L1 | §5 test 3's secret-read case marks the surface by a direct read call, not by reading a real secret entry. |
| B-14 | 2026-12-11 | D-458 | L1 | If the journal's folder is deleted under a running process, Node's recursive `mkdirSync` spins forever (needs control of the runner account, D-211). |
| B-15 | 2026-12-11 | D-459 note N2 | L0 | A refused start sends its `start_refused` note to the `--control` socket it was given, which could belong to another JUNO service on another journal. |
| B-16 | 2026-12-12 | D-464 (PR #99) | L0 | D-465's whole-tree structural check costs a few seconds at half a CPU, close to vitest's 5 s limit, and grows with the test tree; whether it keeps the default limit is the director's to rule if it reaches it. |
| B-17 | 2026-12-12 | D-468 (PR #101), put to the director | L0 | The unit suite does not run on the disk-limited shape (at 300 operations a second most unit tests exceed 5 s); whether it should is the director's. |
| B-18 | 2026-12-11 | Old STATE, "Spec version: 0.7.0" (D-461) | L1 | The director's v0.8 pass list (standing tasks, per-period budgets, GUI actions, A2A peers, payment-mandate grants, the D-006 delegation test, the admission Override, clean compose) is now governed by `spec/roadmap.md`; nothing of it is built until a phase plan names it. |

## Raised during Phase 0

| # | Date | Source | Layer | Finding |
|---|---|---|---|---|
| B-19 | 2026-12-12 | D-481 (Phase 0, Increment 0.1) | L0 | The module boundary rule judges only files under `packages/`; the repository's own tests under `test/` still import package modules directly. |
| B-20 | 2026-12-12 | PR #103 review round 1, note 1 | L0 | The module boundary rule does not judge a template literal without placeholders in `import()` (`import(\`../../journal/src/lock.js\`)` passes), an absolute-path import, or `createRequire`. |
| B-21 | 2026-12-12 | PR #103 review round 1, note 3 | L0 | The North Star check runs from the pull request's own code, so a pull request could edit the checker to pass itself; the token is read-only and the reviewer is the backstop. |
| B-22 | 2026-12-12 | PR #103 review round 1, note 4 | L0 | `packages/runner/src/entry-points.ts` has twelve separate imports from `mediated/src/index.js` that could be one. |
| B-23 | 2026-12-12 | PR #103 review round 1, note 6 | L0 | Commits 0bec413 and a5962b0 share one message; a5962b0 only adds two lines to the checker. |
| B-24 | 2026-12-12 | D-485 (Phase 0, Increment 0.2) | L0, L1 | Constants a user might tune that no plan item names yet stay constants: the scan worker pool size (`SCAN_WORKERS`), the policy-review threshold and window (`POLICY_REVIEW`), the start's anchor-read retry (`START_ANCHOR_READ_RETRY`). |
| B-25 | 2026-12-12 | D-484 (Phase 0, Increment 0.2) | L0 | The service reads the operator layer only; no kernel configuration file or grant sets a kernel parameter yet, and a running service's configuration cannot be changed except by a restart (the store's `apply` is ready for the Service API). |
| B-26 | 2026-12-12 | Phase 0, Increment 0.2 | L2 | The own loop's preamble to the model (`PREAMBLE` in `packages/runner/src/runner.ts`) is a prompt in a code string (North Star §4 rule 6); it moves to data when the native engine is wrapped. Closed: 2026-12-13, D-492. |
| B-27 | 2026-12-12 | PR #104 review round 1, notes 4 and 5 | L0 | `--interruption-budget 05` is now accepted as 5 (it was refused), and the usage text still writes "default 5" by hand rather than from the parameter's declaration. |
| B-28 | 2026-12-12 | PR #104 review round 1, note 7 | L0 | Architecture §5.2 says every session journals its effective parameters; D-486 journals once per service start and change, which is the same set while every parameter is service-wide; the director should know of the narrowing. |
| B-29 | 2026-12-12 | PR #104 review round 1, note 8 | L0 | Rule 2 of D-487 reads source text with regular expressions and would miss a handle reached through a namespace import (`import * as p`, then `p.LIMIT.default`). |
| B-30 | 2026-12-12 | PR #104 review round 2, note 2 | L0, L2 | A host that passes an own loop without the runner's parameters in `hostedParameters` makes `Runner` throw `ParameterReadError` at its start (fail closed); nothing in production wires it yet, so a guard or a test is due when the own loop is hosted. |
| B-31 | 2026-12-12 | PR #104 review round 2, notes 3 and 5 | L0 | Cosmetic refusal text: the final bounds check names only the first operator input holding the bound, the "defined twice" message has an unreachable fallback, and a refused profile definition's ids can add redundant refusals. |
| B-32 | 2026-12-12 | PR #104 review round 2, note 4 | L1 | `ContentScanner` (and the queue and runner) read their declared defaults when no parameters are passed, so a host that forgets them gets defaults silently; safe today, since the scan deadline is kernel-governed. |
| B-33 | 2026-12-13 | D-493 (Phase 0, Increment 0.3) | L2 | Engine `native` takes one input per session, as the task's objective; a later `send` is refused until operator input is wired as a steer through the Service API. |
| B-34 | 2026-12-13 | D-493 (Phase 0, Increment 0.3) | L2 | `stop()` of a parked `native` session returns its state and leaves it parked; it should end it stopped. |
| B-35 | 2026-12-13 | PR #105 review round 1, note 1 | L2 | `nativeSubject(engine)` builds a fresh `NativeEngine` per world, so the report is tied to the registered engine by name, version and contract, not by the instance. |
| B-36 | 2026-12-13 | PR #105 review round 1, note 2 | L2 | `NativeSession.send` replaces any `model_policy.permitted_providers` in the settings with the session's model; intersecting the two, or refusing a mismatch, would be safer. |
| B-37 | 2026-12-13 | PR #105 review round 1, note 3 | L2 | The native conformance subject reads an unknown boundary verdict as `deny` (`?? "deny"`) instead of failing loudly. |
| B-38 | 2026-12-13 | PR #105 review round 1, note 5 | L2 | Native's `applies` proves only `orchestration.own_loop.max_tasks`; a new runner parameter fails native conformance until its probe is written (intended; D-493 should say so). |
| B-39 | 2026-12-13 | PR #105 review round 1, note 6 | L2 | The module-level `callIds` counter in `packages/engine/src/conformance.ts` is shared across suite runs; a per-run counter would be cleaner. |
| B-40 | 2026-12-13 | PR #105 review round 1, note 7 | L2 | A subject that lied about its kernel's record would pass a flawed engine (D-490's limit): the rented engines of 0.4 and 0.5 need a subject JUNO controls. |
| B-41 | 2026-12-13 | PR #105 review round 1, note 8 | L2 | Native's `events()` starts after admission, so the admission itself is never reported; the contract's `events()` comment should say so. |
| B-42 | 2026-12-13 | D-497 (Phase 0, Increment 0.4) | L2 | Whether Claude Code runs `PreToolUse` hooks for a tool outside its base set is not documented; the fake SDK assumes it does (the tool never runs either way). The operator's proof on his machine (docs/evidence/phase-0-claude-sdk.md) settles it. |
| B-43 | 2026-12-13 | D-495 (Phase 0, Increment 0.4) | L2 | A `claude-sdk` session's mode C record stays `running` after the conversation ends; it closes only by its TTL. The Service API (Phase 1) should end it when the session ends. |
| B-44 | 2026-12-13 | D-495 (Phase 0, Increment 0.4) | L2 | Tokens and currency of a `claude-sdk` session are reported by the engine from the SDK's messages, not enforced by the kernel (mode C's `unmetered_accepted`); a token budget for it needs the plan's limits, which JUNO cannot read. |
| B-45 | 2026-12-13 | D-494 (Phase 0, Increment 0.4) | L2 | A grant added to a mode C session on resume is held in memory only; after a restart its id is taken again from the journal but the grant itself is absent unless loaded from a file, so its calls park (restrictive). Grant files on resume would keep it. |
| B-46 | 2026-12-13 | PR #106 review round 1, note 1 | L2 | The kernel-outcome to engine-decision mapping (`DECISION_OF`) is written in both `claude-sdk/src/engine.ts` and `runner/src/native-engine.ts`; D-413 wants one function, in `packages/engine`. Closed: 2026-12-13, D-498. |
| B-47 | 2026-12-13 | PR #106 review round 1, note 2 | L2 | `addGrants` does not repeat admission's D-173 check of a Windows-form path in a grant's scope (restrictive check; the grant is still signed and within the sources). |
| B-48 | 2026-12-13 | PR #106 review round 1, note 3 | L2 | `#restore` re-applies `grants_added` without re-running `#grantRefusals`; a grant id re-signed with another scope before a restart is used unchecked (still operator-signed; same as admission's reload). |
| B-49 | 2026-12-13 | PR #106 review round 1, note 4 | L2 | Engine `claude-sdk` passes the host's whole environment minus two Anthropic key names to Claude Code; an allow-list would keep other secrets out. |
| B-50 | 2026-12-13 | PR #106 review round 1, note 5 | L2 | With the real SDK, a call the kernel allowed just before `stop()` may start after `stop()` returns; "no call after stop" is proven only against the fake. |
| B-51 | 2026-12-13 | PR #106 review round 1, note 6 | L2 | Real Claude Code in default mode may auto-allow read-only tools without asking `canUseTool`, so the second lock is unproven against the real CLI (with B-42). |
| B-52 | 2026-12-13 | PR #106 review round 1, note 7 | L2 | If real Claude Code refuses a call the kernel proceeded, its pending entry causes a `result_missing` denial of the next call (liveness, not safety). |
| B-53 | 2026-12-13 | PR #106 review round 1, note 8 | L2 | Engine `claude-sdk`'s deny reasons to the model are code strings, not in its prompts file (mode C has the same precedent). |
| B-54 | 2026-12-13 | PR #106 review round 1, note 9 | L2 | Each `claude-sdk` session observes every journal entry and filters by task id (cost grows with sessions × entries). |
| B-55 | 2026-12-13 | D-499 (Phase 0, Increment 0.5) | L2, L4 | Engine `open` translates six OpenCode tools; every other one (sub-agents, Code Mode, grep, web search, skills, questions, automations, MCP tools) is denied by the kernel as unknown, but the model still sees it; a `restrict` tool transform in the plugin could hide them. |
| B-56 | 2026-12-13 | D-499 (Phase 0, Increment 0.5) | L4 | The kernel's table refuses some fields of the six tools as OpenCode sends them (glob's `hidden` and `limit`, webfetch's `format` and `timeout`, shell's `workdir`); table entries for them would let a model use them. |
| B-57 | 2026-12-13 | D-499 (Phase 0, Increment 0.5) | L1, L2 | OpenCode's calls are journalled under mode C's Claude Code names (actor `claude-code`, capabilities `cc.*`); the shared tool table needs harness-neutral names. |
| B-58 | 2026-12-13 | D-499 (Phase 0, Increment 0.5) | L2 | Engine `open` reports decisions as they happen, but text and tokens only when an input's run ends; OpenCode's event stream (`/api/event`) would report them live. |
| B-59 | 2026-12-13 | D-499 (Phase 0, Increment 0.5) | L2, L6 | One OpenCode server process per `open` session, kept until `stop()` or a failure; the Service API (Phase 1) should own server lifetimes and end an idle one. |
| B-60 | 2026-12-13 | D-499 (Phase 0, Increment 0.5) | L2 | A sub-agent's turns (OpenCode child sessions) would not be counted in `usage()`; none run today, as `subagent` is denied. |
| B-61 | 2026-12-13 | D-499 (Phase 0, Increment 0.5) | L2 | OpenCode's system-wide managed configuration (`/etc/opencode`) outranks the configuration JUNO writes; one on the operator's machine could add a plugin whose own code is not a tool call. |
| B-62 | 2026-12-13 | D-499 (Phase 0, Increment 0.5) | L2 | Engine `open` waits through OpenCode's experimental `/api/experimental/session/:id/wait`; it may change without notice, so OpenCode is pinned (2.5.1) and `test/proof/open.proof.ts` is re-run on any upgrade. |
| B-63 | 2026-12-13 | D-499 (Phase 0, Increment 0.5) | L2 | The governor channel reads request bodies without a size limit (its only client is the OpenCode process JUNO started, holding the channel's token). |
| B-64 | 2026-12-13 | D-501 (Phase 0, Increment 0.5) | L0 | Removing an engine package is not proven in CI: `test/evidence/parameter-registry.test.ts` imports the `claude-sdk` and `open` packages directly (architecture §5.3's removal check is due as modules land). |
