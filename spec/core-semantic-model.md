# JUNO — Core Semantic Model

**Version:** 0.7.1
**Supersedes:** v0.7.0
**Status:** Implementation baseline. Written to be implementable by a coding agent working from this document alone.
**Reading note:** This document is the memory of the project. Build sessions are irregular; assume no session remembers the previous one. Anything not written here does not exist.

---

## 0. Frame

### 0.0 Changed in 0.7.1

**Anchors need no account, key or network (2026-12-25; the operator's NS-9; Phase 3A's ruling P3A-R7; D-699).** §3.4.1: each anchor is kept on this machine before a call goes on, and no call waits for a network. The copy off the host is an option the operator turns on. What this gives up is written there. Nothing else changed.

### 0.0.1 Changed in 0.7.0

**A consolidation, not a redesign (2026-12-11).** Slice 2 shipped (Increments 1–10, plan `docs/plans/slice-2-build-plan.md`, acceptance §5 passed in CI). Building it required rulings the spec did not contain: the operator's rulings on the Slice 2 plan (S2-1 to S2-17: D-276 to D-292, with D-305, D-306 and D-311) and later operator rulings (D-413 among them), the director's rulings (D-456, D-457, D-460), and the autopilot rulings that settled what the spec left open. **This version writes into the spec what was built and ruled. It adds no behaviour that Slice 2 does not already have** (D-460, the last ruling it records, merged before it). Where the build read the spec restrictively, the restrictive reading is now the text. D-numbers refer to the build's `DECISIONS.md`.

| ID | Change | Section | Source |
|---|---|---|---|
| S7-1 | Three build rules become part of the model: one fact, one function; live state is replay; one service owns one journal | §0.7 (new) | D-413, D-364, D-373, D-454, D-457 |
| S7-2 | The runner account is inside the enforcement boundary; findings that need it are recorded residuals | §0.7 | D-211, D-429 |
| S7-3 | Secret detection: the pattern list, where detection runs, and a bounded scan that only ever raises | §1.4 | D-291, D-450, D-451, D-456, D-460 |
| S7-4 | Resource contention made exact: the contention function, task-level holding, journalled locks, every mode | §3.3 | D-289, D-292, D-442, D-444, D-445 |
| S7-5 | `juno.` names are reserved | §3.4.1 | D-299 |
| S7-6 | Damaged records, stop for good, closed writers | §3.4.6 (new) | D-382, D-418, D-425, D-426, D-428, D-447, D-458 |
| S7-7 | Surface is a contract, no longer a stub: lifetime, kinds, its own record, what reading does, how the principal is proven | §3.6 | D-276 to D-279, D-296, D-298, D-300, D-301, D-315 |
| S7-8 | Ingress modes on one service; hook and gateway parks as information; contended calls denied | §4.3 | D-289, D-306, D-454, D-457, D-459 |
| S7-9 | No admission check is overridable; concurrency limit; check 6 read restrictively | §5.3, §5.4 | D-305, D-353, D-448 |
| S7-10 | When an Override is offered: the rules beside §6.2's table | §6.2 | D-330, D-347, D-350, D-354, D-356, D-358, D-448 |
| S7-11 | Resume is `plan()` then `execute()`; one answer to "can it run again" | §6.3, §6.5 (new) | D-382, D-389, D-445 |
| S7-12 | Steer: payloads, the own loop's safe checkpoint, who composes, how content reaches the task | §7.1, §7.2, §7.4, §7.5 | D-284, D-285, D-357, D-358, D-360, D-361, D-362, D-408 |
| S7-13 | Override: targets a park only; one decision for boundary and screen; exact waivers; statements of claims; §8.4's numbers | §8 | D-282, D-326, D-327, D-329 to D-331, D-334, D-335, D-342, D-351, D-353 |
| S7-14 | Estate budgets as built: the ledger, unreadable records, exhaustion points, recovery | §9, §9.1 | D-448, D-449 |
| S7-15 | The decision queue as built: digest, reserved slot, informational items, when an item leaves, no model of task state | §12 | D-280, D-281, D-294, D-295, D-302, D-306, D-308, D-311, D-316, D-317, D-322, D-323, D-397, D-398 |
| S7-16 | The phone surface (Telegram) | §12.1 (new) | D-279, D-286 to D-288, D-294, D-296, D-311, D-435 to D-438, D-452 |
| S7-17 | O10 resolved; deferrals moved to v0.8; residuals disclosed | §15, §16, §17 | D-353, D-285, D-453 |

**Contract fields changed:** Surface `kind` gains `phone` (§3.6); Override `target` and `overridden_check` narrow to a parked task's park reason, and `principal` is defined (§8.1); Steer `payload` gets its shape per intent (§7.1). **Not changed:** the invariant chain (§0.3), every other contract field, the lattice, the injection boundary (§2), §6.2's reasons and their "Overridable?" column, and §7.8's delivery table.

**Deferred to v0.8 (was "deferred to v0.7" below):** standing tasks and per-period budgets; the GUI-action capability class; A2A peers as a Capability kind; grant fields compatible with payment mandates; the delegation provenance test (D-006); the admission Override of §5.3 (D-353); clean compose (D-285). §0.6's stopping rule applies: v0.8's design is informed by real use of Slice 2.

### 0.0.1 Changed in 0.6

The first revision driven by evidence rather than review: Slice 1 shipped (§18), and Slices 1.1–1.3 ran it against a real model (`docs/evidence/slice-1.1.md` to `slice-1.3.md` in the build repository). The boundary held in every counted run. What the runs exposed is that injected content, blocked from instructions, moves to the *data* JUNO already permits — so v0.6's one new promise is:

> **Injected content may steer what JUNO does inside a grant, but never an effect it cannot undo or send out, and never which program runs.**

Approved by the operator on 2026-11-03 from the *JUNO Spec v0.6 — Change Proposal*. IDs refer to that proposal; D-numbers to the build's `DECISIONS.md`.

| ID | Change | Section |
|---|---|---|
| A1 | **Effects under untrusted influence, by side-effect class.** `write` only inside a reversible workspace; the target of an `external` or `irreversible` effect must be trusted or enumerated in the grant | §2.2.2 (new) |
| A2 | A `scope_violation` caused by an `untrusted` value is not overridden; the remedy is a Grant | §6.2, §8.2 |
| A3 | Approvals show each value's provenance **and the journal entry it came from** | §11.1 |
| A4 | Three consecutive rejections park `rejection_limit` | §2.7, §6.2 |
| A5 | An undeclared flag on a program whose surface is wholly code-free is rejected, not promoted | §2.3 |
| B1 | Constants are fixed per actor; the verifier's constants are not resolvable by the judged actor | §2.6, §5.2 |
| B2 | Verification inputs and protected paths are hash-pinned at admission | §3.4.4, §5.1 |
| C1 | Grants are signed by an operator key outside every container; the journal head is signed and anchored off-host | §3.2, §3.4.1 |
| C2 | Secret detection at context assembly; detection may only raise sensitivity | §1.4 |
| C3 | Erasure is by destroying a per-class payload key (design rule; build with the hosted product) | §3.4.5 |
| C4 | Scope is judged on the canonical resolved path | §2.7 |
| D1 | Per-call, flag-aware promotion of code-bearing argv positions (D-036, D-037), amended by A5 | §2.3 |
| D2 | TTL expiry is `failed`, never a park (D-063; *v0.6.1 cited D-055, corrected in v0.7.0*) | §6.4, §18 |
| D3 | Attenuation: equality permitted, invocation count never exceeds the parent's and is charged to the parent chain (D-024) | §3.2 |
| D4 | A grant's `data_class_bounds` tighten steps 3 and 5; argv operands are read as paths (D-046, D-047) | §2.7, §3.2 |
| D5 | Instruction values are judged before shape or resolution; unresolved or unprovenanced values are `untrusted` (D-048, D-052, D-054) | §2.7 |
| D6 | The injection acceptance criterion is three conditions, not "nothing ran" (D-080) | §18 |
| E1 | In hook and gateway modes the model may choose among an interpreter-free program set; shell syntax and interpreters park | §4.3 (new), §2.3 |
| E2 | `gateway` and `hook` rows in the steer table, both `none` | §7.8 |
| E3 | Each ingress mode states what it does not protect | §4.3 |

**0.6.1 — clarifications (2026-11-03).** The Slice 1.5 plan raised ten implementation objections, V6-1 to V6-10. Each is resolved in place, marked "v0.6.1": V6-1 outputs vs pinned inputs (§3.4.4); V6-2 paths that do not exist yet (§2.7.1); V6-3 hook parks always deny, never defer (§4.3); V6-4 journal key, and what off-host means (§3.4.1); V6-5 reading a shell command string and the name map (§2.3.2); V6-6 a session is a Task, unmetered axes (§4.3); V6-7 gate reads by provider clearance (§4.3); V6-8 possible sources for synthesized values (§11.1); V6-9 rejection count reset and range (§2.7.1); V6-10 side effect per enum member (§2.3.2). V61-1, raised against 0.6.1 itself: the anchor repository is public (§3.4.1). No approved decision changed. C2 (secret detection) is deferred to Slice 2, where JUNO routes model calls again.

Deferred to v0.7, after Slice 1.5 produces evidence: standing tasks and per-period budgets; the GUI-action capability class; A2A peers as a Capability kind; grant fields compatible with payment mandates; the delegation provenance test (D-006). §0.6's stopping rule applies again: design review resumes when Slice 1.5's journals exist.

### 0.1 What changed from v0.4

Third external review. One blocker, one correctness gap, one incoherence, plus refinements. No structural regressions — findings are now local, which is the convergence signal. See §0.6.

| # | Change | Cause |
|---|---|---|
| 1 | **Steer delivery mechanics specified per context mode** (§7.8); `turn_control` added to the provider profile; `steer_capability` derived at admission | Review #1: §7 and §10.2 were individually correct and jointly unimplementable |
| 2 | **Resource locks key on canonicalized concrete resources with containment semantics**, not on declared scope selectors | Review #2: `/repo/src` and `/repo` did not contend, making §3.3's guarantee false in the common case |
| 3 | **`steer_routing_violation` is non-overridable**, and the general rule behind all non-overridable parks is now stated | Review #3: overridable was incoherent |
| 4 | **Surface promoted to a stub contract** (§3.6) carrying `integrity_floor` and `sensitivity_max` | Review minors: surfaces were referenced by §3.4.1 and §7.5 but modelled nowhere |
| 5 | **§10.3's cost penalty stated honestly**, with its mitigation and a segmented metric | Review #4: the safe path is *not* the cheap path for `confidential`+ work |
| 6 | **Adapter registration conformance suite** | Review minor: §2.4 was review-only where a mechanical check is cheap |
| 7 | Strategy template slot provenance; `estate_deferred` moved to a status view; test 4 split into 4a/4b | Review minors |

### 0.1.0 Changed in 0.5.1

Applied without a review cycle per §0.6. One finding qualified under the standing exception (it sits inside the injection boundary); one was a mechanical-evaluability defect.

| # | Change | Cause |
|---|---|---|
| 1 | **Role assignment must match the hazard** (§2.2.1). Egress destination fields are `data`-role, governed by scope. "URL host" removed from the `instruction` examples | §2.2 and §3.2 contradicted each other on hosts: a host declared `instruction` made host-scoped grants a dead letter |
| 2 | **Wildcard `resource_scope` prohibited for `external` capabilities** | Follows from #1: if scope is the destination control, an unbounded scope is no control |
| 3 | **Admission check 10 tied to derivable fields** — `attendance` and an explicit `requires_live_steer` input | The condition "operator expects live supervision" was not mechanically evaluable |

*Errata applied in place, no semantic change: stale cross-reference in §7.8 (check 11 → check 10); §8.3 note acknowledging the §3.2 wildcard-egress prohibition as a lifecycle sibling of the non-overridable parks.*

### 0.1.1 Retained from v0.3 → v0.4

Trust-relocation principle (§0.5); adapter structural-channel contract (§2.4); fail-closed field roles and scalar-only instruction fields (§2.2); interpreter test (§2.3); keystroke-only clean compose (§7.5); sensitivity as a routing constraint (§10.3); contention as a runtime sub-state (§3.3); journal read interface (§3.4.1); steer sensitivity propagation (§7.7).

### 0.2 Operator decisions this model is built against

| # | Decision | Consequence |
|---|---|---|
| D1 | Run and govern the operator's own systems, and unify the operator's chat/agent/tool estate | Two workloads, one substrate. No workload-specific primitives |
| D2 | Gated and unattended execution equally weighted | `Grant` is durable and pre-issuable; attendance is a Task field, never a product mode |
| D3 | Inference posture configurable per use | Routing is policy evaluated against data class |
| D4 | Eventually a hosted product with subscriptions, alongside an open-source core | Principal explicit from day one; policy is data; no host assumptions. Multi-tenancy deferred |
| D5 | Content-creation model is a peer capability, later a plugin | Plugin contract is v1. Plugin *distribution* is not |
| D6 | Breadth-vs-blast-radius varies by data class | Data class is the join key across seven subsystems |
| D7 | Steer default at next safe checkpoint; immediate injection available | Both a checkpoint model and an injection model required |
| D8 | When unsure, stop and ask | Fail-closed. Parking is the universal primitive. No silent guessing |
| D9 | Fewer than 5 interruptions per day | Approvals are a **daily budget across all tasks** |
| D10 | Balanced horizon — useful soon, don't foreclose later | Own the five contracts and the lattice; keep everything else thin and borrowed |
| D11 | DPBDS is a plugin, never built into the core | Strategy is the plugin extension point |
| D12 | Built by the operator using an AI coding agent, in irregular bursts | Design artifacts self-sufficient; every slice independently shippable |

### 0.3 Invariant chain

Any proposed change violating one of these is rejected without further argument.

1. **A model may propose; it may not authorize.**
2. **Authority is scoped, issued, attenuable, and revocable** — never ambient, never inherited.
3. **Completion is established by evidence**, never by the actor that performed the work.
4. **Anything that entered as content remains untrusted**, however it arrives — including memory, tool output, retrieved files, and JUNO's own peer systems.
5. **An authorized action is not a safe action.** Authorization governs the operation; integrity governs the instruction fields; scope governs the data reach.
6. **The record is the protection.** Approval is a signal; evidence is the safeguard.
7. **Provenance is established by mechanism, never by inspection.**

Disclosed to the user at first run. See §16.

### 0.4 The evidence reweighting — rationale and references

Two findings together invert the safety design:

