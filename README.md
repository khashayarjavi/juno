# JUNO

**JUNO is the operator's AI mothership: one application in which he works with many AIs at once, on any model, with any skills and systems loaded into it. JUNO orchestrates every agent and governs every action. It is itself a complete agent harness, a peer of Claude Code, not an add-on to one.** (`spec/north-star.md` §1)

That means:

1. **A harness you work in:** chat, code, research and run your ventures from one program.
2. **Many models:** each agent runs on the model the operator chooses (Claude, open-weight, free tiers, local), swappable per project, agent and task.
3. **Many agents at once:** interactive sessions, sub-agents, teams, and standing agents that run on schedules while the operator is away.
4. **Loadable:** skills, plugins, MCP servers, tools and whole systems install as packages and remove just as easily.
5. **Governed:** every action of every agent, whatever engine or model runs it, passes JUNO's kernel: signed grants, parks, data-class provenance, the injection boundary and a tamper-evident journal.
6. **Liquid:** every part can be tuned, replaced, extended or deleted after it is built, without surgery on the rest.

## How it is built: nine layers

| Layer | What it is | State today |
|---|---|---|
| L8 Surfaces | Terminal, command line, desktop app, phone: thin clients with no logic | A terminal console for supervising, and the phone relay. No working surface yet. |
| L7 Memory | Governed memory, knowledge, retrieval, projects as context | Not built. |
| L6 Orchestration | Sessions, agents, sub-agents, teams, Bots, scheduler, triggers | Concurrency limit and resource locks only. |
| L5 Extensions | Skills, plugins, MCP servers, systems, packs as governed packages | Not built. |
| L4 Capabilities | Typed tools with field roles, adapters, conformance suites | Typed capability model and adapters; few tools. |
| L3 Models | Providers, model profiles, a router | One provider adapter (Groq). No router. |
| L2 Engines | `claude-sdk`, `open`, `native`, `guest` | The Engine contract and its conformance suite; engine `native` (JUNO's own sealed loop), engine `claude-sdk` (Claude through the Claude Agent SDK on the operator's plan) and engine `open` (any model through OpenCode's server), each passing the suite with every tool call judged by the kernel; the guest modes for Claude Code (hooks) and MCP (gateway). Not yet reachable from a surface: that is Phase 1. |
| L1 Kernel | Grants, parks, provenance, the injection boundary, the journal, locks, budgets, secret detection | **Built** (Slices 1 and 2; spec v0.7.0). |
| L0 Service | One service per journal, the Service API, configuration, the Parameter Registry, events, stores | One service per journal (`juno hook serve`). No configuration system or parameter registry yet. |

The full design is in `spec/architecture.md`; the order of work is in `spec/roadmap.md`.

## What works today

- **The kernel.** Before an agent's action runs, JUNO checks it against permissions the operator signed in advance (grants). It lets through what a grant allows, blocks or parks (holds for the operator) what it does not, and records every decision in a hash-chained journal whose heads are copied off the machine. When JUNO cannot decide, it blocks.
- **The guest modes.** JUNO governs Claude Code through a hook Claude Code cannot turn off, and an MCP server behind JUNO's gateway, on one service and one journal. In use on one install: the operator's (Windows with WSL2).
- **The console.** A terminal console and a phone relay for supervising: the decision queue, Steer, Override, resource locks and estate budgets.

What does **not** work yet: you cannot open JUNO and work in it as you would in Claude Code. That is Phase 1 of the roadmap. Phase 0, now under way, adopts the charter and proves the two engine paths (Claude through the Claude Agent SDK on the operator's plan, and free or other models through an open engine).

## Where to read on

| Document | What it holds |
|---|---|
| [`spec/north-star.md`](spec/north-star.md) | The charter. It outranks everything else. |
| [`spec/architecture.md`](spec/architecture.md) | The layers, the engine contract, and how JUNO stays liquid |
| [`spec/roadmap.md`](spec/roadmap.md) | The phases, each with a goal the operator can feel and an exit gate he passes by using it |
| [`docs/plans/`](docs/plans/) | The current phase's plan |
| [`spec/core-semantic-model.md`](spec/core-semantic-model.md) | The kernel's specification (layer L1) |
| [`STATE.md`](STATE.md) | Where the build is right now |
| [`BACKLOG.md`](BACKLOG.md) | Every non-blocking finding and known limit |
| [`DECISIONS.md`](DECISIONS.md) | Every decision made during the build, with its reason |
| [`docs/evidence/slice-1.5.md`](docs/evidence/slice-1.5.md) | What the guest modes prove, what each does not protect, and every residual |
| [`docs/using-juno.md`](docs/using-juno.md) | Using JUNO: the operator's one-page guide (JUNO Setup, then click JUNO) |
| [`docs/operator-setup.md`](docs/operator-setup.md) | Setting up the guest modes on Windows with WSL2 |
| [`CLAUDE.md`](CLAUDE.md) | The rules the coding agent works under |
| [`SECURITY.md`](SECURITY.md) | How to report a vulnerability privately |

**Verification:** `make verify` runs typecheck, lint (including the no-shell and module-boundary rules), the unit tests, then the container build and the container tests. CI runs it, the rootless and slow-machine runs, and the pull request North Star check on every pull request.

**License:** none has been chosen yet. Until one is, no licence is granted to use, copy or modify this code.
