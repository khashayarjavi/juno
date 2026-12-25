# JUNO Architecture v1.2

**Status:** binding, under `spec/north-star.md`. **Adopted:** 2026-12-13.
**Owner:** the director writes and amends it; changes are recorded in §10.

---

## 1. Document precedence

1. `spec/north-star.md`: what JUNO is and must stay.
2. `spec/architecture.md` (this document): the layers, contracts and liquidity mechanisms.
3. `spec/roadmap.md`: phases, gates and time boxes.
4. `docs/plans/phase-<n>-*.md`: the current phase's increments and acceptance.
5. `spec/core-semantic-model.md` (v0.7.0): **the kernel specification** (layer L1). It governs everything the kernel decides; it does not define the product.
6. `DECISIONS.md` (D-numbers), `BACKLOG.md`, `STATE.md`.

A lower document that contradicts a higher one is wrong. The conflict is reported, not resolved locally.

---

## 2. Layers

```
L8  Surfaces        TUI · CLI · desktop app · phone            (thin clients; no logic)
L7  Memory          governed memory · knowledge · retrieval · projects as context boundaries
L6  Orchestration   sessions · agents · sub-agents · teams · Bots · scheduler · triggers
L5  Extensions      skills · plugins · MCP servers · systems · packs (governed packages)
L4  Capabilities    typed tools with field roles; adapters; conformance suites
L3  Models          providers · model profiles · router (data class × cost × capability)
L2  Engines         claude-sdk · open (JUNO's own) · guest (external harnesses)
L1  Kernel          grants · parks · provenance · injection boundary · journal · locks · budgets · secret detection
L0  Service         one daemon per journal; the Service API; config; parameter registry; event bus; stores
```

| Layer | Research group | State at adoption |
|---|---|---|
| L0 Service | C, J | One service per journal exists (hook serve). No general Service API, config system or parameter registry yet. |
| L1 Kernel | F, G, J | **Built** (Slices 1–2; spec v0.7.0). Frozen except where a phase needs it. |
| L2 Engines | B | Native loop (mode A) built but not startable; guest modes (hook, gateway) built. No engine contract. |
| L3 Models | I | One provider adapter (Groq). No router. |
| L4 Capabilities | E | Typed capability model and adapters built; few tools. |
| L5 Extensions | E | Not built. |
| L6 Orchestration | B, C | Concurrency limit and locks built; nothing else. |
| L7 Memory | D | Not built. |
| L8 Surfaces | A, H | Terminal console for supervision; phone relay. No working surface. |
| (later) Multimodal, computer use | K | Not built. |

---

## 3. The Service and its API (L0)

