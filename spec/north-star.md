# JUNO North Star — the charter

**Status:** binding. **Adopted:** 2026-12-13 by the operator (Alireza).
**Precedence:** this document outranks every other document in this repository, every director prompt and every agent decision. Where anything conflicts with it, this document wins and the conflict is reported, never resolved silently.

---

## 1. What JUNO is

> **JUNO is the operator's AI mothership: one application in which he works with many AIs at once, on any model, with any skills and systems loaded into it. JUNO orchestrates every agent and governs every action. It is itself a complete agent harness, a peer of Claude Code, not an add-on to one.**

In practice that means:

1. **A harness you work in.** You open JUNO and work: chat, code, research, operate your ventures. JUNO is the program you live in, the way people live in Claude Code.
2. **Many models.** Every agent runs on the model the operator chooses: Claude, open-weight models, free tiers, local models, any provider. Models are swappable per project, per agent and per task.
3. **Many agents at once.** Interactive sessions, sub-agents, teams with handoffs, and standing agents (Bots) that run on schedules and triggers while the operator is away.
4. **Loadable.** Skills, plugins, MCP servers, tools and whole systems (DPBDS, the content-creation model) are installed into JUNO as packages, and removed just as easily.
5. **Governed.** Every action of every agent, whatever engine or model runs it, passes JUNO's governance kernel: signed grants, parks, data-class provenance, the injection boundary, and a tamper-evident journal.
6. **Liquid.** Every part of JUNO can be tuned, replaced, extended or deleted after it is built, without surgery on the rest (§4).

## 2. Origin

This is the program the research corpus (Groups A–K, August 2026) designed under the name *J Harness*: "a desktop-first, local-first AI operating environment, intended to encompass chat, coding, autonomous agents, deep research, multimodal generation, tools and multi-agent workflows". The eleven research groups are its eleven subsystems (see `spec/architecture.md` §2).

Between October and December 2026 the build drifted into treating JUNO as "a governance layer over other harnesses". That framing is **void**. The governance work it produced is kept, as JUNO's kernel (layer L1), and governing an outside harness such as Claude Code is kept as one feature ("guest mode"). Neither is the product.

## 3. Non-negotiable properties

| # | Property | Meaning in practice |
|---|---|---|
| P1 | **Mothership, not wrapper** | JUNO's own sessions, agents and UI are the product. Guest mode (governing an external harness) is a side feature. |
| P2 | **Model freedom** | No feature may depend on one model vendor. Each engine and provider sits behind a contract and can be swapped. |
| P3 | **Liquid** | Everything is tunable, replaceable, extensible and deletable (§4). |
| P4 | **Governed throughout** | Every tool call of every engine goes through the kernel. No engine, plugin, skill or agent may bypass it or widen authority. |
| P5 | **Useful early, used always** | Every phase ends with the operator using its result on his own PC. A phase is not done until he has. Until the desktop app exists, that is a try of about 10 minutes; the full week of real work comes when the desktop app is built (NS-7). |
| P6 | **Zero-cost default** | JUNO must be fully usable without paying for anything beyond the operator's existing Claude Pro plan: Claude through the Agent SDK on the plan's own limits, and other work on free or local models. Paid APIs are an option, never a requirement. |
| P7 | **The operator's locked decisions hold** | Fewer than 5 interruptions a day; fail closed under uncertainty; gated and unattended work weighted equally; hybrid inference configurable per use, with local-first a preference, not a rule; data class as the join key; DPBDS as a plugin. |
| P8 | **Built by one person on a Pro plan** | Own the harness: the agent loop, the tools, the provider connections, the control plane, orchestration, extensions, governance and UI. Only Claude on the operator's plan runs through Anthropic's own programs. Small open-source libraries may be built into JUNO, pinned and replaceable. |
| P9 | **Runs anywhere, needs nothing** | JUNO installs and works on any desktop system with what that system already has. It never needs WSL, Docker, a virtual machine, or a program the user must install first. Whatever small thing JUNO needs, its own setup brings (NS-9). |

## 4. Liquidity: the flexibility mandate

The operator's plans go far beyond the first versions. Future versions will add **control planes** through which the user changes the behaviour of the harness and its models: sampling temperature, reasoning effort, context budgets, and every other parameter that defines a harness. JUNO must be built now so that those come later **without rework**.

Binding rules (the mechanisms are in `spec/architecture.md` §5):

