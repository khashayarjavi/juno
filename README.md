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
| L8 Surfaces | Terminal, command line, desktop app, phone: thin clients with no logic | The desktop app, which a click on JUNO opens, in English and Persian; the terminal app `juno`; the console for supervising and the phone relay. |
| L7 Memory | Governed memory, knowledge, retrieval, projects as context | Projects as security boundaries. Memory itself is not built (Phase 4). |
| L6 Orchestration | Sessions, agents, sub-agents, teams, Bots, scheduler, triggers | Sessions: create, stream, stop, resume; the concurrency limit and resource locks. Agents working together and Bots are Phase 4. |
| L5 Extensions | Skills, plugins, MCP servers, systems, packs as governed packages | Packages of six kinds install, upgrade, go back and are removed (`packages/extensions`); installing runs nothing. Skills, agents, tool servers, plugins and systems work on both engines, tested with scripted models. |
| L4 Capabilities | Typed tools with field roles, adapters, conformance suites | Typed tools for coding, each with a typed definition by which the kernel judges every call before it runs: read, search, write, edit, several edits at once (engine `open` only), shell, to-do list, web fetch and web search. |
| L3 Models | Providers, model profiles, a router | A router and a model catalogue; Claude on the operator's plan; free models through Groq, OpenRouter or Google Gemini with his own key. |
| L2 Engines | `claude-sdk`, `open`, `native`, `guest` | `claude-sdk` (Claude through the Claude Agent SDK on the operator's plan) and `open` (JUNO's own agent loop, for any other model; NS-10) work in the app and the terminal, both held by the system's own sandbox, and with every tool call judged by the kernel. `native` (JUNO's own sealed loop) passes the same conformance suite and is not offered there yet. The guest modes govern Claude Code (hooks) and MCP (gateway). |
| L1 Kernel | Grants, parks, provenance, the injection boundary, the journal, locks, budgets, secret detection | **Built** (Slices 1 and 2; spec v0.7.1). |
| L0 Service | One service per journal, the Service API, configuration, the Parameter Registry, events, stores | One service per journal, the versioned Service API, layered configuration, the Parameter Registry, the event stream; one-line setup and updates by itself. |

Every outside thing JUNO uses, with its licence and how to replace it, is in `docs/outside.json`. The full design is in `spec/architecture.md`; the order of work is in `spec/roadmap.md`.

## What works today

You can open JUNO and work in it, on Windows 11, macOS and Linux, with nothing installed first (`docs/using-juno.md`). JUNO updates itself from this repository's public releases:

- **Open it.** One pasted line sets JUNO up, with one question; after that you click **JUNO**, and the app opens on your last project or your list of projects. A JUNO inside WSL is brought over (`juno move`) and taken away on your word.
- **Add a project.** You pick a folder in the app (or `/add` in the terminal), and it stays where it is, at a trust level you choose and approve. Files JUNO recognises as secrets stay closed to every AI.
- **Held by the computer itself.** Each AI's program runs in the system's own sandbox: it reads and writes the project and nothing else of yours, and reaches only its own model. On Windows JUNO brings its own way to do that, for a computer where Microsoft's does not run. Where nothing can hold a program (level Basic), JUNO works all the same and says so: every command waits for your yes, and nothing runs while you are away.
- **Work in it.** You chat in plain words. The AI reads, edits, runs commands and reads web pages and searches the web within the project's trust level; you see each step and each change, and JUNO pauses and asks when a step goes further: you allow it once, allow it always in this project, or let the work go on without it. Undo takes back a file change. A conversation goes on where it was after a stop, a restart, an update and a change of model.
- **A project with packages and a server.** `npm install` reaches the package registry and nothing else, unless you add an address. JUNO starts the project's own web server for you, and you may name a secret file that this server alone reads.
- **Choose the model.** Claude on your own Claude plan, or a free model with your own key (`/keys`, `/model`).
- **Add to it.** `/install` brings in a skill, an agent, an MCP server, a plugin or a whole system from a folder, a zip file or a git address, turned off until you turn it on; `/extensions` manages them. No real AI model has used one yet.
- **The kernel.** Before an agent's action runs, JUNO checks it against permissions the operator signed in advance (grants). It lets through what a grant allows, blocks or parks (holds for the operator) what it does not, and records every decision in a hash-chained journal whose heads are copied off the machine. When JUNO cannot decide, it blocks.
- **The guest modes and the console.** JUNO can also govern Claude Code run outside it (through a hook) and an MCP server behind its gateway, and has a console and a phone relay for supervising: the decision queue, Steer, Override, resource locks and estate budgets.

**How far this is proven.** CI sets the download up on clean Windows, macOS and Linux machines and works in it with the real Claude Code and with JUNO's own engine, in the sandbox; the models are scripted. A real small open model works on JUNO's own engine there too. What each check replaces, and what is not proven, is in `STATE.md`. The operator used the public JUNO on his own Windows 11 on 2026-12-26: Setup, the move from WSL, a real task with undo on Claude and on a free Gemini, and an answer from a free OpenRouter model. What he found is in `DECISIONS.md` from D-764 on.

What does **not** work yet:

- **Many agents at once, Bots and memory.** Phase 4.
- **A page for tuning every setting, images, audio and a browser.** Phase 5.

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
| [`docs/using-juno.md`](docs/using-juno.md) | Using JUNO: the operator's one-page guide (one pasted line, then click JUNO) |
| [`docs/operator-setup.md`](docs/operator-setup.md) | Setting up the guest modes on Linux with accounts of their own |
| [`CLAUDE.md`](CLAUDE.md) | The rules the coding agent works under |
| [`SECURITY.md`](SECURITY.md) | How to report a vulnerability privately |

**Verification:** `make verify` runs typecheck, lint (including the no-shell and module-boundary rules), the unit tests, then the container build and the container tests. CI runs it, the rootless and slow-machine runs, and the pull request North Star check on every pull request.

**License:** none has been chosen yet. Until one is, no licence is granted to use, copy or modify this code.