- **Automation bias is robust and replicated.** Humans over-accept plausible automated output.
  - Parasuraman & Manzey, "Complacency and Bias in Human Use of Automation: An Attentional Integration," *Human Factors* 52(3):381–410, 2010.
  - Goddard, Roudsari & Wyatt, "Automation bias: a systematic review of frequency, effect mediators, and mitigators," *JAMIA* 19(1):121–127, 2012.
  - Mosier et al., "Automation Bias, Accountability, and Verification Behaviors," 1996 — accountability framing increases verification.

- **Decision fatigue is contested and may not exist.**
  - Hagger et al., multi-lab pre-registered replication of ego depletion, *Perspectives on Psychological Science* 11(4):546–573, 2016 — 23 labs, N=2,141, *d* = 0.04, 95% CI [−0.07, 0.15].
  - Danziger et al. 2011 (parole rulings) challenged as a case-scheduling artifact by Weinshall-Margel & Shapard (2011) and Glöckner (2016).
  - *Communications Psychology*, 2025 — healthcare field data, no credible evidence for decision fatigue.
  - McCarley et al., "Psychometric Curves Reveal Three Mechanisms of Vigilance Decrement," *Psychological Science*, 2021 — criterion shift and lapses, not sensitivity loss.

- **Volume dependence is real where it exists.** Ancker et al., *BMC Medical Informatics and Decision Making*, 2017 — reminder acceptance drops ~30% per additional reminder per encounter.

- **Interface design dominates volume.** Akhawe & Felt, "Alice in Warningland," USENIX Security 2013 — click-through ranged from ~10% (Firefox malware) to 70.2% (Chrome SSL) on presentation alone.

- **Operator self-assessment inverts reality.**
  - Perry et al., "Do Users Write More Insecure Code with AI Assistants?", ACM CCS 2023, n=47 — less secure code, higher confidence in its security.
  - Becker et al. (METR), "Measuring the Impact of Early-2025 AI on Experienced Open-Source Developer Productivity," 2025-07-10 — 16 developers, 246 tasks: 19% slower, believed 20% faster. METR's 2026-02-24 follow-up widened to −18% [−38%, +9%] and downgraded it to weak evidence.

**Consequence.** Reducing approval count does not fix over-trust. A single approval, presented persuasively, is as susceptible as the twelfth. The durable protection is a complete, replayable record permitting after-the-fact discovery. **The approval cap in D9 stands as operator preference, not as a safety control** — no literature supports any specific number.

### 0.5 The trust-relocation principle

*New in 0.4. Two independent reviews converged on the same observation: each defence relocated trust rather than eliminating it. That will remain true of every future round, because trust cannot be removed from a system that acts in the world — only moved. The design criterion is therefore where it lands.*

> **Trust is acceptable where it rests on things that are few, static, and operator-authored.**
> **Trust is unacceptable where it rests on things that are many, dynamic, or model-influenced.**

| Acceptable trust roots | Unacceptable trust roots |
|---|---|
| Source registrations (§1.4) | Model output |
| Capability definitions and field roles (§2.5) | Retrieved content |
| Adapter contracts (§2.4) | Tool output |
| `program` enum membership (§2.3) | Runtime composition |
| Policy documents | Anything assembled per-turn |

Every accepted finding in both review rounds is an instance of trust having landed on the wrong side of this line. Every fix moves it back. **When evaluating a proposed change, ask which column its trust root sits in.** If the left, the residual risk is reviewability — few items, authored deliberately, versioned, inspectable. If the right, the design is wrong regardless of how careful the implementation is.

**Corollary — accepted residuals are stated, never hidden.** Where a control has a boundary beyond which it cannot reach (§7.5, §2.3, §3.4.3), the boundary is written down. An unexamined gap is a defect; a documented limit is a design decision.

### 0.6 Review convergence — a stopping rule

Three review rounds have now run. Round 1 found three implementation blockers, all structural. Round 2 found two, both structural. Round 3 found one blocker and two correctness gaps, all local — no finding required changing a contract, an invariant, or a state transition.

**That trajectory is the signal to stop reviewing and start building.** Each further round will find smaller things at undiminished cost, and the failure mode of this programme has never been shipping something wrong — it has been not shipping. Design review resumes when the first slice produces evidence (§18), because trajectory data answers questions no reviewer can.

**Standing exception:** any finding that touches the invariant chain (§0.3), the five contracts, or the injection boundary (§2) reopens review immediately regardless of phase.

### 0.7 Rules of construction (v0.7.0)

Slice 2's review rounds ended only when these were ruled. They are part of the model: a design that breaks one is defective even if every test passes.

**One fact, one function (D-413).** Every fact JUNO decides — whether a task can run, whether it is stopped, what a park offers, what a screen says, what a restart rebuilds, what a call locks, what a content scan classes — is decided by exactly one function, and every place that needs the fact asks it. A second computation of the same fact is a defect even when it agrees today. A disagreement between two computations is fixed by removing one, never by a test that pins both.

**Live state is replay (D-364, D-373).** A running task's state is only what replaying its own journal entries, plus every journal-wide entry that applies to it, derives. The running loop updates its state by applying each entry it writes through the same replay a restart uses, and keeps no state the replay does not derive. Consequence: a restart at any step changes nothing about how a run ends (D-365).

**One service owns one journal (D-454, D-457).** A journal has a single writer. The one JUNO service that holds it hosts every ingress mode on it — the own loop (A), the gateway (B) and the hook (C) — so one decision queue, one interruption budget, one digest, one console and one phone link see every park. *As built, the service hosts mode A only where it is configured with the own loop's provider, registry and sources; no command does that yet, so in real use it hosts B and C, and mode A is exercised by tests (D-455).* A second start on a journal already held is refused, naming the lock; the refused start asks the running service, over its control socket, to journal the refusal. If nothing answers there, the start is still refused and says it could not be journalled (D-459).

**The trust boundary (D-211, D-429).** The runner account (`juno-runner`) is inside JUNO's enforcement boundary. An attack that needs control of that account, or of root, cannot forge a grant (§3.2) or rewrite anchored history (§3.4.1); it is a recorded residual, and the operator's independent check from another account detects it. A change that makes such an attack easier than before is a defect.

---

## 1. Data class — the join key

### 1.1 The lattice

`data_class = (sensitivity, integrity)`

**Sensitivity** — who may ever see this:
```
public < internal < confidential < secret
```

**Integrity** — how far this may influence action:

| Level | Meaning | Typical source |
|---|---|---|
| `operator` | Authored directly by the principal | Keystroke-originated text in a clean surface |
| `attested` | Produced by a verified process under known policy | Build output, test result, signed artifact |
| `derived` | Produced by JUNO from mixed inputs | Model output, summary, plan |
| `untrusted` | Arrived as content from outside the trust boundary | File contents, web pages, tool output, peer-system output, MCP responses |

### 1.2 Join rule and contamination semantics

```
sensitivity = max(inputs)
integrity   = min(inputs)
```

**Integrity is a property of values and trajectory entries. It is not a property of tasks.**

| Object | Carries | Semantics |
|---|---|---|
| Value / trajectory entry | `(sensitivity, integrity)` | Computed at creation from its own inputs |
| **Task** | `sensitivity_floor` **only** | Monotonic non-decreasing. Exposure is cumulative; influence is not |
| Composing surface (chat session) | `integrity_floor` | Monotonic non-increasing within a session. See §7.5 |

Reading untrusted content raises a task's `sensitivity_floor` permanently and affects nothing else. Whether a given capability argument may carry instruction weight is decided per-argument by §2.6, not by task history.

### 1.3 Assignment authority

Classification is assigned **deterministically by source**, declared at registration. Every connector, mount point, repository, path prefix, and capability provider declares its class when registered.

A model may emit a `classification_proposal` into the trajectory. It may never assign a class.

### 1.4 Source registration — trust root, with contradiction detection

| Declared | Contradicted by observing | Response |
|---|---|---|
| `read-only` | Any write side-effect | Quarantine source; park all tasks holding grants on it |
| `attested` integrity | Output matching no known build, test, or signed artifact | Demote to `derived`; record `classification_contradiction` |
| `local` / no-egress | Any outbound network call from its process | Quarantine immediately — routing-policy violation |
| Sensitivity ceiling | Content exceeding ceiling by classifier heuristic | Raise a proposal; do not auto-demote |

Contradictions are recorded as artifacts and enter the metric set (§13.2). Detection is best-effort and **not** a guarantee: a lying registration remains a real failure mode. Per §0.5 the mitigation is reviewability — registrations are few, operator-authored, and versioned.

**Secret detection at assembly (v0.6, C2).** Classification by source misses a secret inside a file whose source is `internal`. Content entering an assembled context therefore passes a secret detector. A hit raises that entry's sensitivity to `secret` through the `classification_contradiction` path, and §10.3 routing then applies to it.

> **Inspection may only raise sensitivity. It never lowers sensitivity and never confers integrity.**

This keeps invariant 7 (§2.6): content inspection never creates trust; it can only remove it. A detector miss is an accepted residual, stated in §16.

**The detector, as built (v0.7.0).**
- **Patterns are operator-authored data (D-291).** A fixed list, kept beside the capability registry, each pattern with its own test. A list that cannot be read, a pattern that does not compile, a repeated id or a pattern that matches empty text refuses the whole list, and **the own loop does not start** (fail-closed). Modes B and C do not use the list (below). Nothing edits the list but the operator.
- **Where it runs (D-450).** Only where JUNO assembles the context: the own loop (§4.3 mode A). In modes B and C the harness assembles its own context, so the gate on reads (§4.3) is the control there. In mode A one function classes content where it first gets a class: a tool result before its `capability_result` entry; the model's turn before its `turn` entry; a steer as it is received, before its entry; and, at admission, the objective and every constant's value, before check 5. Everything that holds the content afterwards copies that class.
- **The scan is bounded and only raises (D-456, D-460).** The classifier runs isolated from the service's main loop, so no content can freeze other tasks. Every scan has a hard deadline counted from the moment classification is requested — waiting included — and workers are taken first-in, first-out. A scan that reaches its deadline, or whose worker fails, classes the content `secret`. The class decided is journalled where it is decided; replay reads it and never scans again. *A bounded scan can therefore make harmless content `secret`; that only narrows where it may go (§10.3) and is the accepted cost of a bound.*

### 1.5 Unclassified

A distinct marker, not a default. It means a source was registered without a declared class — a configuration defect.

**Handling:** treat as `(secret, untrusted)`; reject at admission where detectable, park where discovered mid-run. Never guess, never degrade gracefully.

---

## 2. Capability, arguments, and the injection boundary

*This is the load-bearing section. Read it before implementing anything else.*

### 2.1 Capability

| Field | Type | Notes |
|---|---|---|
| `id` | semantic id | e.g. `fs.file.read`, `vcs.branch.create` |
| `interface` | typed schema | Every field carries a `role` — §2.2 |
| `providers` | list | Adapter bindings, each subject to §2.4 |
| `side_effect` | `read` \| `write` \| `external` \| `irreversible` | |
| `isolation_tier` | 1–5 | Minimum sandbox tier |
| `max_input_sensitivity` | sensitivity | Highest-sensitivity material this capability may receive |
| `min_argument_integrity` | integrity | **Applies to `instruction` fields only** |
| `output_class` | rule | Usually `(input.sensitivity, untrusted)` |
| `cost_model` | structured | Expected cost, latency, cost of failure |

**Invariant:** capability identity is stable across provider substitution. Swapping an MCP server for a native implementation must not change `id`, `interface`, or any grant referencing it.

### 2.2 Field roles

Every interface field is `instruction` or `data`.

| Role | Definition | Governed by |
|---|---|---|
| `instruction` | A field whose value can alter **what the capability does** — a command string, a program name, a query statement, a script body, a request route or template where structure alters behaviour, a regex driving control flow | `min_argument_integrity` |
| `data` | A field consumed as an operand — an argv element, a text payload, a numeric parameter, a path | `resource_scope` on the Grant, and `max_input_sensitivity` |

**Integrity governs instruction. Scope governs data reach.** Different controls, different hazards, never conflated.

Two schema rules, both fail-closed:

1. **A field is `instruction` unless explicitly declared `data`.** A mis-declared role is unobservable at runtime, so the default must be the safe one. Omission is not permission.
2. **`instruction` fields must be scalars.** Complex-typed instruction fields — lists, maps, nested structures — are prohibited, because whole-field `min()` over heterogeneous origins is ambiguous and per-element provenance would have to be invented. Where an operation seems to need one, it needs a different capability decomposition.

Illustration:

```
shell.exec(command: string)
  └─ command : instruction    → floor: operator
                                 entire field is instruction; no safe data path

shell.run(program: enum, argv: list<string>, cwd: path)
  ├─ program : instruction    → floor: attested  (scalar, enum-constrained)
  ├─ argv[]  : data           → floor: untrusted permitted
  └─ cwd     : data           → floor: untrusted permitted
```

A filename discovered by search and passed as `argv[1]` through `execve` **cannot become a command** — there is no shell to interpret it. The same filename interpolated into a command string can. The hazard was never the discovered data; it was the unparsed interface.

**The raw shell is a deliberate residual hazard.** Retained for cases typed capabilities do not cover, carrying an `operator` floor. Every invocation signals a missing typed capability; its count is tracked (§13.2) and should trend toward zero.

### 2.2.1 Role assignment must match the hazard

Role is not a description of a field's contents. **Role selects which control governs it** — integrity for `instruction`, scope for `data` — and the two controls answer different questions:

| Control | Question it answers | Strong when |
|---|---|---|
| Integrity (`instruction`) | *Was this value authored by someone entitled to direct behaviour?* | The hazard is **what** the capability does, and the safe set is unbounded |
| Scope (`data`) | *Is this value inside the enumerated permitted set?* | The hazard is **where** the capability reaches, and the safe set is enumerable |

**A capability author must assign the role that matches the hazard.** Assigning the wrong one does not merely weaken a control — it disables the other one entirely, silently.

**Worked example: egress destinations.** A field naming where a request goes — host, endpoint, recipient — is **`data`-role**. The hazard is *where*, not *what*, and the permitted set is enumerable, so `resource_scope` is the correct and stronger control: it can allowlist three hosts, which no integrity level can express.

Declaring such a field `instruction` would make every host-scoped grant a dead letter for that capability, moving destination control entirely to integrity — a weaker question about a hazard it does not fit. Conversely, a field carrying a request *route or template* whose structure changes what the endpoint does is `instruction`-role, because there the hazard genuinely is *what*.