- **One JUNO service per journal** hosts every engine, agent and mode (D-454, D-457).
- **The Service API is the only way in.** Every surface (TUI, CLI, desktop app, phone, scripts) and every external tool uses the same versioned API over the service's local control socket. **No logic lives in a surface.** A surface that needs a fact asks the API (D-413 applies across the API).
- **No network port by default** (Slice 2 ruling). A future remote surface reaches the service through an explicit, governed relay, as the phone does.
- The API carries: sessions (create, send, stream events, stop, resume), agents, models, parameters (read schema, read effective values, set within the caller's authority), extensions (list, install, enable, disable, remove), queue and approvals, journal reads, and status.
- **The event stream** is the service's internal bus as well as the source of every surface's live view: turns, tool calls, kernel decisions, parks, costs and parameter changes.

---

## 4. Engines (L2)

An **engine** runs the low-level agent loop for one session: it sends turns to a model, receives tool calls, executes approved tools, and manages context. JUNO owns the loop (`spec/north-star.md` P8, NS-10): only Claude on the operator's plan runs through Anthropic's own programs.

### 4.1 The Engine contract

Every engine implements one versioned contract:

| Operation | Meaning |
|---|---|
| `describe()` | Name, version, supported models/providers, supported features, and **its parameters**: the engine's own tunables, registered in the Parameter Registry (§5.2). |
| `start(session, config)` | Start a session with an effective configuration (model, parameters, tools, system prompt, workspace). |
| `send(input)` / `events()` | Send operator input; stream events (text, tool call proposed, tool result, usage, error, done). |
| **`interceptToolCall(call)`** | **Mandatory.** Every tool call the engine is about to run is handed to the kernel first, and the engine obeys the decision (allow, deny, park). An engine that cannot guarantee this cannot be registered. |
| `stop()` / `resume(state)` | Stop; resume from journalled state. |
| `usage()` | Tokens and cost, for budgets. |

A **conformance suite** (as for adapters, spec §2.4) proves each engine: it must route 100% of tool calls through the kernel, obey a deny, respect a park, report usage, and honour every parameter it declares. An engine that fails is not registered.

### 4.2 The engines

| Engine | Runs | Use |
|---|---|---|
| `claude-sdk` | Claude models through the Claude Agent SDK, signed in with the operator's plan (draws on the plan's limits; checked against Anthropic's support article 15036540 on 2026-12-13) | Interactive Claude work |
| `open` | Every open model, which is every model but Claude on the operator's plan, through JUNO's own loop, its own tools and its own provider connections (NS-10) | Free, local and paid models; Bots |
| `native` | JUNO's first sealed loop (mode A, spec §4.3). Its loop, admission and budgets go into `open`; no session starts on it | Kept for the kernel's strict mode until `open` holds that too |
| `guest` | External harnesses (Claude Code through hooks, MCP through the gateway; spec §4.3 modes B and C) | Governing tools the operator runs outside JUNO |

**JUNO's own engine** is `open`: it keeps the name that the engine on OpenCode had, so the operator's keys, models, settings and conversations go on as they are. The loop, the provider connections and the keys live in JUNO's own process, never in a sandbox. JUNO itself reads, searches, edits and reads web pages, after the kernel's judgement and through the same undo and journal as every engine's; only commands run in the sandbox. There is no second judgement path. JUNO needs no other harness, and no program that the user installs or JUNO fetches, but Claude's own; it is whole without them.

Policy volatility is expected (Anthropic changed subscription rules four times in 2026). An engine's loss must never take JUNO down: the router (§6) falls back **only by governed policy**, never silently (Group I).

---

## 5. Liquidity mechanisms (`spec/north-star.md` §4)

### 5.1 Layered configuration

- Configuration lives in **human-editable text files with a published schema**. The format is chosen in Phase 0, must support comments, and is recorded as a D-number.
- **Layers, lowest to highest precedence:** `defaults` (shipped) → `operator` (machine-wide) → `project` → `agent` → `session` → `request`. A higher layer overrides a lower one **only within the bounds the parameter's governance class allows** (§5.2).
- Every file is validated against its schema at load; an invalid file is refused with the exact field and reason (fail closed), and JUNO keeps the last valid configuration.
- Configuration is versioned: a schema change ships a migration, so the operator's files never break.

### 5.2 The Parameter Registry

**Every tunable behaviour of JUNO is a registered parameter.** One registry, one definition per parameter (D-413):

| Field | Meaning |
|---|---|
| `id` | Stable dotted name, e.g. `model.sampling.temperature`, `engine.open.max_turns` |
| `type`, `range` / `enum`, `default`, `unit` | |
| `scope` | The configuration layers at which it may be set |
| `governance` | `free`: any layer. `bounded`: within operator-set bounds. `operator`: operator layer only. `kernel`: only through an operator-signed grant or kernel configuration; **never** changeable by an agent, model, extension or surface. |
| `hot` | Whether a change applies to a running session or needs a new one |
| `owner` | The module that declared it (engine, provider, orchestrator, kernel, ...) |
| `doc` | One plain sentence for the future control-plane UI |

Rules:

- **Modules declare their parameters; they never read raw constants** for anything a user could reasonably want to tune. A structural test proves that every registered parameter is read only through the registry, and that the registry has no unread parameter.
- **Every session journals its effective parameter set**, and every change to it, so runs can be compared.
- **Profiles** (named presets, such as a "careful coder" profile or a "cheap Bot" profile) are bundles of parameter values, stored as configuration. A profile is data, not code.
- The future control plane is a renderer of this registry plus the profile store. It needs no per-parameter code.

Parameters the registry must be able to hold (most are added as each phase builds them): model sampling (temperature, top_p, top_k, max output tokens, reasoning effort or budget, seed, stop sequences); context (budget, compaction threshold, retention); the agent loop (max turns, tool parallelism, timeouts, retries and backoff, planning mode); routing (allowed providers per data class, weights, fallback policy); orchestration (concurrency, sub-agent depth, team size); supervision (interruption budget, digest time, escalation threshold); cost (per-session, per-agent and per-period budgets).

### 5.3 Modules, contracts and removal

- **Every module sits behind a versioned contract**, with a conformance suite proving any implementation of it.
- **Module boundaries are enforced:** a package imports another only through that package's public contract entry point (a lint rule, added in Phase 0).
- **Removal:** optional modules (every engine, provider, tool pack, extension, surface and memory store) can be removed by deleting the package and its configuration. CI proves that the core builds and its tests pass with each optional module removed (introduced as each module lands).
- **Experimental features** sit behind registered feature flags (parameters with `governance: operator`).

### 5.4 Extensions: how far they reach

An **extension** is a package (§7) that plugs into **extension points**. Each extension point declares what kind of hook it accepts:

| Hook kind | May | May not |
|---|---|---|
| `observe` | Read events and state it was granted | Change anything |
| `transform` | Rewrite data passing through (a prompt, a context assembly, a tool result's display) | Change authority, or remove the provenance labels the kernel attached |
| `provide` | Add something new: an engine, provider, tool, skill, agent definition, surface panel, profile or memory store | Bypass the contract or the kernel |
| `restrict` | Make a decision stricter: deny, park, narrow a scope, lower a budget | Make a decision looser |

**The monotonic rule:** no extension can widen authority. Widening (more scope, a looser kernel decision, a higher budget, a parameter beyond its bounds) needs the operator's signature, through a grant or operator-layer configuration. Everything else in the harness is open to extension: prompts, context assembly, routing preferences, loop behaviour within parameter bounds, UI, tools, agents and memory.

### 5.5 Prompts and agents as data

System prompts, agent definitions (role, model, tools, parameters, prompt) and templates are files in the configuration tree, overridable per layer. Code never embeds a prompt a user might want to change.

---

### 5.6 The platform contract (`spec/north-star.md` P9)

Everything that differs between operating systems sits behind **one versioned contract**, with one driver per system. No other package names an operating system, a system path, a service manager, an account or a container program; a structural test proves it.

| The contract gives | Examples of a driver's means |
|---|---|
| Safe file operations (no following of links, durable writes, locks) | Windows, macOS and Linux file calls |
| **Confinement**: a program runs with only the files, network and environment JUNO names | the system's own sandbox; a low-privilege account; none |
| A place for secrets | Windows data protection, the macOS keychain, a file only the user can read |
| The user's approval | Windows Hello or the Windows key window; the system's own prompt elsewhere |
| Starting JUNO, and keeping it running | the user's own session on each system |

**Protection levels.** JUNO works on every supported system. How strongly an AI program is held differs, so JUNO finds the strongest level the system offers, uses it, and always shows which it is:

| Level | What holds the AI's programs |
|---|---|
| **Strong** | The operating system's own sandbox |
| **Medium** | A separate low-privilege account; setting it up may ask once for an administrator |
| **Basic** | JUNO's kernel alone. Nothing outside JUNO holds a command once it runs, so a command runs only after the operator approves it, or when his grant names it exactly. Nothing unattended runs at this level. |

- A lower level never loosens a kernel decision. It only makes JUNO ask more, or refuse.
- JUNO never lowers the level silently. If the level a project was approved at is gone, JUNO says so and asks.
- The kernel judges every call at every level (P4).
- JUNO's service runs as the operator. What keeps an AI away from JUNO's keys and journal is the confinement, not a second account for JUNO. Other programs the operator runs himself are outside this promise, as they are for every program on his computer.

**What JUNO may bring:** its own runtime, the sandbox library and similar small parts, inside JUNO's own folder and removed with it. Every one of them is in the one list of outside things, which CI checks. Only Claude's programs are fetched from their maker, after the operator says yes, and JUNO is whole without them (NS-10). WSL and Docker remain possible drivers for who wants them; nothing may need them.

---

## 6. Models and routing (L3)

- **Provider contract:** list models; describe each model's capabilities (tools, context window, vision, reasoning controls) and its parameters (registered in §5.2); call; report usage and cost.
- **Model profile:** a model plus parameter values plus a data-class ceiling: which sensitivity of data may reach it (spec §10).
- **Router:** chooses a model for a session or task from the operator's preference, data class, cost and capability. Every routing decision is journalled. **Fallback is a governed policy event, never silent** (Group I).

---

## 7. Extensions and packages (L5)

- **One package format** for every kind: `skill`, `plugin`, `mcp-server`, `system`, `engine`, `provider`, `tool-pack`, `agent`, `profile`, `ui-panel`.
- A **manifest** declares the kind, version, the extension points used and their hook kinds, the capabilities requested, the parameters added, and the minimum JUNO contract versions.
- **Skills** use Anthropic's Agent Skills format (`SKILL.md` with resources), so existing skills install unchanged; JUNO adds a manifest around them.
- **Admission:** a package is a governed artifact. Installing one records its provenance and hash. It may use only what the operator's grants allow. It starts disabled when it asks for anything beyond `observe`, until the operator enables it.
- **Systems** (DPBDS first) are packages that bring agents, tools, skills, memory schemas and profiles together.

---

## 8. Orchestration (L6), Memory (L7), Surfaces (L8)

- **Sessions** belong to projects; a project is a workspace plus a context and security boundary (Group D).
- **Agents** are definitions (data, §5.5) instantiated as sessions on an engine. Sub-agents and teams hand work to each other with **delegation provenance** recorded (D-006).
- **Bots** are standing tasks: triggers (schedules, events), per-period budgets, governed memory, and the operator's interruption budget (fewer than 5 a day).
- **Memory** is governed: every item has provenance and a data class, and the operator can view, edit and delete each item. Content read from outside is never promoted to an instruction.
- **Surfaces** are thin: the TUI first (Phase 1), then the desktop app (Phase 3), with the phone kept. All of them use the Service API only.

---

## 9. What is kept from Slices 1–2, and how

- **The kernel (L1) is kept whole.** Its specification is `spec/core-semantic-model.md` v0.7.0. Kernel work is frozen except where a phase requires it.
- **Package mapping.** At adoption, `contracts`, `enforcement`, `journal` and `registry` are L1/L4; `runner` holds the native engine (L2) plus admission; `mediated` holds the guest engines (L2), the console and the phone (L8). Packages move to the new layout **only when a phase touches them**. There is no big-bang restructure.
- **Standing engineering rules are kept:** one fact, one function (D-413); no shell; never weaken a test; no time limit raised to pass a test (D-465, D-471); slow-hardware CI shapes (D-468).

---

## 10. Change log

| Version | Date | Change |
|---|---|---|
| 1.0 | 2026-12-13 | Adopted with the North Star (NS-1 to NS-6). |
| 1.0.1 | 2026-12-22 | §8: the desktop app is Phase 3 (NS-8). No contract changed. |
| 1.1 | 2026-12-23 | §5.6 added: the platform contract and protection levels (NS-9). It replaces the assumption that JUNO's service and its AI programs are separate Linux accounts. |
| 1.2 | 2026-12-25 | §4, §4.2: engine `open` is JUNO's own and runs every model but Claude on the operator's plan, in place of OpenCode (NS-10). §5.6: only Claude's programs may be fetched. |
