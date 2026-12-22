# Phase 2: skills and systems — plan

**Phase:** 2 of `spec/roadmap.md`. **Time box:** 3 weeks (2026-12-23 → 2027-01-12). **Layers:** L5 mainly; L0, L1, L2 and L8 where an increment says so.
**Written by:** the director, 2026-12-22.

**Goal:** the operator installs skills, MCP servers, agents, plugins and whole systems into JUNO, sees what each may do, and removes any of them cleanly.
**Exit gate (NS-7: a try of about 10 minutes on his PC):** he installs a skill and DPBDS, a session uses both, and he removes one, with nothing of it left.

Work through the increments in order: one pull request each, through the merge gate. Every new tunable is a registered parameter. No logic lives in a surface.

---

## Director rulings at the start of Phase 2 (record each as a D-number, quoting this section)

- **P2-R1. JUNO loads extensions; engines do not.** A package works the same on every engine, because JUNO delivers it through the Engine contract. A package's folder is never handed to an engine's own loader: an engine's plugin format can carry hooks and servers that JUNO would not see. In `claude-sdk`, `settingSources` stays empty and `strictMcpConfig` stays on. OpenCode's own discovery of skills, plugins, agents and MCP servers, in the project folder and in the account's home, stays without effect; a test on the real program proves it.
- **P2-R2. A package's claims are not permission.** The Agent Skills field `allowed-tools`, an MCP server's description of its own tools, and any manifest entry say what a package wants. None of them allows a call. Only the operator's grant does (the monotonic rule, architecture §5.4).
- **P2-R3. Installing runs nothing.** No install script, no package manager hook, no first run. Code in a package runs only after the operator enables the package.
- **P2-R4. Third-party code never runs as `juno-runner` or as `juno-agent`.** The first can read JUNO's keys and journal; the second's home holds Claude Code's sign-in. Plugin code and local MCP servers run as a third account, `juno-extension`, through the audited launcher (D-511), and reach JUNO only over a socket. The one exception is a script inside a skill: a session runs it like any other command, as `juno-agent`, judged by the kernel under the project's trust level.
- **P2-R5. A skill is instructions, not evidence.** A skill's text reaches the model because the operator enabled it. It never raises the integrity of a value, satisfies a floor, or counts as the operator's word.
- **P2-R6. DPBDS never enters this repository.** This repository is public and DPBDS is the operator's own. CI uses an invented system of the same shape. The director makes the DPBDS package from the operator's files. Do not ask for those files.

## Standing rules for this phase (from the field failures of 2026-12-20 to 2026-12-22)

1. A test that replaces a real program or a real window proves only what remains real. Each report opens with **NOT PROVEN**: what has run only against a stand-in.
2. A change to what the operator sees on Windows extends `verify-windows-app`, with no scripted answers.
3. Count the operator's actions for each thing he does (a click, a typed command or an approval is one each) and state the count in the report. Fewer is the target.

---

## Increment 2.0: adoption and carry-in (layer: L0, process)

1. Apply the director's patch, which holds NS-7, NS-8, the roadmap, the architecture note and this plan.
2. Carry PR #124's merge record into `STATE.md`, and its two round-3 notes into `BACKLOG.md`. Mark Phase 1 done under NS-7, quoting it.
3. Record P2-R1 to P2-R6 as D-numbers.
4. Correct the README's account of what works; it still says the operator cannot open JUNO and work in it.
5. Where a live document (not history) names Phase 3 or Phase 4 by its old meaning, correct it (roadmap change log).

**Done when:** merged with CI green.

## Increment 2.1: packages and the store (layer: L5, L0)

1. **The package format.** A folder with a manifest, against a published schema. The manifest holds the fields of architecture §7: kind, version, extension points with their hook kinds, capabilities wanted, parameters added, contract versions needed. Kinds in this phase: `skill`, `agent`, `profile`, `mcp-server`, `plugin`, `system`. A plain Agent Skills folder installs unchanged; JUNO writes the manifest around it.
2. **Sources:** a folder on Windows (through the import path `/add` already uses), a zip file, or an https git address pinned to one commit. The place it came from, the commit and the content hash are journalled.
3. **The store** belongs to `juno-runner`, is addressed by content hash, and is read-only to every other account. A package whose content no longer matches its hash is not loaded, and the operator is told.
4. **Refused at install, with the reason in plain words:** a path or link that leaves the package, invisible or direction-changing Unicode, a file holding a secret, a package over the size bounds, an unknown extension point, a contract version JUNO does not have.
5. **Life cycle**, all of it through the Service API (`extensions.*`): install, show, enable and disable (for one project, or for all), upgrade, go back to the version before, remove. An upgrade shows what changed. One that asks for more than the operator enabled waits for him; the old version keeps working meanwhile.
6. **Removal is complete.** After it, JUNO's configuration and store equal what they were before the install. Only the journal remembers.
7. **On screen:** `/extensions` lists what is installed, where it is on, and what it may do; `/install` opens Windows' picker or takes an address. Nothing needs a name typed from memory.
8. A conformance suite for packages, as adapters and engines have.

**Done when:** each kind, as a fixture, installs, is listed, upgrades, goes back and is removed; each refusal in item 4 has a test that fails without it.

## Increment 2.2: skills (layer: L5, L2)