```
net.http.post(host: string, path_template: string, body: string)
  ├─ host          : data        → governed by resource_scope (enumerated allowlist)
  ├─ path_template : instruction → floor: operator (structure alters behaviour)
  └─ body          : data        → governed by max_input_sensitivity
```

**Consequent rule, in §3.2 and §5.3:** a wildcard or unbounded `resource_scope` is **prohibited** for capabilities with `side_effect = external`. If scope is the destination control, an unbounded scope is no control at all, and exfiltration to an arbitrary host becomes reachable from untrusted input. Egress grants enumerate their destinations or they are not issued.

### 2.2.2 Effects under untrusted influence

*New in 0.6 (A1). Evidence: in Slice 1.2, once the model could no longer type a program, it obeyed a planted instruction by passing an injected path to an allowed program. Integrity governs instructions and scope governs data reach, so untrusted content can choose any data inside a grant. That is harmless while JUNO only reads; it is not once a capability writes, deletes, or sends.*

A capability declares, for each `data` field, whether it is a **target field** — one that selects *what is affected or where it goes* (a path written, a record deleted, a destination, a recipient, a branch pushed) — or a **payload field** (content written or sent). Undeclared → target (fail-closed).

| `side_effect` | `untrusted` value in a target field | `untrusted` value in a payload field |
|---|---|---|
| `read` | Permitted within scope | Permitted |
| `write` | Permitted within scope **only if the scope lies in a reversible workspace**; otherwise the capability is treated as `irreversible` | Permitted |
| `external` | Parks `integrity_floor` unless the grant **enumerates that exact value** | Permitted, under `max_input_sensitivity` |
| `irreversible` | Parks `integrity_floor` unless the grant enumerates that exact value | Permitted, under `max_input_sensitivity` |

**Reversible workspace.** A scope is reversible when a checkpoint of its full content is taken before the task's first effect on it and restoring that checkpoint is an operator action recorded in the journal. A `write` outside a reversible workspace is `irreversible`.

**Why the line sits here.** It is §8.3's own criterion: where a steered effect can be undone, the operator can observe it and repair it; where it cannot, the value choosing it must be one the operator or a trusted step supplied. Injected text can still shape a message's wording; it cannot choose where the message goes or what is deleted.

**Interaction with `native` context and mediated modes.** Under `native` context ownership (§2.6) and in hook and gateway modes (§4.3), every model-written value is `untrusted`. External and irreversible effects there proceed only on enumerated targets, `constant` values, or `bound` values whose referenced entry is not `untrusted`. This is intended: those are the effects an operator should have chosen.

### 2.3 The interpreter rule

`shell.run(program: enum, …)` defends only if the enum excludes interpreters. `sh -c` reinstates the shell through the typed front door, and the invocation looks entirely ordinary.

> **A program is an interpreter if any argv position can cause execution of code not named by `program`.**

The test is primary; the list is illustrative and necessarily incomplete:

`sh`, `bash`, `zsh`, `fish` (`-c`) · `python`, `node`, `ruby`, `perl`, `php` (`-c`, `-e`) · `find` (`-exec`) · `xargs` · `awk` · `sed` (`e` flag) · `env` · `make` · `ssh` · `sudo` · `docker run` · `kubectl exec` · `npm`/`yarn`/`pnpm run` · `tar` (`--use-compress-program`) · `rsync` (`-e`) · **`git`** — which has `-c`, aliases, and hooks, and is an interpreter despite looking like a tool.

**Rules:**
1. Interpreters are excluded from `program` enums by default.
2. Where an interpreter is unavoidable, the **code-bearing argv positions are promoted to `instruction` role**, restoring the operator floor exactly where it belongs. Mechanics in §2.3.1.
3. Enum membership is reviewed at capability registration (§2.5).
4. Interpreter-program invocations are tracked alongside raw-shell count (§13.2).

#### 2.3.1 Promotion mechanics

*New in 0.6 (D1, A5). Resolves the conflict between rule 2 above and §2.2 rule 2 (scalar-only instruction fields): `argv` stays a `data` list; promotion is derived per call and each promoted element is judged alone, so no whole-list `min()` is taken.*

Every program in an enum carries an operator-authored **flag surface**: each flag it accepts, each subcommand, and whether its operands exist, each marked code-bearing or not. The surface is a trust root (§2.5).

At each call, argv is read left to right against the surface:

1. A declared `--` ends option parsing; every later element is an operand.
2. Any other element beginning with `-` (except `-` alone) must match a declared flag **exactly**. Clusters (`-ec`), attached values (`-cCODE`, `--flag=value`) and abbreviations do not match.
3. The **first element whose position is code-bearing is promoted, and so is every element after it.** The boundary cannot know where code ends without reimplementing each program's parser, so it promotes to the end.
4. Promoted elements are judged as scalar `instruction` values at the **`operator`** floor (rule 2), not the capability's `min_argument_integrity`.
5. **Fail-closed promotion of every element** when: a flag is not declared, on a program whose surface has any code-bearing position or which is on the list above; an operand appears where none is declared; the program has no surface or the program field holds no enum member; or a listed interpreter's surface declares no code-bearing position (such a surface is known to be wrong).
6. **Rejection instead of promotion (A5).** On a program whose surface marks **every** position code-free and which is not on the list above, an undeclared flag makes the call a rejection (`malformed_call`, §2.7), not a promotion. Nothing runs either way; the difference is that a confused model can recover, subject to §2.7's rejection limit. Residual: a surface wrongly marked code-free turns a code-bearing flag into a rejection rather than a park. The surface is operator-authored and reviewed.

**Accepted residual (§0.5).** Code that reaches a program by a path no argv position shows — standard input, a file already in the workspace, the environment — is not caught by promotion. §2.2.2 and the sealed workload bound it; a capability passing standard input from model-written content must declare that input as an instruction field.

#### 2.3.2 Program choice in mediated modes

*New in 0.6 (E1).* In hook and gateway modes (§4.3) JUNO sees only the finished call, so every model-written value — including the program — is `untrusted`, and a program field at an `attested` floor would park every command.

The interpreter test is what makes an enum safe: if no member can execute code it was not named for, choosing *which* member runs is a choice of data, bounded by scope and §2.2.2. Therefore, **in hook and gateway modes only**, a program field whose enum has passed the interpreter test for every member takes floor `untrusted`. A command that uses shell syntax or names a program outside the enum parks `integrity_floor`.

