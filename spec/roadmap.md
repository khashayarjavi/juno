# JUNO Roadmap

**Status:** binding, under `spec/north-star.md` and `spec/architecture.md`. **Adopted:** 2026-12-13. Supersedes `spec/roadmap-after-slice-1.md`.

Every phase has a goal the operator can feel, a time box, the layers it advances, what is out of scope, and an **exit gate that the operator passes by using it**. Time boxes assume about 5 Claude Pro build sessions a week.

**Phase rules**
1. Only the current phase is worked on. Nothing is built "for later", except the extension points and parameters the architecture requires.
2. A phase is done when its exit gate is met: CI green, merged, and **the operator has used the result as stated**.
3. Running more than 30% over the time box: the director stops and reports to the operator (North Star §7).
4. Each phase starts with a short plan, `docs/plans/phase-<n>-<name>.md`, written by the director: increments, acceptance tests and parameters introduced.

---

## Done before this roadmap (kept)

- **Slice 1:** the enforcement core (kernel, journal, adapters, sealed workload).
- **Slice 1.5:** guest modes (Claude Code hooks, MCP gateway).
- **Slice 2:** supervision (console, queue, phone, Override, Steer, locks, estate budgets, secret detection).
- **Spec v0.7.0:** the kernel specification.

These form layer L1 and the guest engines. They are not reopened unless a phase needs it.

---

## Phase 0: Reset (time box: 1.5 weeks) — L0, L2, L3

**Goal:** the North Star is binding in the repo, and the two engine paths are proven.
**Deliver:**
- These documents adopted.
- The rulebook rewritten.
- A CI check that every pull request names its layer.
- `BACKLOG.md`.
- The README rewritten.
- The first Parameter Registry and layered configuration.
- The Engine contract with its conformance suite.
- Spike A (`claude-sdk`) and spike B (`open`), with the open-engine choice recorded.

**Out of scope:** any UI; any kernel hardening.
**Exit gate:** both spikes pass the engine conformance suite with the scripted fake model in CI. The director records the open-engine decision. The operator reads a one-page summary of what the spikes showed.
**Plan:** `docs/plans/phase-0-reset.md`.

## Phase 1: the JUNO agent, terminal (time box: 5 weeks) — L0, L2, L3, L4, L8

**Goal:** the operator types `juno` and works as he would in Claude Code, on Claude or on a free model.
**Deliver:**
- An interactive terminal app: chat, streaming, file read, edit and write, shell through typed capabilities, web fetch, diffs, undo through checkpoints.
- Projects as workspaces; session history and resume.
- A model picker across the `claude-sdk` and `open` engines, switchable mid-project.
- Grants generated from simple project settings, never hand-written by the operator.
- Every parameter used, registered.
- A one-command install path for the operator's PC; the full test suite stays in CI.

**Out of scope:** skills and plugins; multiple simultaneous agents; Bots; the desktop app.
**Exit gate:** the operator does a week of real work on his own repositories with `juno`, on Claude and on a free model, without opening Claude Code.

## Phase 2: skills and systems (time box: 3 weeks) — L5

**Goal:** the operator installs skills, plugins, MCP servers and systems into JUNO, and removes them.
**Deliver:**
- The package format and manifest; the extension points of architecture §5.4, with the monotonic rule enforced by test.
- Agent Skills (`SKILL.md`) compatibility; MCP servers as packages; agent definitions and profiles as packages.
- DPBDS installed as the first system.

**Exit gate:** the operator installs a skill and DPBDS, a session uses both, and he removes one cleanly.

## Phase 3: orchestration and Bots (time box: 5 weeks) — L6, L7

**Goal:** many agents at once, and agents that work while the operator is away.
**Deliver:**
- Parallel sessions across engines; sub-agents and teams with handoffs and delegation provenance (D-006).
- Standing tasks (Bots): schedules and triggers, per-period budgets, governed memory (view, edit, delete), the phone link.
- First Bots: a JVPN server watcher, a کارآگاه گجت price watcher, and a VPN Academy post drafter (publishing always gated).

**Exit gate:** the three Bots run for a week within fewer than 5 interruptions a day, and the operator runs two agents in parallel on real work.

## Phase 4: the mothership app (time box: 6 weeks) — L8

**Goal:** the operator runs his day from a desktop app.
**Deliver:** an agents board, conversations, artifacts, the approval queue, budgets, memory, a skills library and model and profile selection. It talks to the service over its private socket, and holds no logic of its own.
**Exit gate:** a week of daily use from the app.

## Phase 5: control planes and multimodal (time box: 5 weeks) — L3, L5, L8 (Group K)

**Goal:** the operator tunes the harness, and JUNO works beyond text.
**Deliver:**
- **The parameter control plane:** the UI renders the Parameter Registry, profiles and per-run comparisons.
- Image and audio generation as capabilities.
- A sandboxed browser with risk-tiered clicks.

**Exit gate:** the operator tunes a profile, compares two runs, and produces content through JUNO.

## Phase 6: product (unscheduled)

Licence choice; installer and documentation; multiple users; the hosted service; the commercial horizon.

---

## Change log

| Date | Change |
|---|---|
| 2026-12-13 | Adopted (NS-1 to NS-6). |