1. **No behaviour is hard-coded where a parameter fits.** Every tunable value is declared once in the Parameter Registry, with its type, range, default, scope and who may change it. A future control-plane UI renders that registry; it never needs code changes per parameter.
2. **Configuration over code.** Behaviour is set by layered, versioned, human-editable configuration (defaults, then the operator, project, agent, session and request layers), not by editing source.
3. **Everything is a module behind a contract.** Engines, providers, tools, skills, plugins, memory stores, surfaces and policies are modules. Any module can be replaced by another that passes the same contract's conformance tests.
4. **Everything is removable.** Removing a feature means removing its package and its configuration; the core still builds and runs.
5. **Extensible everywhere, safely.** Extensions can observe, transform, add and restrict almost everything in the harness. They can never silently widen authority: widening needs the operator's signature (`spec/architecture.md` §5.4). This is the improvement over plugin systems that let a plugin do anything.
6. **Prompts and personas are data.** System prompts, agent definitions and templates live in editable files, not in code strings.
7. **Every run records its effective parameters**, so tuning can be measured and compared.
8. **Contracts are versioned**, and stored data has migrations, so changing JUNO never strands the operator's data.

Building a control-plane UI is **not** in scope until the roadmap says so. Building in a way that makes it hard **is a defect now**.

## 5. Anti-goals: what drift looks like

Any of the following is a North Star violation:

- Treating JUNO as an add-on to another harness, or making guest mode the main path.
- Polishing a layer beyond what the current phase needs, and in particular hardening the kernel without a product slice requiring it.
- Needing another harness, or a program the user must install or JUNO must fetch, for anything but Claude on the operator's plan (NS-10).
- Hard-coding a behaviour that should be a parameter, or putting logic in a UI that belongs in the service.
- Finishing a phase without the operator using its result (P5, NS-7).
- Building a feature that only works with one model vendor.
- Building a feature that only works on one operating system, or that needs something the user must install first (P9).

## 6. Change control

1. **Only the operator amends this charter**, by explicit instruction. Each amendment is recorded in §8 as NS-<n>, with the date and his words.
2. **The director and the build agent may not reinterpret it.** An instruction, prompt, ruling or decision that conflicts with this charter is void. Whoever finds the conflict stops and reports it to the operator.
3. **Every phase plan, pull request and report states which layer it advances** (`spec/architecture.md` §2) and how it serves this charter.

## 7. Drift tripwires: stop and report to the operator

- Two consecutive merged pull requests that advance no user-facing capability, unless the current phase plan explicitly makes them prerequisites.
- A phase running more than 30% over its time box.
- A phase ending without the operator use P5 asks for.
- A proposal to change §1, §3 or §4 by anyone other than the operator.

## 8. Decisions (NS log)

| ID | Date | Decision (operator) |
|---|---|---|
| NS-1 | 2026-12-13 | JUNO is the mothership harness of §1. The "governance layer over other harnesses" framing (October 2026) is void. |
| NS-2 | 2026-12-13 | Architecture: JUNO owns the mothership; agent loops are swappable engines. Claude through the Claude Agent SDK on the operator's Pro plan; other models through an open engine; JUNO's native loop is kept for strict, unattended work. |
| NS-3 | 2026-12-13 | JUNO's Claude sessions share the operator's Pro limits. Free models are the default for bulk work and Bots. |
| NS-4 | 2026-12-13 | Interface order: terminal first, then the desktop app. |
| NS-5 | 2026-12-13 | Review policy: only safety, regression and North Star findings block a merge. Every other finding goes to `BACKLOG.md`. |
| NS-6 | 2026-12-13 | The liquidity mandate (§4) is vital: everything must be easy to tune, alter, replace or delete after the build. Parameter control planes are future work; building that prevents them is a defect now. |
| NS-7 | 2026-12-22 | Testing. The operator: "for now i will be delaying the testing to later in the build". Approved form: a try of about 10 minutes on his PC at the end of each phase, and the full week of real use once the desktop app exists. Phase 1 closes on his use of 2026-12-22: he added a real project on his PC, and Claude answered in it. |
| NS-8 | 2026-12-22 | The desktop app is built before orchestration and Bots. The operator: "the process for the user from start to the first message is still too long, remember, as few clicks as possible". Target for the app: one click opens JUNO, and no more than three clicks lead from a new project to its first message. NS-4 (terminal first, then the desktop app) stands. |
| NS-9 | 2026-12-23 | JUNO runs without WSL. The operator: "JUNO HAS TO BE ABLE TO WORK WITHOUT WSL ON ANY SYSTEM, this is a rule i want to introduce, if juno is installed on any system, it has to be able to work with the least requirements of that environment, it has to be able to work on anything without installing any dependencies (small dependencies that can be installed alongside juno in the setup are allowed)". How to reach it is the director's to decide. |
| NS-10 | 2026-12-25 | JUNO is a complete harness by itself. The operator: "juno should be a complete harness without the need of any other harness except claude codes, this is by far the biggest gap we have had in this project and there are already too many, this has to be fixed immediately, juno is a whole entity, not just a control layer, not just an app, long term it even should evolve to an operating system, NO DEPENDECIES OTHER THAN THE COMPONENTS OF JUNO ITSELF". It replaces NS-2 where that gives other models to an open engine. How to reach it is the director's to decide. |