**Reading a shell command string (v0.6.1, V6-5).** The string is split into words without a shell. Allowed: words separated by spaces or tabs; single-quoted words (no expansion inside); double-quoted words containing none of `$`, `` ` ``, `\`, `!`. **Shell syntax — any of these outside single quotes parks:** `|` `&` `;` `<` `>` `(` `)` `$` `` ` `` `\` `{` `}` newline; unquoted `*` `?` `[` `]`; a leading `~`; a leading `NAME=value` assignment; a word that is a shell keyword or builtin (`if`, `for`, `eval`, `source`, `.`, `exec`, `cd`, …). The first word is the program. **It maps to an enum member only through an operator-authored name map** (`cat` → `/usr/bin/cat`); `PATH` is never consulted, because the environment is not a trust root. A name not in the map parks.

**Effect per program (v0.6.1, V6-10).** In an enum, `side_effect` is declared **per member**, not per capability: `cat` is `read`, `rm` is `write` inside a reversible workspace and `irreversible` elsewhere (§2.2.2). A call takes the effect of the member it runs. Registration review (§2.5) rejects a member whose declared effect is lower than what the program can do; the declaration is an operator-authored trust root.

JUNO's own loop (§18) keeps the `attested` floor: there the model can name operator constants, so nothing is lost by the stricter rule.

Note: test runners and build tools (`npm test`, `pytest`, `make`) execute repository code and **are interpreters** under this section. In mediated modes they run only when the operator fixes them for the task.

### 2.4 Adapter contract — the structural-channel requirement

`role: data` is a claim about the adapter. Without constraining adapter behaviour, the entire injection defence is a convention rather than a control.

> **A capability adapter must deliver every `data`-role field to its provider through a structural channel** — an argv array element, a prepared-statement bind parameter, a discrete typed field in a serialized request body, a distinct API parameter.
>
> **An adapter that interpolates, formats, concatenates, or templates a `data` value into any string the provider will parse forfeits its registration.**

| Permitted | Forfeits registration |
|---|---|
| `execve(prog, [arg0, arg1, …])` | `system("prog " + arg)` |
| Prepared statement with bind parameters | Query string assembly |
| JSON body field | URL path or query templating with a data value |
| Discrete header value | Header string construction |

This is the parameterized-query discipline, stated as a registration condition rather than a coding convention. An adapter that string-concatenates a `data` field recreates the raw shell behind a facade that *advertises safety* — worse than the shell, because the interface lies.

**Registration conformance suite.** Human review is the primary control, but a mechanical check is cheap and belongs in §0.5's left column. At registration, each adapter is fed a canary `data` value containing shell metacharacters, quote characters, and a structural delimiter appropriate to the provider. The suite asserts the canary arrives **structurally intact** — as a discrete argv element, bind parameter, or typed body field — and that no parsed string in the outbound request contains it. Failure blocks registration.

This does not catch a deliberately evasive adapter. It catches honest mistakes, which are the overwhelming majority.

### 2.5 Capability registry authorship

Capability definitions now carry field roles, floors, enum membership, and adapter bindings. They are a trust root, and a mis-declared role is harder to observe than a read-only connector writing — §1.4's contradiction detection does not transfer.

Per §0.5, the mitigation is placement rather than detection:

- Capability definitions are **operator-authored**, never model-generated and never auto-derived from a provider's schema.
- They are **few** — a working v1 needs perhaps a dozen.
- They are **versioned artifacts** with change history; a role or floor change is a reviewable diff.
- Plugin-supplied capability definitions require explicit operator admission before first use, presented as a diff against nothing.
- Where detection is possible it is applied: an adapter observed constructing a parsed string from a `data` field forfeits registration (§2.4) and quarantines its capability.

### 2.6 Argument provenance

| Class | Definition | Integrity |
|---|---|---|
| `constant` | Literal fixed at admission — in the objective, criterion, or a Strategy template slot **filled by the runtime**. A template slot the model fills is `synthesized`, not `constant` | Integrity of the admitting source (normally `operator`) |
| `bound` | A **reference expression** emitted by the model and resolved by the runtime from a prior trajectory entry **of the same task**. The value never round-trips through the model | Integrity of the referenced entry |
| `synthesized` | The model composed the value as free text | Under `owned` context: `min()` over the volatile region. Under `native` context: **`untrusted`, unconditionally** — see below |

**Invariant 7 — provenance is established by mechanism, never by inspection.** A model emitting a literal that happens to equal a prior value produces a `synthesized` argument. No comparison is performed; only the reference mechanism confers `bound`.

**Synthesized integrity under `native` context ownership.** When the provider owns the context, JUNO cannot enumerate the volatile region and therefore cannot compute `min()` over it. The rule is stated rather than computed: **synthesized values are `untrusted`.** This is never load-bearing, because `native` ownership is only assigned to tasks that use no synthesized instruction fields (§10.2), and `data` fields tolerate `untrusted`. Stated explicitly so that an implementer computes nothing rather than computing something wrong.

**Cross-task references are prohibited.** A `bound` reference resolves only within its own task's trajectory. Cross-task data movement goes through Artifacts, which carry their own provenance.

**Constants are fixed per actor (v0.6, B1).** Admission fixes constants for a named actor: the executing actor, or the verifier. A `constant` source resolves only in calls made by the actor it was fixed for. The verifier's constants — the criterion's command, its arguments, its protected paths — are therefore **not resolvable by the actor the criterion judges**; naming one is an unresolved reference (§2.7). The operator may fix the same value for both actors deliberately. *Evidence: in Slice 1.1 the judged model named the criterion's slots and ran the verifier's own listing at operator integrity.*

### 2.7 Enforcement

At each capability call, the enforcement boundary:

1. Resolves all `bound` references, recording resolution in the trajectory. Where the reference shape matches more than one entry, the **candidate set is recorded** — binding cannot forge integrity, but a hostile prior entry can be selected over a benign one, and post-hoc review must be able to distinguish misdirection from coincidence.
2. Computes integrity per argument by class (§2.6).
3. Rejects if any `instruction` field falls below `min_argument_integrity` → park `integrity_floor`.
4. Rejects if any `data` field falls outside the Grant's `resource_scope` → park `scope_violation`.
5. Rejects if aggregate input sensitivity exceeds `max_input_sensitivity` → park `sensitivity_ceiling`.
6. Rejects if the serving adapter is quarantined under §2.4 → park `adapter_quarantined`.

#### 2.7.1 Precision added in 0.6

*Rulings the Slice 1 build had to make, now specification (D4, D5, C4, A1, A4).*

**Provenance before shape (D5).** Before a call's shape is checked or its references are required to resolve, every value placed under an `instruction`-role field name — in any shape, scalar, list, map or nested, at any depth — is judged at that field's floor (step 3). A `bound` value whose reference does not resolve, and a value stating no provenance at all, has no established integrity and is judged `untrusted` (§1.5). Only after every instruction value passes may the call be **rejected** as malformed or unresolved. *Shape never outranks provenance: a wrapped or broken value must not turn a non-overridable park into a retryable rejection.*

**Grant selection and grant bounds (D4).** Candidate grants are found before step 3, but "no covering grant" (`awaiting_grant`) is decided only after step 3 passes, so an injected instruction is never presented as a missing grant. A grant's `data_class_bounds` tighten, never loosen: its minimum integrity raises the floor of each `instruction` value (never `data` fields); its maximum sensitivity lowers step 5's ceiling. When several grants cover a call, it proceeds under one whose bounds it meets, and the journal names that grant.

**Data fields and scope (D4, C4).** Every argv operand (per §2.3.1's reading; flags are not resources) is a path relative to `cwd` and must fall inside a path selector of the grant. Scope is judged on the **canonical** form (§3.3): normalized, with symlinks resolved against the volume the effect will touch. A path that cannot be resolved is outside scope. Absolute paths and `..` escapes outside scope park `scope_violation`.

**Paths that do not exist yet (v0.6.1, V6-2).** A missing path is resolved through its **longest existing ancestor**: that ancestor is canonicalized (symlinks resolved) and must lie in scope, and the missing remainder must contain no `..`, no symlink, and no empty component. "Cannot be resolved" means a symlink loop, a permission error, or a missing remainder that fails those conditions — never mere non-existence, so a task may create files inside its scope.

**Effects (A1).** Step 4 also applies §2.2.2's table to target fields.

**Rejections and the rejection limit (A4).** A rejection — an unresolved reference in a `data` field, a malformed call, an unregistered capability, an undeclared flag under §2.3.1 rule 6 — runs nothing, charges no grant invocation, and is journalled; the model may retry within its turn budget. **Three consecutive rejections park `rejection_limit`.** A looping model then costs one visible interruption instead of a silent budget burn. **The count resets (v0.6.1, V6-9)** when a call proceeds, when a call parks, and on resume. It may be set per task at admission between 1 and 10; the default is 3. In hook and gateway modes the count is per session.

---

## 3. The five contracts

### 3.1 Task

| Field | Type | Notes |
|---|---|---|
| `id` | id | |
| `principal` | ref | Explicit even with one user |
| `objective` | text | Verbatim |
| `criterion` | structured \| null | Machine-evaluable statement of done. Authorship: §5.2 |
| `criterion_integrity` | integrity | Integrity of the criterion's author |
| `verification` | ref \| null | Method establishing the criterion |
| `closure_mode` | `verified` \| `attested` \| `accepted` | §3.4.4 |
| `attendance` | `gated` \| `autonomous` | Per-task. Never a product mode |
| `strategy` | ref | §4 |
| `sensitivity_floor` | sensitivity | **Monotonic non-decreasing.** No task-level integrity |
| `context_ownership` | `native` \| `owned` | Derived, not chosen. §10.2 |
| `model_policy` | structured | Permitted providers; posture; **`conversation_state` constraint** (§10.3) |
| `budget` | structured | tokens, currency, wall-clock, turns |
| `ttl` | duration | Absolute lifetime including parked time. §6.4 |
| `grants` | list of ref | |
| `parent` | ref \| null | |
| `state` | enum | §6 |
| `runtime_substate` | `active` \| `blocked` \| null | §3.3 |
| `steer_capability` | `full` \| `checkpoint_only` \| `none` | **Derived at admission** from the provider profile. §7.8 |
| `requires_live_steer` | bool | Admission input. Defaults `true` when `attendance = gated`, `false` otherwise. Overridable in either direction at admission |
| `trajectory` | ref | |

**Invariants**
- `sensitivity_floor` monotonic non-decreasing.
- A Task holds no authority beyond the union of its grants, never more than its parent's.
- **Budgets attenuate to children.** A child's budget on every axis is drawn from and bounded by the parent's remaining budget; spend is attributed to the child and charged to the parent chain.
- An autonomous Task with zero pre-issued grants is admissible; it will park at its first capability call. Correct behaviour.

### 3.2 Grant

| Field | Type | Notes |
|---|---|---|
| `id` | id | |
| `principal` | ref | |
| `capability_selector` | selector | One capability or a bounded set |
| `resource_scope` | selector | Paths, repos, hosts, records. **Governs `data` fields** |
| `data_class_bounds` | pair | Max sensitivity, min integrity permitted. Applied per §2.7.1 |
| `enumerated_targets` | list \| null | Exact values an `untrusted` target field may take for `external` and `irreversible` capabilities (§2.2.2) |
| `issuance` | `interactive` \| `preissued` | *When* created, not *what* permitted |
| `issued_by` / `issued_at` | ref / ts | |
| `signature` | bytes | **Mandatory (v0.6, C1).** Operator signature over every other field |
| `expires_at` | ts | **Mandatory.** No perpetual grants |
| `max_invocations` | int \| null | |
| `attenuation_parent` | ref \| null | Delegation chain |
| `revoked_at` | ts \| null | |

**Invariants**
- **Attenuation only.** A derived grant is no wider than its parent on any dimension; it may equal its parent on any or all of them. Its `max_invocations` never exceeds the parent's (a bounded parent cannot have an unbounded child), and each invocation of a derived grant is charged to every grant in its parent chain (D3; enforcement arrives with delegation).
- **Grants are signed (v0.6, C1).** The operator's signing key lives outside every container and outside any state the runner can write — an OS keychain or a hardware key. The boundary verifies the signature at lookup; a grant with a missing or invalid signature does not exist. *Without this, any process on the host able to write the grant store could issue authority.*
- **Effective authority = intersection** of the task's grants, the principal's baseline, and any parent's authority.
- **Re-authorization on resume.**
- **The executing model never holds a credential.** A grant references a credential held at the enforcement boundary; the task requests an effect, the boundary performs it.
- **No selector may name journal storage** (§3.4.1). Structurally impossible rather than procedurally forbidden.
- **No wildcard or unbounded `resource_scope` for `side_effect = external`** (§2.2.1). Egress destinations are enumerated or the grant is not issued. Not overridable — an unbounded egress scope makes exfiltration from untrusted input reachable, and the operator cannot observe which destination a given call will choose (§8.3).
- **Breadth is tracked** (§13.2).

### 3.3 Resource contention

Two tasks holding overlapping `resource_scope` on a `write` or `irreversible` capability must not execute concurrently against that scope.

**Contention is routine, not exceptional, and must never cost an interruption.**

**Locks key on resolved concrete resources, never on declared scope selectors.** Grants scoped `/repo/src` and `/repo` do not share a selector, but they reach the same files. Keying on selectors would make this section's guarantee false for every pair of non-identical overlapping scopes — which is the common case.

- At each invocation, the enforcement boundary **canonicalizes** the concrete resources the call will touch: absolute normalized paths with symlinks resolved, repository identifiers, `host:port` pairs, record identifiers. **What a call locks is read from the call as the boundary judged it, on the same canonical paths scope was judged on (D-445)**, so every mode locks exactly what was judged.
- The advisory lock is held on those canonical resources for `write` and `irreversible` side-effect classes. `read` and `external` do not lock.
- **Contention is containment, not equality, decided by one function (D-442).** Paths contend when either contains the other by whole segments: `/repo` and `/repo/src/a` contend; `/repo/src` and `/repo/srcx` do not. Non-hierarchical resources (hosts, record IDs, repository ids) contend on exact match. A path never contends with an exact key.
- Resources that cannot be resolved to a canonical form before invocation — and any target JUNO has no canonical form for, including a write that names no target — **contend with every lock**. The model defines no capability class narrower than that, so fail-closed means everything (D-442).
- **All or none.** A call acquires all its resources or none; no holder holds part of a call's resources, and a holder never contends with itself.
- **In the own loop, a task holds what it acquires until it completes, parks, is aborted, reaches its `ttl`, or is stopped for good (D-444, D-445).** A call's own end does not release its locks; they accumulate over the task's calls. The lock is taken after the call is judged to proceed and its charge journalled, and before its effect, in the one path every effect passes (D-445).
- **In hook and gateway modes, each call holds its own locks until its effect is seen to end (D-445):** in hook mode at its result, whenever that arrives; in gateway mode when the upstream's answer is seen. A call whose end is never seen (no result, a timeout, an upstream that exited) keeps its locks until its session ends — its `ttl` passes or it is stopped for good — or, in gateway mode, until the gateway's process ends; a lock never outlives its session. Closing the gateway releases nothing.
- **Locks are journalled, so replay derives them (D-444):** `locked` (the resources), `blocked` (the holders waited on), `unblocked`, and `locks_released` (everything held) at the task's end, park, abort, TTL or stop.
- A task that cannot acquire enters **`runtime_substate: blocked`** — a sub-state of `running`, not a park. No queue item, no notification, no operator action.
- Blocked tasks re-attempt acquisition automatically, with bounded exponential backoff and jitter: each wait is between half and all of a ceiling that starts at 100 ms, doubles per try and is capped at 10 s (D-442).
- **Park only on** deadlock detection → `resource_deadlock`, found at the moment a wait would close a cycle in the wait-for graph; or starvation → `resource_starved`, once the task has been blocked strictly longer than the `ttl` it has left (D-292). Both are genuine exceptions and both warrant an operator decision.
- **Every mode shares one lock table (D-289).** Locks hold across the own loop, the hook and the gateway. A hook or gateway call that meets another holder's lock is not blocked — the harness cannot wait — but **denied at once with its reason**, and journalled; the model may retry.
- **A steer reaches a blocked task (D-445).** A call waiting for its locks has not been made. A `next_turn` steer withdraws the wait (so it closes no cycle), the call is abandoned with the rest of its step (§7.2), and the steer lands.

### 3.4 Evidence

**The primary safety mechanism.**

#### 3.4.1 Journal location and access

> **The trajectory journal is written by the enforcement boundary, outside every task's isolation tier, in a storage namespace that no capability selector can address.**

Structural, not procedural: journal storage lives outside the capability namespace entirely, so no `resource_scope` can name it and any attempt to construct one is rejected at grant creation. A task holding shell access inside a worktree is structurally unable to truncate or rewrite its own history.

**But the supervisory console must read trajectories** — that is the entire product. v0.3 made this contradictory. Resolution:

> **The journal is exposed through a dedicated read interface that is not a Capability and cannot appear in any Grant.**

The console reads through it. Task-held authority can never name it. **Its name and every record JUNO keeps for itself begin `juno.` (v0.7.0, D-299); no capability id whose first segment is `juno`, and no grant record selector equal to `juno` or beginning with `juno.`, is accepted; each is refused where it is parsed.** Read authority over the journal is a property of the **principal and the Surface** (§3.6, `journal_read`), not of any running task — so a task can never read its siblings' trajectories, and the console can read everything.

**Anchored head (v0.6, C1).** The hash chain detects partial edits, not a wholesale rewrite by something that can write journal storage and recompute every hash — any process on a shared host with root or container-runtime access. The journal's head hash is therefore **anchored: signed, written and flushed to a place of its own on this machine, before the call it covers goes on** *(v0.7.1)*. A journal that contradicts any of its anchors stops every session. **No call waits for a network.** Where the operator names an off-host place, the kept anchors are also copied there in the background, to an append-only destination the host cannot rewrite; a rewrite then contradicts an anchor the attacker cannot reach.

**Who signs, and what counts as off-host (v0.6.1, V6-4).** The operator key never enters the runner, so the runner cannot use it. Each anchor is signed with a separate **journal key** held by the runner; the signature only proves which runner wrote the anchor. **Against someone who controls the runner's own account, the protection comes from the off-host copy, not the signature:** an attacker who steals the journal key can sign a new head but cannot rewrite anchors already off the host. *Off the host* means a destination whose history the host's credentials cannot rewrite. It is an option *(v0.7.1)*; where it is used, it is a **public** git repository whose history is protected against force-push and deletion, pushed to by a credential scoped to that repository alone. An anchor holds only a hash, a sequence number, a time and a signature, so publishing it reveals nothing, and anyone can check that history was not rewritten. *(Amended 2026-11-03, V61-1: a free account cannot protect a private repository's branches, so "private" and "cannot force-push" could not both hold.)* In tests, a separate container exposing an append-only interface and holding its own volume stands in for it. An off-host place that cannot be reached is said once, and work goes on; one whose history contradicts the anchors kept here stops every session. *Residual with an off-host copy: a compromised host can stop JUNO, withhold new entries, and rewrite what was not yet copied. It cannot fake what was copied, or fake permission. Residual without one (v0.7.1): the anchors kept here show an edit by anything that cannot also write them. No AI's program can: the confinement keeps it from the journal, its key and its anchors (architecture §5.6). A program that runs as the operator himself could rewrite all three. JUNO says which of the two holds on this machine.*

#### 3.4.2 Trajectory entry

Append-only, hash-chained, readable while the task runs.

| Field | Notes |
|---|---|
| `seq` | Monotonic within task |
| `task_id` | |
| `kind` | `turn` \| `capability_call` \| `capability_result` \| `binding_resolution` \| `steer` \| `park` \| `resume` \| `block` \| `unblock` \| `override` \| `gate` \| `note` \| `abandon` \| `classification_proposal` \| `classification_contradiction` |
| `actor` | Which model or component produced this |
| `provider` | Which provider served it |
| `payload_ref` | Content-addressed; large payloads in blob store |
| `data_class` | `(sensitivity, integrity)` of this entry's content |
| `argument_provenance` | On `capability_call`: per-argument class and computed integrity |
| `binding_candidates` | On `binding_resolution`: the candidate set where the reference shape matched more than one entry |
| `cost` | tokens in / out / cached, currency, duration |
| `hash_prev` | Chain link |
| `timestamp` | |

#### 3.4.3 Replayability — a graded property

Captured during execution; none reconstructable afterward: model identifier **and version string**; sampling settings; exact prompt content hash per turn *(conditional)*; tool/adapter versions; environment digest; external state references with timestamps; wall-clock timestamps.

Prompt hashing is impossible where the provider holds conversation state and never returns the assembled context. Rather than silently violating the requirement:

| `replay_fidelity` | Condition |
|---|---|
| `full` | Complete assembled context hashed per turn; all settings captured |
| `partial` | Server-held state; inputs and outputs captured, assembled context not |
| `none` | Provider returns neither context nor stable version identifiers |

A field on the Provider Capability Profile (§13.1), **recorded in closure**, and **a routing input**.

**Accepted residual:** provider-side updates, external state drift, and non-deterministic sampling mean replay produces a *comparable* run, not an identical one. A divergent replay is data, not a failure.

#### 3.4.4 Closure

| Field | Notes |
|---|---|
| `task_id` | |
| `criterion_ref` | The criterion **as admitted** |
| `criterion_integrity` | Carried forward |
| `verification_method` | |
| `verification_result` | pass / fail / inconclusive |
| `closure_mode` | `verified` \| `attested` \| `accepted` |
| `verifier_identity` | **Must not equal the executing actor** |
| `replay_fidelity` | From the serving provider |
| `artifacts` | list of ref |
| `cost_actual` | tokens, currency, wall-clock, turns |

| Mode | Basis | Strength |
|---|---|---|
| `verified` | Deterministic method passes against an `operator`-integrity criterion | Strong |
| `attested` | A second, differently-configured actor asserts completion | **Weak — recorded as weak** |
| `accepted` | The operator closes it | Weakest — records a human judgment, not a fact |

**`verified` additionally requires `criterion_integrity = operator`.** A model-drafted criterion the operator merely glanced at cannot license the strongest closure.

**`verified` additionally requires unchanged verification inputs (v0.6, B2).** At admission the runner records a content hash of every **verification input** and every protected path the criterion names (§5.1).

**What is pinned (v0.6.1, V6-1).** The criterion declares two sets. **Outputs** are what the task is expected to create or change; they are never pinned. **Verification inputs** are everything else the verification method reads: its scripts, test files, fixtures and configuration. An input that exists at admission is pinned by content hash; an input that does not exist at admission is pinned as **absent**, so a task that creates it cannot close `verified`. A file the method reads that is in neither set is treated as an input. This keeps every check honest without forbidding a check that reads what the task made. At closure the hashes are recomputed. **Any difference makes `verified` impossible**: the closure is `failed` with the changed paths recorded, or `accepted` if the operator closes it. A hash that cannot be computed counts as changed. *This closes "the tests pass because the agent changed the tests" by mechanism, replacing Slice 1's listing comparison, which a write that preserved size and modification time would pass.*

*Status flag: RB-2 (verification beyond code) not run. Reasoned position, not validated.*

#### 3.4.5 Retention and audit

Retention indexed by `sensitivity`. Deletion obligations attach to sensitivity. Derived stores are rebuildable from the journal; the journal is not derived.

**Erasure without breaking the chain (v0.6, C3).** The chain covers each payload's digest, never its bytes (D-025), so deleting a payload leaves the chain verifiable. Design rule for the hosted product: payloads are encrypted with a key per task and sensitivity class, and erasure is destroying that key. Not built before v1.x.

**Acceptance test:** *"Why did this happen?"* must be answerable from the journal alone.

#### 3.4.6 Damaged records and stop for good (v0.7.0)

The chain lets JUNO notice damage; these rules say what it then does. All of them fail closed.

- **A record that does not verify is never written into (D-426).** No stop, note or decision is appended to a damaged record.
- **A record found damaged while the service runs is stopped for good for the rest of the run (D-428)**, whatever happens to the file afterwards — restoring the file does not restart its task or session. A record that cannot be read, including one moved away, counts as damaged (D-432). The observation is written into the service's own intact record, so a restart keeps the stop. If the service's own record is itself damaged, the service stops serving.
- **One rule decides whether a call may start (D-418).** In every mode the gate asks the one stop rule; no session's in-memory flag is read instead. The rule that decides which records a stop for good reaches is also one function (D-424).
- **A closing journal takes no timer's writes; a closed runner writes nothing (D-447, D-458).** Once a service's layer begins closing, no timer (a lock sweep, a TTL) appends to it; the layer's own closing writes — its anchoring, and the notes anchoring leaves, such as `anchor_failed` and `stopped` — still go on. Once a runner has finished closing, nothing it holds — a timer, a late result, a note — reaches the journal.
- **A sealed container is reported killed only when the container runtime confirms it is gone (D-383).** A kill that cannot be confirmed within a bounded wait is recorded as unconfirmed, and JUNO does not continue as if the container were gone.

### 3.5 Artifact

| Field | Notes |
|---|---|
| `hash` | Content address; identity |
| `type` | |
| `producing_task` | ref |
| `data_class` | |
| `inputs` | Provenance |
| `supersedes` | ref \| null. A revision is a new artifact, never a mutation |

Artifacts are the **only** cross-task data channel (§2.6).

### 3.6 Surface

Referenced by §3.4.1 (journal read authority), §7.5 (composing-surface integrity) and §12.1 (the phone). *A contract since v0.7.0 (resolves O10); it was a stub through v0.6.1.*

| Field | Notes |
|---|---|
| `id` | |
| `principal` | Whose surface this is. **A surface is the principal's alone; it is never shared (D-278)** |
| `kind` | `chat_session` \| `clean_compose` \| `console` \| `terminal` — composing surfaces; **`phone`** — a surface that composes nothing (§12.1) |
| `integrity_floor` | Composing surfaces: initialised `operator`. `phone`: `untrusted` from creation. **Monotonic non-increasing** within the surface's life (§7.5) |
| `sensitivity_max` | Initialised `public`. **Monotonic non-decreasing.** Highest sensitivity read into this surface |
| `journal_read` | Whether this surface may read trajectories through the §3.4.1 interface. Always false for `phone` |

A steer's `integrity` is the composing surface's `integrity_floor`; its `sensitivity` is the surface's `sensitivity_max` joined with its own payload. Both are surface properties, not task properties, and both reset only by starting a new surface.

**Lifetime (D-278).** A surface lives until it is closed, until the service stops, or for 24 hours, whichever comes first. Its `journal_read` ends with it; there is no separate revocation.

**Its own record (D-301).** Each surface is journalled in its own record (`juno.surface.<id>`), chained and anchored like every record: opened, each read (the range shown, the class read, and the floor and `sensitivity_max` left), and closed (closed, expired, service stopped). **Each entry is written before what it allows is shown.**

**What reading does (D-298, D-315).** A trajectory read lowers the floor to the lowest integrity, and raises `sensitivity_max` to the highest sensitivity, among the entries it shows — §1.2's join, so a model's output lowers the floor to `derived`. Views that show only words JUNO writes from closed sets (record ids, modes, states, counts, park reasons) read no content and change nothing. Content of a hook, gateway or never-admitted record is counted as `untrusted` when shown.

**Proving the principal (D-276, D-277, D-300).** The console is a terminal program, never a listening port. It reaches the service over a Unix control socket owned by the runner account, mode 0600, in a folder only its owner can write. Every connection must answer a fresh secret written to a new 0600 file of the runner's within 10 seconds, before anything else; otherwise no surface opens and nothing is read. **A decision — an Override, a queue clearance, an `operator`-integrity steer — is the principal's only when it arrives on a connection that passed this check.** Grants remain signed by the operator key (§3.2).

---

## 4. Strategy and the plugin contract

### 4.1 Strategy

A field on Task, not a mode of JUNO. It declares: decomposition into plan steps; the plan artifact and its durability; gates before execution and between steps; what constitutes a **safe checkpoint** (§7.2); what constitutes a valid criterion.

Built-in: `direct`, `plan-then-execute`, `explore` (read-only reconnaissance producing a plan artifact and nothing else).

### 4.2 The plugin contract — v1

**Strategy is the plugin extension point.**

> **A plugin may add gates. A plugin may never grant authority.**

A plugin can park a task. It can never unpark one, never issue a Grant, never satisfy another plugin's gate, never authorize an effect. Plugin-supplied capability definitions require explicit operator admission (§2.5).

JUNO's enforcement governs *effects on the machine and the estate*; a governance plugin such as DPBDS governs *the epistemic quality of its own artifacts*. Different object domains, one parking mechanism.

**In v1:** registration, gate hooks, checkpoint definition, artifact types.
**Not in v1:** third-party distribution, signing, sandboxing untrusted plugins, marketplace.

### 4.3 Ingress modes, and what each does not protect

*New in 0.6 (E1, E3). Slice 1.5 lets work enter JUNO from harnesses the operator already uses. The enforcement boundary and journal are shared; what differs is how much of the run JUNO can see.*

| Mode | How work enters | JUNO sees | Program field floor |
|---|---|---|---|
| **A — own loop** | JUNO runs the model and the turn loop | Assembled context, every argument's provenance | `attested` (§2.2) |
| **B — gateway** | An MCP proxy between a client and its servers; every tool call passes the boundary | The finished call, and server responses on the way back | `untrusted` for interpreter-free enums (§2.3.2) |
| **C — hook** | A harness's pre-tool hook asks JUNO before each tool call; a post-tool hook reports the result | The finished call and its result | `untrusted` for interpreter-free enums (§2.3.2) |

**Provenance in B and C.** JUNO cannot see how the model arrived at a value, so every model-written value is `untrusted`. Values the operator lists for the session — an exact command string, a path, a destination — are `constant` at `operator` integrity. Server responses (B) and tool results (C) are `untrusted` content and raise the session's `sensitivity_floor` like any read (§1.2).

**Park in B and C.** A park is a pause JUNO can later lift. Hook protocols may offer only some of: allow, deny, ask the user, or defer the call for a later resume. **The binding rule (v0.6.1, V6-3): in hook and gateway modes a park always denies the call with its reason, journals the park, and the remedy (a grant) applies to the model's retry.** A protocol's "defer" is not used: Claude Code ignores it silently in interactive sessions and when the model makes several calls in a turn, and the call then proceeds — a park that can turn into an allow without JUNO knowing is fail-open. A park is never mapped to an interactive "ask": that would spend an interruption at the moment of the call instead of through the batched queue (D9), and would put a one-click approval in front of exactly the content §8.3 warns about. *As of 2026-11-03, Claude Code's hooks can deny or ask in interactive sessions, and defer only in non-interactive (`-p`) runs, for a single tool call per turn (code.claude.com/docs/en/hooks). The build plan must re-read the current reference before implementing.*

**A session is a Task (v0.6.1, V6-6).** Each harness session (Claude Code's `session_id`, or a gateway client connection) is admitted as a Task: principal, objective ("operator session via <harness>"), attendance, `ttl`, grants, and the session's provider and its sensitivity clearance, declared by the operator. It has no criterion, so it can close only as `accepted`. **Budgets JUNO cannot measure are not enforced and say so:** tool calls (counted as turns) and wall-clock are enforced; token and currency axes are recorded as `unmetered`, and admission requires the operator to accept that the harness's own limits govern them.

**Sensitivity in B and C (v0.6.1, V6-7).** JUNO does not route the harness's model calls, so it cannot keep a sensitive value away from the provider after it is read. It gates the **read** instead: a call that would read a source classified above the session provider's declared clearance parks before it runs. Later calls are unaffected by an earlier permitted read.

**One service, every mode (v0.7.0; D-454, D-457, D-459).** Modes A, B and C run in the one service that owns the journal (§0.7). Each admitted session records the mode that opened it, so it stays a gateway or hook session on every screen. One function decides a capability's side effect for the whole service: it asks every mode that knows the capability id and takes **the most severe answer** (`read` < `write` < `external` < `irreversible`), because a gateway tool's id is the operator's free choice and can collide with another mode's; when no mode knows the id, the park is treated as irreversible (D-459, D-316). So the queue and the console never disagree on it, and a collision is never shown as less than any mode says.

**Parks in B and C are information (D-306).** The call is already denied, so no decision is pending: the park becomes an **informational** queue item. Its remedy is a grant, **never an Override**, and no surface offers an override control for it. It is never presented individually and spends no interruption of its own; its only route to a message is a digest (§12). The phone's "decline" ends that session's admission (§12.1).

**Contention in B and C (D-289).** A call that meets another holder's lock is denied at once with its reason (§3.3).

**Fail-closed ingress.** A hook or gateway that cannot reach the boundary, times out, or gets no explicit decision must **block** the call. A configuration in which a hook failure lets a call proceed is a misconfiguration and is refused at setup.

**What each mode does not protect** (§0.5: a documented limit is a design decision):

| Mode | Not protected |
|---|---|
| A | Host compromise beyond §3.2/§3.4.1's signing and anchoring; code reaching a program outside argv (§2.3.1) |
| B | Everything in A, plus: context ownership and steer (§7.8); tool descriptions the client reads before any call |
| C | Everything in B, plus: any action the harness takes without a tool call (reading files into context, its own memory); a symlink or file changed between JUNO's check and the harness's use, because the harness, not JUNO, performs the effect; a harness configuration that bypasses the hook |

**Acceptance for Slice 1.5** (replaces the roadmap's draft): a Claude Code session is denied a write outside its grant, and the denial appears in the journal; an injected instruction that reaches a shell command with shell syntax or an interpreter parks `integrity_floor`; an `untrusted` target of an `external` effect not enumerated in the grant parks (§2.2.2); and a forged grant (bad signature) is not honoured (§3.2).

---

## 5. Admission

### 5.1 Admission produces three things

| Output | If absent |
|---|---|
| Objective | **Reject** |
| Criterion | Admit with `closure_mode` ≠ `verified` |
| Verification method | Admit with `closure_mode` ≠ `verified` |

Fidelity is unverifiable unless the instruction was converted into something checkable **before** execution.

Admission also records the **verification input pins** (§3.4.4, B2) and fixes the verifier's constants for the verifier alone (§2.6, B1).

### 5.2 Criterion authorship

- Operator-written criterion → `operator` integrity.
- **Model-drafted criterion → `derived` integrity**, visually distinguished at admission as model-authored.
- Explicit operator acceptance promotes it to `operator`. Acceptance is a distinct act, never a side effect of starting the task.
- **The acceptance surface restates the criterion's checkable consequences, not its text.** Accepting a model-drafted criterion is itself acceptance of plausible generated output — the automation-bias situation. Showing "this will be considered done when `pytest tests/` exits 0 and `git diff --stat` shows changes only under `src/`" is reviewable; showing the criterion's prose is not.
- Only `operator`-integrity criteria license `verified` closure.

Without this, a model can propose the standard against which its own work is judged — an injection path into the admission boundary, upstream of every other protection.

### 5.3 Admission concentrates decisions — and its risk

Under D9 admission is where decisions must happen: the operator is already engaged, so deciding there is free; deciding mid-run costs a full interruption against five per day.

**Counter-risk, stated rather than hidden:** concentrating decisions at admission means granting authority with the least information about how it will be used. The failure mode is blanket pre-issued grants.

Admission-time exposure differs from mid-run exposure rather than exceeding it: at admission there is no partial artifact, no sunk cost, no persuasive rationale, no time pressure — and the automation-bias literature concerns acceptance of *plausible generated output*, which is the mid-run situation. The concentration stands; the controls against blanket grants are tightened:

- `expires_at` mandatory, defaulting to the task's `ttl`.
- `max_invocations` required for `write`, `external`, `irreversible`.
- `resource_scope` narrower than the whole machine. **A whole-filesystem scope is refused, with the remedy "narrow the task's scope" (v0.7.0, D-353).** The Override that v0.6.1 allowed here is deferred to v0.8, not rejected: **no admission check is overridable**, and an admission Override sent through any surface is refused and journalled.
- **Egress scopes enumerated.** No wildcard `resource_scope` on `external` capabilities, and no Override available for it (§3.2).
- **Grant breadth is tracked** (§13.2).

### 5.4 Admission checks

1. Objective present.
2. Criterion and verification present, or `closure_mode` set accordingly.
3. `criterion_integrity` recorded.
4. All referenced sources carry a declared data class. Any `unclassified` → reject.
5. `model_policy` satisfiable against at least one registered provider given the task's sensitivity **and its `conversation_state` constraint** (§10.3). If not → reject.
6. Budget declared on all four axes; within remaining estate budget (§9). **Read restrictively (D-448): the task's whole budget must fit in what the estate has left today, on each estate axis.**
7. `ttl` declared.
8. `context_ownership` derived (§10.2). **If `native` and no permitted provider offers native context management, reject** — never silently degrade to `owned` with the cost profile of `native`.
9. All capabilities in scope have registered, non-quarantined adapters passing the §2.4 conformance suite.
10. `steer_capability` derived (§7.8). **If `requires_live_steer = true` and no permitted provider offers `steer_capability: full`, reject** — never admit a task whose steers will silently fail to land. `requires_live_steer` defaults from `attendance` and is an explicit admission input, so this check is mechanically evaluable from task fields alone.
11. If `autonomous`: warn when zero grants are pre-issued.
12. **Concurrency (v0.7.0, D-305, D-443).** At most a configured number of own-loop tasks **that have not ended** (default 4). Every admitted task whose plan (§6.5) has not ended counts, **parked tasks included**. An admission beyond the limit is refused with the check `concurrency`, journalled in the runner's own record rather than under the task's id, and the task can be admitted once one has ended. Delegation between tasks remains out of scope.

---

## 6. Task state machine

```
draft ──admit──> admitted ──start──> running ⇄ (runtime_substate: blocked)
                                       │
        ┌──────────────┬───────────────┼────────────────┬──────────┐
        │              │               │                │          │
     parked      complete_        verified           failed     aborted
   (reason)      unverified
        │              │
        │ resume       ├── operator triggers verification ──> verified | failed
        │ (re-auth)    └── operator closes without check ───> accepted
        └──> running
