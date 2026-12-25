# JUNO Roadmap

**Status:** binding, under `spec/north-star.md` and `spec/architecture.md`. **Adopted:** 2026-12-13. Supersedes `spec/roadmap-after-slice-1.md`.

Every phase has a goal the operator can feel, a time box, the layers it advances, what is out of scope, and an **exit gate that the operator passes by using it**. Time boxes assume about 5 Claude Pro build sessions a week.

**Phase rules**
1. Only the current phase is worked on. Nothing is built "for later", except the extension points and parameters the architecture requires.
2. A phase is done when its exit gate is met: CI green, merged, and **the operator has used the result as stated**. Until the desktop app exists, that use is a try of about 10 minutes on his PC (NS-7). An answer in words is not use: a real task has to succeed on each engine he has set up.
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
**Exit gate (amended by NS-7):** met on 2026-12-22, when the operator added a real project on his PC and Claude answered in it. (Corrected 2026-12-23: that answer was words only, and no tool call had ever succeeded on his PC. The gate is met when Phase 2's try succeeds.) The week of real work moved to Phase 3's gate.

## Phase 2: skills and systems (time box: 3 weeks) — L5

**Goal:** the operator installs skills, plugins, MCP servers and systems into JUNO, and removes them.
**Deliver:**
- The package format and manifest; the extension points of architecture §5.4, with the monotonic rule enforced by test.
- Agent Skills (`SKILL.md`) compatibility; MCP servers as packages; agent definitions and profiles as packages.
- DPBDS installed as the first system.

**Exit gate:** the operator installs a skill and DPBDS, a session uses both, and he removes one cleanly.
**Plan:** `docs/plans/phase-2-skills-and-systems.md`.

## Phase 3A: runs anywhere (time box: 5 weeks) — L0, L1, L2, L5, L8

**Goal:** JUNO installs and works on Windows, macOS and Linux with nothing installed first (NS-9).
**Deliver:**
- The platform contract (architecture §5.6), with its drivers and protection levels.
- JUNO's own engine for every model but Claude on the operator's plan; no other harness in JUNO (NS-10).
- One list of every outside thing JUNO uses, checked in CI. Only Claude's programs may be fetched, and JUNO is whole without them.
- JUNO's whole core, both engines, undo, skills, tool servers and plugins, without WSL, Docker or separate Linux accounts.
- One setup file per system: no administrator where the system allows it, and a clean uninstall.
- Projects worked on in the user's own folder, with undo, so nothing is copied in or sent back.
- The operator's present JUNO moved over, with nothing lost.

**Out of scope:** the desktop app's screens; anything new for WSL.
**Exit gate:** on the operator's PC, with WSL shut down, JUNO's setup finishes, a real task succeeds on Claude and on a free model, and it is undone.
**Plan:** `docs/plans/phase-3a-runs-anywhere.md`.

## Phase 3B: the desktop app (time box: 6 weeks) — L8, L0

**Goal:** JUNO is an app like any other: the operator opens it with one click and does everything in it.
**Deliver:**
- One window for projects, conversations, diffs, undo, approvals, API keys, models, profiles and the library of skills and systems from Phase 2. It replaces the terminal and the separate Windows windows for daily use.
- **The shortest path to work** (NS-8): one click opens JUNO; no more than three clicks from a new project to its first message. The first installation is counted and shortened too.
- Several conversations open at once, each its own session.
- The app talks to the service through the Service API only, and holds no logic of its own. The terminal app keeps working.

**Out of scope:** the board of many agents, budgets per Bot and the memory view, which arrive with Phase 4; the parameter control plane (Phase 5).
**Exit gate:** the full week (NS-7): the operator does a week of real work on his own projects from the app, on Claude and on a free model, without opening Claude Code. This carries Phase 1's week.

## Phase 4: orchestration and Bots (time box: 5 weeks) — L6, L7, L8

**Goal:** many agents at once, and agents that work while the operator is away.
**Deliver:**
- Agents working in parallel across engines; sub-agents and teams with handoffs and delegation provenance (D-006).
- Standing tasks (Bots): schedules and triggers, per-period budgets, governed memory (view, edit, delete), the phone link.
- In the app: the agents board, the Bots, their budgets, and memory.
- First Bots: a JVPN server watcher, a کارآگاه گجت price watcher, and a VPN Academy post drafter (publishing always gated).

**Exit gate:** the three Bots run for a week within fewer than 5 interruptions a day, and the operator runs two agents in parallel on real work.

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
| 2026-12-22 | NS-7 and NS-8. The desktop app is now Phase 3; orchestration and Bots are now Phase 4. In documents written before this date, "Phase 3" means orchestration and "Phase 4" means the desktop app. The week of real use moved from Phase 1 to Phase 3. |
| 2026-12-23 | NS-9. Phase 3 is split: 3A makes JUNO run on any system without WSL; 3B is the desktop app, unchanged. A phase now closes only on a tool call that succeeded on the operator's PC, on each engine. |
| 2026-12-25 | NS-10. JUNO's own engine `juno` takes the place of the open engine `open` (OpenCode), within Phase 3A and before it goes into main (`docs/plans/phase-3a-runs-anywhere.md`, 3A.9 to 3A.12). In what is written above of the phases already closed, `open` is that earlier engine. An operating system is a long-term direction: nothing is built for it. |