1. **The Agent Skills format**, implemented from the current specification at agentskills.io, with the version read recorded in the decision.
2. **Loaded in stages, on both engines:** the model first sees only each enabled skill's name and description; the full text only when a skill is used; other files only when the skill points to them. The list has a size bound (a parameter); JUNO says so when a skill is left off it.
3. The model can use a skill itself, and the operator can name one (`/skill`, from a list).
4. Loading a skill is a governed read, journalled with the skill's hash, and shown as it happens.
5. **Skills inside a project's own repository** (for example `.claude/skills`) are found and offered, never loaded unasked: whoever wrote the repository is not the operator. Once enabled, a changed skill waits for him again.
6. The fixtures are JUNO's own. Do not commit other people's skills.

**Done when:** one skill with a script and a reference file works on `claude-sdk` and on `open`, from the same package; with `allowed-tools` naming a tool the trust level does not allow, the call is still denied or parked.

## Increment 2.3: agents and profiles as packages (layer: L5, L3)

1. **An agent definition** is data: a role, a prompt, a preferred engine and model, the tools it uses, its skills and its parameter values. It can only narrow the project's grant.
2. A session starts as an agent, chosen from a list (`/agent`). The session records which, and at which version.
3. A **profile** package brings parameter values. A value outside its governance bounds is refused at install.
4. One session is one agent in this phase. Agents that call agents are Phase 4.

**Done when:** the same agent package runs on both engines, and an agent asking for a tool beyond the grant gains nothing.

## Increment 2.4: MCP servers (layer: L5, L1, L2)

1. **Local servers** (a program JUNO starts, as `juno-extension`) and **remote servers** (an https address), implemented from the current MCP specification, with the version recorded.
2. **Every MCP call goes through JUNO's gateway and the kernel** (spec §4.3, mode B), for both engines. The engine sees only the tools JUNO offers it.
3. **Enabling a server:** JUNO lists its tools and proposes a class for each in plain words: reads, changes something, or cannot be undone. What the server says about itself may fill the proposal in; an unclear tool gets the strictest class. The operator can correct a class. His approval is a new grant for the project, through the approval window that exists.
4. **A tool whose name, description or inputs change** after he enabled it is off until he looks again.
5. A server's results are untrusted content, always.
6. **A server's keys** are added in JUNO, as `/keys` does. The key reaches that server only: never an engine, a model, the journal, a log or a command line.
7. State plainly what JUNO does not confine: a local server's own network and file access is limited by its account, not by the kernel. The enable screen says so.
8. `juno install` and JUNO Setup make the `juno-extension` account, on an upgrade as well. `juno doctor` checks it.

**Done when:** a local and a remote test server work on both engines; the tests prove items 2, 4 and 6 and that the server's process can read neither JUNO's keys nor Claude Code's sign-in.

## Increment 2.5: plugins and the monotonic rule (layer: L5, L0)

1. **Plugin code** runs as `juno-extension`, over a versioned socket contract, and declares each extension point it uses. It has no other way in.
2. **The first extension points**, no more than these: `observe` the session's events; `transform` the system prompt's additions, and how a tool result is displayed; `restrict` a tool call before it runs. A new point later is a declaration and a contract version, not a redesign.
3. **The monotonic rule, proven by attack.** A hostile plugin tries to turn a deny or a park into an allow, change a call's arguments, raise a budget, set a `kernel` parameter, drop a provenance label, and reach the journal or a key. Each attempt fails and is journalled. The decision path has one combining function: the stricter answer wins.
4. **When a plugin fails or is slow** (a parameter sets the limit): a `restrict` plugin's call is denied, and JUNO says which plugin and how to turn it off; an `observe` or `transform` plugin is skipped, and is turned off after repeated failures (a parameter).
5. **Order** between plugins is configuration, and is shown.

**Done when:** all of the above, with a one-line removal that fails each test in item 3.

## Increment 2.6: systems (layer: L5)

1. A **system** package brings several packages together, and is installed, enabled, upgraded and removed as one.
2. **Large reference documents.** DPBDS's kernel alone is about 23,000 words, and more with its modules. It is loaded when it is used, never at the start of a session, and its words are never shortened, summarised or rewritten by JUNO. Before loading, JUNO compares its size with the room the model has left; if it does not fit, JUNO says so and names a model where it does. It never loads part of a document silently.
3. **Declared compatibility.** A part that names the versions it works with is refused beside one outside that range, with the reason.
4. The operator plans a newer DPBDS. Upgrading a system keeps his settings for it and shows what changed.
5. A part that needs something JUNO does not have yet (memory schemas, teams of agents) is listed as "not active yet", with the phase that brings it.
6. CI proves all of this with an invented system: one agent, two skills, a reference document of at least 23,000 words, and a declared compatibility range.

**Done when:** the invented system passes, on both engines.

## Increment 2.7: acceptance (layer: all of Phase 2)

1. **End to end in CI**, on both engines: install a skill, an MCP server, a restricting plugin and the invented system; one session uses all four; one call is denied by the plugin and one parks for the server's grant; restart the service and resume; upgrade one package and go back; remove everything; the journal verifies and JUNO equals its state before.
2. **On the real Windows path** (`verify-windows-app`): install a skill from a folder, use it, remove it.
3. **The core still builds and passes with the extensions package removed** (architecture §5.3).
4. `docs/using-juno.md`: one short section on installing and removing.
5. Send the director the manifest schema and one example `system` package, for the DPBDS package.
6. Then post "Report for the director" and stop. The director issues the operator's 10-minute try.

---

## Out of scope for Phase 2

A marketplace or online catalogue; automatic updates; interface panels from packages; engines, providers and memory stores as third-party packages; agents that call agents, Bots and memory (Phase 4); the desktop app (Phase 3). Kernel work beyond 2.4's grants for MCP tools and 2.5's combining function.