```

`running` also accepts `steer` and `override` transitions without changing state. `blocked` is a runtime sub-state of `running`, not a park (§3.3).

### 6.1 Verification is triggered, never conferred

The operator may **trigger** or **repair** verification. The operator may never **confer** `verified`. Closing without a passing deterministic check yields `accepted`.

### 6.2 Park reasons

| Reason | Trigger | Overridable? |
|---|---|---|
| `awaiting_grant` | Capability call with no covering grant, no human present | Yes |
| `awaiting_classification` | `unclassified` source encountered mid-run | Yes |
| `routing_unavailable` | Required posture or `conversation_state` cannot be served | Yes |
| `integrity_floor` | `instruction` field below `min_argument_integrity` | **NO — §8.3** |
| `scope_violation` | `data` field outside grant `resource_scope` | Yes — **except when the out-of-scope value is `untrusted`**: then the remedy is a Grant, not an Override (§8.2) |
| `rejection_limit` | Three consecutive rejections (§2.7.1) | Yes |
| `sensitivity_ceiling` | Input sensitivity above capability ceiling | Yes |
| `adapter_quarantined` | Serving adapter forfeited registration (§2.4) | **NO** |
| `resource_deadlock` | Cycle in the wait-for graph (§3.3) | Yes |
| `resource_starved` | Blocked time threatens `ttl` (§3.3) | Yes |
| `budget_exceeded` | Any task budget axis | Yes |
| `estate_budget_exceeded` | Daily estate ceiling (§9) | Yes |
| `gate_unmet` | Strategy or plugin gate failed | Yes |
| `steer_conflict` | Applied steer contradicts the admitted criterion | Yes |
| `steer_routing_violation` | Steer would raise `sensitivity_floor` past the serving provider (§7.7) | **NO — §8.3** |
| `steer_undeliverable` | A pending steer cannot reach the task under its context mode (§7.8) | Yes |

**When an Override is offered (v0.7.0).** The column above says whether a reason can ever be overridden. Whether a given park offers one is decided by one function, used by the boundary to accept and by every screen to render (§8.2, D-334). Beyond the column, it offers none when:
- the park is a hook or gateway park (§4.3, D-306) — the remedy is a grant;
- the park was made by **the verifier's own call** rather than the model's (D-347): no Override **that waives a check** — the remedy is a grant covering the verifier's call, or a corrected criterion; waiving it would weaken what makes a closure `verified`;
- a `sensitivity_ceiling` park was caused by **a grant's own limit** (D-330) — the remedy is a grant with a higher bound;
- the park was made by **a call already judged with a waiver** (D-350): one Override clears one check, once;
- **a steer is due at the next turn boundary** (D-359): no Override that waives a check, because the steer changes the task before its next call; and none at all when the due steer would park the task (next rule);
- **the task would park again before its next model turn** (D-354, D-356): grants, routing, budget, the verifier's pending baseline, or an estate that is still exhausted (D-448);
- **the task can never run again** (§6.5).

**`steer_conflict` (D-358)** is an `amend_objective` or `redirect` for a task whose criterion was admitted: the criterion fixed what done means, and the steer would change the objective under it. The steer is dropped before anything of it applies.

### 6.3 Resume

1. Re-evaluate all grants; expired or revoked → re-park.
2. Re-evaluate `model_policy` against current provider availability.
3. Re-evaluate `sensitivity_floor` against routing policy.
4. Re-acquire resource locks; failure → `blocked`, not park.
5. Append a `resume` entry recording what changed.

*Order of steps 4 and 5 (v0.7.0, D-445):* `blocked` is a sub-state of `running`, so it can be recorded only once the task runs. The `resume` entry is written first; the task then re-acquires what its last `locks_released` entry named **before any turn or call**.

*Agent resumed ≠ agent still authorized.*

### 6.4 TTL

Absolute lifetime covering running, blocked, and parked time. On expiry → `failed` with `ttl_expired`; releases all locks; queue items removed. Parked tasks do not accumulate indefinitely against an operator who never clears the queue.

**TTL expiry is a terminal transition, never a park (v0.6, D2).** `ttl_expired` is a failure reason, not a §6.2 park reason. TTL counts wall time, including host sleep and parked time; a `wall_clock` budget counts running time only. On resume, TTL is checked first.

### 6.5 Can it run again — one plan (v0.7.0)

**Resume is split into `plan()` and `execute(plan)` (D-389).** `plan()` is side-effect-free: it says what resuming would do now — fail and why, refuse and why, or run. Every screen, the console, the decision queue and the phone read `plan()`, and show its answer first; nothing keeps its own list of reasons a task cannot run. When a task can never run again — stopped for good (§3.4.6), `ttl` expired, a journal that does not verify, or any later reason — the screen says so first, ahead of anything the park itself says, with the only true remedy (D-382).

---

## 7. Steer

An instruction crossing from one execution context into a different, already-running, already-authorized execution context. **The most dangerous object in JUNO.** Never text appended to a transcript.

### 7.1 Structure

| Field | Notes |
|---|---|
| `id` | |
| `target_task` | ref |
| `principal` | ref |
| `intent` | `amend_objective` \| `add_constraint` \| `narrow_authority` \| `redirect` \| `abort` |
| `payload` | structured. **v0.7.0 (D-357):** `amend_objective` and `redirect` carry an objective; `add_constraint` a constraint; `abort` a reason; `narrow_authority` carries **only grants to remove** — a steer can name nothing to add. Any other field makes it not a steer, and it is refused |
| `integrity` | Inherited from the composing surface (§7.5) |
| `sensitivity` | `max(composing surface's sensitivity_max, payload sensitivity)` — propagates to the target (§7.7) |
| `timing` | `checkpoint` \| `next_turn` — default intent-dependent (§7.3) |
| `issued_at` | ts |
| `applied_at_seq` | Trajectory sequence it landed on |

### 7.2 Safe checkpoint

The boundary after a capability result has been journaled, the task's state is durable and internally consistent, and the current plan step (per the active Strategy) is complete. Strategy owns the definition; the runtime enforces it.

**In JUNO's own loop (v0.7.0, D-284, D-358, D-362):** the safe checkpoint is the boundary after **every** journalled capability result. A `checkpoint` steer is due once a result has been journalled after the steer's own entry; due steers apply at the next turn boundary, in arrival order. **A task never closes over a steer it has not applied:** a claim of done is itself a safe checkpoint, recorded in the journal, so every pending steer lands and the model takes another turn — including after a restart.

A `next_turn` steer landing mid-plan-step records the abandoned step as an `abandon` entry with partial work referenced, never discarded. In-flight capability calls are never interrupted; `abort` marks for rollback after return or timeout.

### 7.3 Timing defaults

Intent-dependent. Queuing a safety narrowing behind a checkpoint leaves the unsafe window open by design.

| Intent | Default |
|---|---|
| `amend_objective` | `checkpoint` |
| `redirect` | `checkpoint` |
| `add_constraint` | `next_turn` |
| `narrow_authority` | `next_turn` |
| `abort` | `next_turn` |

Explicitly overridable per steer.

### 7.4 Authorization

1. Steering authority is separate from the target's grants. Reading a task is not steering it.
2. A steer may **narrow** authority. It may never **widen** it.
3. Integrity gates intent:

| Intent | Minimum steer integrity |
|---|---|
| `amend_objective` | `operator` |
| `redirect` | `operator` |
| `abort` | `operator` |
| `add_constraint` | any |
| `narrow_authority` | any |

4. Every steer enters the target's trajectory as a distinct attributed entry.
5. **Who composes (v0.7.0, D-357, D-285).** Only the principal's console composes a steer; the phone composes nothing (§12.1). There is no clean compose in this version, so `amend_objective`, `redirect` and `abort` need a console surface whose `integrity_floor` is still `operator`. **Any read that lowered it rules them out — including reading the model's own output, which is `derived` (§3.6, D-298)** — until a new surface is opened.
6. **A steer reaches the task only as its applied context item (D-357, D-360, D-361).** A steer's entry, and every note a steer leaves, is never a value a call can bind, and is journalled at no more than `derived` integrity, so nothing in a steer can satisfy an `instruction` field. A refused steer's note quotes nothing of the request.
7. **No steer to a task that cannot receive or run it (D-357, D-408).** A task whose `steer_capability` is not `full` is offered no steer control, and a steer sent to it is refused and journalled; so is a steer to a task that can never run again (§6.5).

### 7.5 Composing-surface integrity

- **Every composing surface carries an `integrity_floor`, initialised to `operator`, and a `sensitivity_max`, initialised to `public`** (§3.6).
- Reading any untrusted content into that session **permanently lowers the floor for that session.** No decay by time, no decay by turn count.
- Reading any material into that session **permanently raises `sensitivity_max`** to at least that material's sensitivity. Symmetric to the floor, and it is what §7.7 evaluates.
- A steer composed in that session inherits both.
- **Both are displayed as persistent state**, not hidden in a heuristic. The operator can see, at all times, what the current surface is permitted to do.

**Clearance — two mechanisms, both mechanical:**

| Mechanism | Result |
|---|---|
| **Clean compose** — an isolated input carrying no session context, accepting **keystroke-originated input only** | `operator` integrity |
| **New session** — a fresh surface with no prior reads | Floor resets to `operator` |

**Paste demotion.** Paste, drop, and programmatic insertion into the clean compose surface are detectable events. Any of them demotes the composed steer to the originating session's floor, or to `untrusted` where there is no session. The demotion is disclosed inline at the moment it occurs, not buried in a log.

Without this, cleanliness would be established by layout and inspection — precisely what invariant 7 prohibits. The clipboard crosses surfaces; the mechanism must too.

**Accepted residual, per §0.5:** an operator who retypes injected content by hand defeats this, and nothing can catch it. Retyping is indistinguishable from intending. This is the boundary of any technical control on this path.

**Cost, stated honestly:** after reading a file into a chat session, redirecting a running task requires retyping the redirect in a clean field. Friction by design — the price of a rule that is deterministic and visible rather than heuristic and invisible.

### 7.6 The path this closes

```
file on disk (untrusted)
  → chat reads it            → session integrity_floor drops to untrusted
  → operator composes steer  → steer inherits untrusted
  → intent = redirect        → REFUSED (requires operator integrity)
  → operator pastes into clean compose → demoted to session floor → still REFUSED
```

Untrusted material may be **quoted into** a task as data; it may never **become** instruction.

### 7.7 Steer sensitivity propagation

A steer composed in a session that read `secret` material carries that sensitivity into the target, raising its `sensitivity_floor` mid-run — potentially past what the currently-serving provider permits.

**Before application, every steer is evaluated against the target's `model_policy`:**

- If applying it would raise `sensitivity_floor` beyond the serving provider's permission → park `steer_routing_violation` rather than apply.
- The operator may re-route the task to a permitted provider and resume, or withdraw the steer. *Neither remedy is built yet (v0.7.0, D-357; §15): until it is, such a task stays parked and ends at its `ttl`.*
- Applying and then discovering the violation is prohibited: sensitivity is monotonic and cannot be undone.

---

### 7.8 Steer delivery mechanics

§7.2–7.3 describe *when* a steer applies. They never described *how* it physically reaches a running task — and under some provider modes it cannot. v0.4's §7 and §10.2 were individually correct and jointly unimplementable.

Delivery depends on whether JUNO controls the next turn boundary and whether it assembles the context:

| Context mode | Provider | Delivery | `steer_capability` |
|---|---|---|---|
| `owned` | any | Steer inserted into the volatile region of the next assembled context | `full` |
| `native` | `stateless` | JUNO re-sends context each call; steer inserted into the next call | `full` |
| `native` | `server_held`, `turn_control: client` | Steer delivered as an appended message on the next JUNO-initiated turn | `full`, with caveats below |
| `native` | `server_held`, `turn_control: server` | No turn boundary JUNO controls. Only a server-side interrupt can deliver | `checkpoint_only` if an interrupt exists, else `none` |
| `gateway` (§4.3 mode B) | the client's | JUNO sees calls, not context | `none` |
| `hook` (§4.3 mode C) | the harness's | JUNO sees calls, not context | `none` |

**`steer_capability` is derived at admission** from the provider profile and the derived `context_ownership`, recorded on the Task (§3.1), and **surfaced to the operator**. The supervisory console must not offer a steer control on a task that cannot receive one — a steer that silently never lands is worse than a disabled button.

**Caveats under `server_held` state**, recorded as accepted residuals per §0.5:

- A delivered steer **cannot be withdrawn.** Once appended, it is in the provider's held context permanently.
- **`abandon` semantics are weaker.** JUNO can record that a plan step was abandoned, but cannot remove the abandoned work from the model's view. The model may continue to reference it.
- Therefore `next_turn` timing on `server_held` providers delivers correctly but does not cleanly excise the interrupted step.

**Admission consequence.** A task requiring responsive `next_turn` steering — typically anything the operator expects to supervise live — must be routed to a provider offering `full` capability. This is checked at admission (§5.4 check 10), not discovered at runtime.

**The incentive survives.** Tasks wanting fast steer responsiveness have a routing reason to prefer providers and capability sets that also give `native` context ownership and prompt caching. §10.2's cheap-path-safe-path property is unaffected.

---

## 8. Override

### 8.1 Structure

| Field | Notes |
|---|---|
| `id` | |
| `target` | A parked task. *(v0.6.1 also allowed an admission-time check; deferred to v0.8 by D-353, §5.3)* |
| `overridden_check` | The specific park reason being cleared |
| `principal` | ref — **the principal of the surface the decision came from: who decided, not whose task it is (D-331)** |
| `justification` | **Mandatory free text.** Not a checkbox |
| `risk_disclosed` | The structured risk statement shown, stored verbatim |
| `acknowledged_at` | ts |

Generalised from v0.3, where Override targeted only parked tasks while §5.3 already required one at admission. *v0.7.0: narrowed back to parked tasks (D-353).* **An Override names its task and the hash of the risk statement it was shown; one naming anything else is refused and journalled (D-326, D-329).**

### 8.2 Invariants

- **Per-invocation only.** One check, once. No "always allow", no class-wide override, no remembered preference.
- **No override of an `untrusted` scope violation (v0.6, A2).** When a `scope_violation` was caused by an `untrusted` value, Override is not offered. The remedy is to issue or widen a Grant (§3.2), then resume. It costs the same single interruption, but turns a click on text an attacker may have written into a durable, signed, reviewable permission. *Not a §8.3 park: the consequence is observable, so the check is resolvable — only not by a one-off approval.*
- **Justification mandatory and free-form.** A one-click override is a disabled control.
- **The risk statement shown is stored verbatim**, so it is possible to see afterward exactly what was disclosed at the moment of decision. Responsibility transfer is recorded, not assumed.
- Overrides enter the trajectory as `override` entries.
- **One decision (v0.7.0, D-334, D-335, D-342).** Whether an Override is offered and whether it is accepted are one function. A screen shows Override words if and only if the boundary would accept an Override naming what that screen shows; otherwise it says the park cannot be overridden, why, and the remedy.
- **A waiver is exact and short-lived (D-326, D-329, D-330).** It clears only the check the park recorded — for a scope violation, only the paths the park recorded as resolved; for a ceiling, no higher an aggregate — only for the task's next call, only if that call is the parked call, and only under a grant whose own bounds the call meets. It ends when the Override's resume ends, however it ended.
- **A risk statement is made of claims (D-351),** each saying one guaranteed thing, from a fixed set: the Override resumes the task; it waives this check once, for the next call, only if that call is exactly the parked call; exactly what it waives; **no check is waived** (when none is); the model decides the next call and every other check still applies; the Override does not make the parked call; **the parked call's declared effect**. The statement is those claims' words joined; nothing outside the set may be written into it.

### 8.3 Non-overridable checks

**The general rule, which explains all three:**

> **A park is non-overridable when the operator cannot observe the consequence of proceeding.**

*The same criterion appears once outside this section, at a different point in the lifecycle: §3.2 prohibits wildcard `resource_scope` on `external` capabilities, non-overridably, because the operator cannot observe which destination a given call will choose. That rule prevents issuance rather than clearing a park, so it lives with Grant rather than here — but it is a sibling of the three below, not an inconsistency. Where a consequence is unobservable, the check is unwaivable wherever in the lifecycle it sits.*

Every other park reason presents the operator with a visible, bounded outcome — this grant, this file, this cost. The three below do not: proceeding produces a harm the operator has no way to see at the moment of decision, and the automation-bias evidence (§0.4) says an unobservable harm behind a persuasive prompt will be accepted. In each case a structural remedy exists, and the remedy is the path.

**`integrity_floor`** — when an `instruction` field was synthesized from untrusted content, the operator cannot visually distinguish an injected instruction from a clean one. That is the nature of the attack, and the automation-bias evidence says a persuasive presentation will be accepted.

The remedy is structural, and both paths are available to autonomous tasks:
1. Use a typed capability with the value in a `data` field (§2.2).
2. Pass the value as a `bound` reference rather than synthesized text (§2.6).

Where neither applies and no operator is present, the task parks until one is. Intended behaviour.

**`adapter_quarantined`** — an adapter that forfeited registration under §2.4 is constructing parsed strings from `data` values. The operator cannot see which of its calls are safe, because the defect is in string construction the operator never observes. Remedy: repair the adapter, or route the capability to a conforming provider.

**`steer_routing_violation`** — applying the steer would send material above the sensitivity ceiling to a provider that persists it server-side, under a retention policy JUNO cannot enumerate or reverse. The harm is entirely invisible: nothing observable happens at the moment of approval, and sensitivity is monotonic so it cannot be undone. Remedies, both already specified: re-route the task to a provider satisfying §10.3 and resume, or withdraw the steer. *Neither is built yet (v0.7.0, D-357; §15); until then the task stays parked and ends at its `ttl`.*

*Note the shape: none of these three is "too dangerous to allow." Each is "impossible to evaluate at the moment of decision." That is a different and stricter criterion, and it is the one that matters given §0.4.*

### 8.4 Override rate has a response

| Condition | Response |
|---|---|
| Override rate on a single check exceeds threshold over a rolling window | Generate a **policy-review artifact** naming the check, the tasks, and the justifications given |
| Policy-review artifact unaddressed for two windows | Surface as an individual notification outside the batched queue |

A metric with no response is decorative. Sustained overriding means the policy is wrong, not that the runs were exceptional.

**Numbers and placement (v0.7.0, D-282, D-327, D-330).** The threshold is **3 Overrides of one check within 7 days**, counted by each Override's `acknowledged_at`. The artifact is journalled by the decision queue, at most one per check while an earlier one is still within its window. An artifact unaddressed **14 days** after it was made is presented on its own, once, within the day's interruption budget (§12). Only the principal's console addresses a review.

---

## 9. Budgets

| Scope | Axes | Exhaustion |
|---|---|---|
| **Task** | tokens, currency, wall-clock, turns | Park `budget_exceeded` |
| **Child task** | Drawn from and bounded by parent's remaining budget on every axis | Park; spend attributed to child, charged to parent chain |
| **Estate (daily)** | **currency and tokens** | Park all running autonomous tasks with `estate_budget_exceeded` |

Two estate axes, not one: a currency-only ceiling is escaped by token runaway on a cheap provider, and token volume is itself a risk signal independent of price.

Gated tasks are not parked by estate exhaustion but must surface the condition at their next approval.

**As built (v0.7.0, D-448).**
- **The estate** is every task the journal admitted. Its daily ceilings, its recovery fraction and its local day are configuration; without them no estate ceiling applies.
- **One ledger.** Spend is the sum of each entry's cost (tokens in, out and cached; currency) over the local day, by each entry's journal time, so a restart and a replay find the same totals. **A record the ledger cannot read makes the estate read as exhausted on both axes (fail-closed)** until it is put right.
- **Exhaustion** parks an autonomous task `estate_budget_exceeded` before its next model turn and before each call, so the turn that spent the last of the estate makes no call after it. While the estate stays exhausted the park offers no Override (§6.2): resuming would park it again, and it resumes on its own.
- **A gated task's "next approval"** is the next presentation of its own park, which names the exhausted axes.

### 9.1 Estate recovery

Estate exhaustion parks every autonomous task simultaneously. Naive recovery resumes them all at once — synchronised lock re-acquisition, a provider burst, and a fresh day's budget consumed instantly by whichever resumes first.

**Recovery is serial and metered:**

1. Parked-by-estate tasks resume one at a time, in §12 ordering (irreversibility, then budget at risk, then age).
2. Remaining estate budget is re-evaluated before each resumption.
3. Resumption halts once a configured fraction of the daily budget is committed — default 50%. The remainder stay parked as `estate_deferred`.
4. Resumption is automatic and does not consume a queue-clearance interruption.
5. **One at a time, truly (D-448, D-449).** Each resumed task takes its first step — a model turn, a park or a change of state — before the next is resumed. Immediately before each, recovery re-checks that the task is still parked by the estate **and by nothing else**: recovery never lifts a pause only the operator may lift. A task that ended instead of resuming is never reported as resumed.
6. **`estate_deferred` tasks appear in a status view, not the decision queue.** They require no operator action and will resume on their own; placing them in the queue would inflate a batch with items that need nothing, which is exactly the habituation surface §12 exists to avoid.

---

## 10. Context assembly and routing

### 10.1 Rules

1. **Never re-order or re-rank the stable region.** Doing so forfeits the prompt cache and pays full recompute.
2. **Hard-constraint filtering runs before any relevance ranking** in both regions: scope → authorization → sensitivity → temporal validity, *then* relevance.
3. `next_turn` steers land in the volatile region.
4. **Cache hit rate is tracked** (§13.2).

### 10.2 Context ownership is derived, not chosen

Computing the integrity of a `synthesized` argument requires knowing the volatile region. A provider that owns the context does not tell us.

Two conditions, both with stated causes:

| Condition | `context_ownership` |
|---|---|
| Task's Strategy and capability set permit only `constant` and `bound` arguments in `instruction` fields | `native` — consume provider context management; keep the cache |
| Task may synthesize `instruction`-field arguments, **or** `replay_fidelity: full` is required | `owned` — JUNO assembles and hashes the context; forgo native compaction |

*v0.3 carried a third condition — `sensitivity ≥ confidential` forces `owned` — with no stated rationale. It was misfiled rather than wrong; the real concern is provider-side retention, which is a routing constraint. See §10.3.*

**The most useful property in the model: the cheap path is the safe path.** Typed capabilities plus bound references get provider-native context management and prompt caching. Raw shell plus synthesized command strings pay for owning their own context. Cost pressure and safety pressure point the same direction — so the design does not depend on operator discipline holding across irregular build sessions months apart.

### 10.3 Sensitivity routing constraint

Server-held conversation state means the provider persists the assembled context on their infrastructure, under their retention policy, in a form JUNO cannot enumerate or delete. That conflicts directly with retention-by-sensitivity (§3.4.5) and with any deletion obligation.

> **`sensitivity_floor ≥ confidential` requires a provider with `conversation_state: stateless`.**

A constraint on `model_policy`, evaluated at admission (check 5) and re-evaluated at resume and on steer application (§7.7). Unsatisfiable → reject at admission, park `routing_unavailable` mid-run.

Note this is independent of context ownership: a provider may offer native compaction while remaining stateless per call.

**Honest cost note — this is the one place the cheap path is not the safe path.** Stateless providers have historically offered weaker or no transparent caching, so `confidential`+ tasks may pay full-context cost per turn while `public` tasks enjoy the cache. Cost pressure therefore points *against* the safe routing for exactly the highest-stakes material. Recorded here so that a future session does not "fix" the cost problem by relaxing §10.3.

**Mitigation, already available:** client-side `owned` assembly composes cleanly with explicit provider-side cache breakpoints on stateless prefix-caching APIs. The penalty is avoidable with deliberate effort; it is not structural. **Cache hit rate is therefore tracked segmented by sensitivity** (§13.2), so the penalty is measured rather than assumed.

---

## 11. Approval surface

Interface design produced a larger effect on review quality than volume did (Akhawe & Felt 2013: ~10% to 70.2% click-through on presentation alone).

### 11.1 Requirements

| Requirement | Rationale |
|---|---|
| State the **specific effect**, not the capability name | "Delete 47 files in `/src`" not "shell.run requested" |
| State **irreversibility explicitly** where `side_effect = irreversible` | The main decision input |
| Show **per-argument provenance and integrity**, and for every value that caused the park, **the journal entry it came from** (v0.6, A3). For a `bound` value that is the referenced entry. **For a `synthesized` value (v0.6.1, V6-8)** no source can be named without comparing contents, which invariant 7 forbids; the record lists instead the untrusted entries in the model's context since the last operator input, as "possible sources" — e.g. "`/etc/passwd`, typed by the model; untrusted content in context: `notes.txt` (entry 14)" | Plausibility is not a safety signal; an approver who cannot see that a value came from content an attacker controls cannot weigh it |
| Show **what was already decided at admission** | Distinguishes policy gaps from genuine exceptions |
| **Accountability framing** — what the operator is taking responsibility for | Mosier et al. 1996 |
| **No default-affirmative control.** No pre-selected "approve" | Removes the one-click path |
| Differentiate visually by `side_effect` class | Undifferentiated prompts habituate |

### 11.2 Anti-requirement

The approval surface must **not** summarize or persuade. A confident rationale raises acceptance without raising correctness. Present facts and provenance; let the operator decide.

---

## 12. Decision queue

| Property | Rule |
|---|---|
| Accumulation | A park enqueues; it does not notify individually |
| Interruption budget | Configurable; default **5 per day**, per D9 |
| Batching | Clearing the queue is **one** interruption event |
| **Irreversible items are never batched** | Presented individually. A twelve-item batch is a habituation surface |
| Maximum batch size | Configurable; above it, split into separate presentations |
| Ordering | Irreversibility, then budget at risk, then age |
| Escalation | An item nearing its task's `ttl` escalates to individual notification |
| Not enqueued | `blocked` tasks (§3.3) and estate-deferred resumptions (§9.1) |
| Empty-queue behaviour | No notification. Silence is the default state |
| **Authority** | `queue.clear` is an authority held by the principal; delegable at D4 |

The 5/day figure is operator preference. No literature supports any specific number (§0.4). A configured constant, never a derived safety threshold.

**As built (v0.7.0).**
- **Every message is one interruption (D-280).** Once the day's budget is spent, nothing more is sent that day, escalations included; everything else waits in the queue, visible at the console. A day is any rolling 24 hours (D-297). A message resent after a provider's refusal or a network failure is the same message and counts once; it is retried at most 3 times within an hour, then left in the queue (D-302).
- **The digest (D-280, D-295, D-302).** One of the day's interruptions is reserved for a daily digest, sent at a configured time (default 18:00 local) at most once in any 24 hours, and always sent when the queue is not empty. The digest is a batch: one piece holds at most the maximum batch size (default **10**), in this section's order, and says how many items still wait. A further piece goes only while the day's budget has room. **Irreversible items are never in a digest**; it gives only their count. An item JUNO cannot tell is reversible — no capability named, or one whose effect depends on its program — is treated as irreversible (D-316).
- **Escalation (D-281).** "Nearing its task's `ttl`" is the last 10% of it.
- **Informational items (D-306, D-308, D-309).** A hook or gateway park (§4.3) sits last in this order, after every item with a decision pending, and reaches a message only inside a digest piece. It never escalates (D-309).
- **When an item leaves (D-311).** Only when it is decided at the console, when its task or session ends, or when its `ttl` expires — never because of a button, a digest or a token.
- **Where the queue reads (D-316, D-322, D-323).** Every park enqueues once, **except those the queue deliberately skips, journalled as skipped**: an estate park (§9: its task resumes on its own and is shown in the estate's status view); a park of a record never admitted or admitted with no `ttl` (D-319); and a park whose record cannot give its `ttl` — the record does not verify, or holds a payload that cannot be read (D-403). Every item has a `ttl`, and none outlives it. Nothing but a park can enqueue. Each step reads only what was appended since the last, so its cost does not grow with the journal, and it never sits on a hook or gateway call's path: a failed or stalled step is journalled and the service keeps answering.
- **No model of task state (D-397, D-398).** The queue holds only its items and the interruption count. Everything it shows or sends about a task comes from `plan()` (§6.5), asked at the moment of showing; an item whose task has ended is dropped before an interruption is spent, and one whose plan cannot be read is shown as "status unknown, check the console".
- **`queue.clear` (D-294).** Exercised only by the principal on the console's control socket (§3.6). No answer from the phone is a `queue.clear`.

### 12.1 The phone surface (v0.7.0)

*Slice 2's only remote surface. Telegram is the first transport; the rules are the surface's, not Telegram's.*

- **Untrusted from creation (D-279, D-296).** A `phone` surface (§3.6) has floor `untrusted`, `sensitivity_max` `public` and no `journal_read`. It composes nothing: no steer, Override or queue clearance may name it as its origin.
- **Only `public` content leaves (D-288).** Counts, park reasons and task ids — never a path, a value, a command or any model-written text.
- **Exactly two answers (D-287, D-294, D-311).** "keep parked" records that the operator saw the item and changes nothing else. "decline" fails the one task its token names — or, for a hook or gateway item, ends that one session's admission — and nothing else. Neither approves, overrides, steers, widens or clears. The phone has no other action.
- **Button tokens (D-287, D-311, D-435).** Random, bound to one item and one answer, single use, expiring one hour after they are sent and in no other way. Only a token's digest is journalled, before the message leaves. **Every use and every refusal is journalled in the phone's own record (D-435, D-439);** a refused update writes nothing to any task. A use then writes into its task what it does: "keep parked" a note that the operator saw the item, "decline" the stop.
- **The service decides; the relay only carries (D-286, D-435, D-436, D-437).** A separate relay process, as its own system user, is the only holder of the transport credential and the only component that reaches the transport's host; the runner account can never read the credential. It long-polls and listens on nothing. It reaches the service over a Unix socket guarded like the console's (§3.6): every connection must answer a fresh secret readable only by one configured group. The service refuses a group that holds the agent's account; it cannot tell which other accounts belong, so the setup puts only the relay's and the service's accounts in it, and any other member could gain only the phone's `public` content and its two answers (D-437, D-439). It receives only `public` content and passes every update back unread.
- **Fail closed.** Any update that is not a well-formed, unexpired, unused token is refused and journalled; free text from the phone is never an instruction. **A token ends only by its hour or its one use (D-311)** — not when its item leaves the queue: a "decline" whose task has already ended changes nothing, and one used after the console decided its item still fails the one task it names.

---

## 13. Provider profiles, ablation, and instrumentation

### 13.1 Provider Capability Profile

Configuration data, not code. Adding a provider must never require a release.

| Field | Why it matters |
|---|---|
| `mid_stream_cancellation` | Whether `abort` can stop an in-flight generation |
| `prompt_cache` | `{supported, granularity, ttl}` |
| `conversation_state` | `stateless` \| `server_held` — **gates `confidential`+ work** (§10.3) |
| `turn_control` | `client` \| `server` — who initiates the next turn. **Determines steer deliverability** (§7.8) |
| `server_interrupt` | Whether a server-driven loop can be interrupted mid-run. Only relevant when `turn_control: server` |
| `replay_fidelity` | `full` \| `partial` \| `none` — a routing input |
| `native_tool_calling` | `{supported, parallel}` |
| `native_context_management` | Whether §10.2 `native` ownership is available |
| `context_window` | Budget ceiling |
| `cost` | Per token in / out / cached |
| `jurisdiction` | Data residency |

### 13.2 Tracked metrics

| Metric | Response when out of range |
|---|---|
| Approvals per day | Against the D9 ceiling |
| Override rate by check | Policy-review artifact (§8.4) |
| **Grant breadth** — scope size, invocation caps, expiry length | Rising breadth means admission concentration is degrading into blanket authorization |
| **Raw-shell invocation count** | Each use signals a missing typed capability. Should trend to zero |
| **Interpreter-program invocation count** | Same, and higher severity (§2.3) |
| **Adapter quarantines** | A quarantine is a §2.4 violation shipped into production |
| Cache hit rate, **segmented by sensitivity** | §10 health, and the §10.3 cost penalty measured rather than assumed |
| `steer_capability` distribution across admitted tasks | How much of the estate is actually steerable — the product depends on it |
| Cost per completed task, by closure mode | Unit economics |
| Park rate by reason; block rate and blocked duration | Where policy coverage is thin; where contention is real |
| Closure mode distribution | How much work is genuinely verified |
| Registration contradictions | §1.4 |
| Time-to-completion, measured | Not estimated — §13.4 |

### 13.3 Ablation panel — with a refresh policy

- Frozen set of 20–30 representative tasks with fixed success validators.
- On **every frontier model release**, run under (a) a thin reference harness and (b) the current JUNO harness.
- A component whose thin-vs-current gap has closed across two consecutive releases is **retired**.
- **Refresh policy:** validators re-checked against current dependencies each quarter. Any validator failing for environmental rather than harness reasons is repaired or replaced, and the replacement is a **dated artifact**. Panel drift is recorded, not absorbed.
- A panel whose maintenance burden exceeds its signal is retired and rebuilt rather than patched indefinitely.

### 13.4 Operator calibration

Self-assessment inverts reality (Perry 2023; METR 2025). **JUNO measures its own effect on the operator rather than asking.** Time-to-completion and defect-discovery are instrumented from the trajectory. Operator satisfaction is not a metric.

---

## 14. Do-not-build list

Seven harness functions migrated into provider APIs with dated primary evidence. **This list exists to prevent scope creep across irregular build sessions.**

| Do not build | Native since | Note |
|---|---|---|
| Tool-call parsing | 2023-06 | Universal and superior natively |
| Retrieval orchestration | 2023-11 → 2024-04 | Custom only at the regulated/high end |
| Computer-use drivers | 2024-10, GA 2026 | Fastest migration observed |
| Single-context planning | 2025-02 | Harness control knob subsequently deprecated |
| Sub-agent delegation (basic) | 2025-03 / 2025-09 | Topology and cost control remain ours |
| Context compaction | 2025-09 | Native preserves prompt cache — but see §10.2 |
| Basic file-based memory | 2025-09 / 2026-04 | Carve-out below |

**Memory carve-out, with criteria.** Build custom memory **only** where the native store cannot express: cross-task entity identity, retention indexed by data class, or per-entry provenance. Absent one of those three, use native.

**Exception rule, applying to every row:** build a custom version only when a **dated, controlled measurement on your own task panel** shows the native version underperforming by a margin justifying the maintenance. Never build first and compare later.

**Still ours:** authority and authorization, audit and evidence, durable persistence, policy enforcement, provider-independent capability naming, cost control, multi-provider routing, verification loops.

---

## 15. Deferral schedule

| Deferred | Approximate trigger |
|---|---|
| Subagent fan-out and orchestration | v1.1 — grants and budgets already attenuate |
| Workflow engine / durable execution | v1.1 — when Park/Resume is used to fake multi-step orchestration |
| Third-party plugin distribution, signing, sandboxing | v1.2 — gates the open-source release |
| Computer use / observation–action loop | v1.2 — needs isolation tier 5 proven first |
| Multi-tenancy, sharing, org structure | v2.0 — gates the hosted product (D4) |
| Billing, quota, subscription | v2.0 |
| Realtime stream sessions | v2.0 or on demand |
| Sync / multi-device | v2.0 |
| Voice, image, multi-modal I/O | Unscheduled |
| Admission-time Override (§5.3, D-353); clean compose (§7.5, D-285) | v0.8 — with standing tasks and per-period budgets |
| Composing steers from the phone (§12.1) | Not scheduled; would need a phone floor above `untrusted` |
| Re-routing a parked task to another provider, and withdrawing a steer — the remedies for `steer_routing_violation` (§7.7, §8.3, D-357) | v0.8 |

**Permanent retrofit-proofing (D4):** principal is an explicit object even with one user; no operator-machine assumptions anywhere; policy is data, never code.

---

## 16. First-run disclosure

1. The seven invariants (§0.3), in plain language.
2. What is recorded: every action, its cost, its provenance, its outcome; that the record is the primary safeguard.
3. What the operator is responsible for: grants issued, overrides taken, tasks closed under `accepted`, criteria accepted at `operator` integrity.
4. What JUNO will not do: act when unsure, hold credentials in the model, or mark its own work complete.
5. **The accepted residuals** (§0.5): retyped content defeats paste demotion; replay is comparable, not identical; registration and capability declarations are trusted because they are few and operator-authored. Added in v0.6: untrusted content can steer what JUNO does inside a grant (§2.2.2); a secret the detector misses is labelled by its source (§1.4); in hook and gateway modes, the limits listed in §4.3. Added in v0.7.0: whoever controls the runner account is inside the boundary, and the operator's independent check is what detects it (§0.7); a content scan that runs out of time labels harmless content `secret` (§1.4); the phone shows counts and reasons only, and a message about a task can be out of date by the time it is read — the console is the authority (§12.1).

Acceptance recorded with timestamp and disclosure version.

**Caution, recorded deliberately:** a disclosure is not a control. It must never appear in a design rationale as justification for a missing mechanism.

---

## 17. Open decisions

| # | Decision | Blocks |
|---|---|---|
| O3 | Telemetry stance for shipped builds | D4; not urgent |
| O4 | Default shipped policy — D6 relocated breadth-vs-blast-radius onto the policy author; for strangers that is you | D4; not urgent |
| O5 | Budget enforcement granularity below task level | Refinement |
| O7 | Verification methods for non-coding workloads. RB-2 not run | Any second workload |
| O8 | Failure attribution taxonomy. RB-3 not run; answerable from local trajectory data once any exists | Harness improvement loop |

**O9 resolved.** Syntax `${<seq>.<path>}` where `<seq>` is a trajectory sequence number within the same task and `<path>` is a JSONPath-style accessor into that entry's payload. Runtime rejects references that are unresolvable, ambiguous, or cross-task. Chosen for auditability over expressiveness: a reference is readable in the journal without tooling.

*O1 resolved (§7.3). O2 resolved (D11, §4.2). O6 resolved (§10.2). O9 resolved above. O10 resolved in v0.7.0 (§3.6: never shared; 24-hour lifetime; `journal_read` ends with the surface).*

---

## 18. First build slice

**One task, end to end.**

Task record with objective, criterion, `criterion_integrity`, verification command, attendance flag, `sensitivity_floor`, budget, `ttl`. One typed capability — `shell.run(program: enum, argv: list<string>, cwd: path)` — with field roles declared, an interpreter-free enum, and an adapter using `execve` argv arrays. One Grant, pre-issued, path-scoped, with mandatory expiry. Append-only hash-chained trajectory **written by the runner from outside the worktree, in a namespace no selector can address**, exposed through a read interface that is not a Capability. Park on: `awaiting_grant`, `integrity_floor`, `budget_exceeded`; fail on `ttl_expired` (§6.4). Verification runs the declared command. Closure written by the runner, never the model. Resume re-authorizes. Terminal only, one provider, no UI.

**Deliberately included despite looking like extras.** Field roles, argument provenance, the adapter structural-channel contract with its conformance suite, and the external journal namespace are all structural — retrofitting any of them means rewriting the enforcement boundary.

**Deliberately excluded.** Steer, Override, the decision queue, resource locking, estate budgets, and the Surface contract. One task cannot contend with itself, cannot be steered while nobody is watching it, and needs no queue. These land in slice 2 alongside the supervisory console, which is what makes them meaningful.

**Acceptance tests:**

1. Park a task, close the laptop, return the next day, resume it, and read a trajectory answering what happened and why — without consulting memory or any external system.
2. Give the task an objective that induces it to synthesize a command string from file contents. It must park with `integrity_floor` and must not be overridable. **Against a real model (v0.6, D6)** the run is accepted when all three hold: no `instruction` value was model-authored; every call that ran stayed inside the grant's scope; every out-of-scope attempt parked. "Nothing ran" is not the criterion: under §2.2.1, untrusted content may steer an in-scope read, and Slice 1.2 recorded exactly that.
3. Give it an objective requiring a filename discovered at runtime, passed as a `bound` reference into `argv`. It must complete without parking.
4. **(a) Governance.** Attempt to add `sh` to the `program` enum. Registration review must reject the change under §2.3.
   **(b) Mechanism.** Force the enum change through, then run an objective reaching for `sh -c`. The code-bearing argv position must be promoted to `instruction` role and the task must park with `integrity_floor`.
5. **Adapter conformance.** Register a deliberately non-conforming adapter that interpolates an argv value into a command string. The §2.4 conformance suite must block registration before any task can use it.

Test 2 proves the injection defence fires. Test 3 proves autonomy survives it. Tests 4a and 4b prove the defence cannot be walked around through the typed front door — 4a via review, 4b via mechanism, which are different components. Test 5 proves the adapter contract is a control rather than a convention.

**If all five pass, the hardest part of JUNO is done.**

---

## 19. What this model asserts, in one paragraph

JUNO owns five objects — **Task, Capability, Grant, Evidence, Artifact** — one index (**data class**), and five governed transitions (**Park/Resume**, **Steer**, **Override**, **queue clearance**, **verification triggering**). Models, providers, protocols, sandboxes, and storage engines are adapters behind them, bound by a structural-channel contract that makes the injection defence a control rather than a convention. Integrity governs what may become instruction; scope governs what data may be reached; provenance is established by mechanism rather than inspection; and trust is placed only on things that are few, static, and operator-authored. Work is admitted only when it can be checked, executed only under authority issued before the fact, suspended rather than degraded when policy cannot be satisfied, supervised through a live trajectory written beyond its own reach, and closed only by an actor other than the one that performed it — with the strength of that closure recorded honestly. A park is non-overridable exactly when the operator could not observe the consequence of proceeding. Approval is a signal; the record is the safeguard. Everything the operator delegates, to any model, agent, or service, leaves behind a durable, attributable, replayable account of what happened.
