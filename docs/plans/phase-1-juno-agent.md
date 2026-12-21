# Phase 1: the JUNO agent, terminal — plan

**Phase:** 1 of `spec/roadmap.md`. **Time box:** 5 weeks (2026-12-14 → 2027-01-17). **Layers:** L0, L2, L3, L4, L8.
**Written by:** the director, 2026-12-13.

**Goal:** the operator types `juno` and works as he would in Claude Code, on Claude or on a free model.
**Exit gate:** a week of the operator's real work on his own repositories with `juno`, on Claude and on a free model, without opening Claude Code.

Work through the increments in order: one pull request each, through the merge gate. Every new tunable is a registered parameter. No logic lives in the TUI (architecture §3).

---

## Director rulings at the start of Phase 1 (record each as a D-number, quoting this section)

- **R1. The Claude Agent SDK's licence (D-495) is ratified as built.** JUNO never bundles, vendors or redistributes the SDK, and never puts it in the lockfile. `packages/claude-sdk` loads it at runtime only from the operator's own install, by a configured path. The core must build and pass its tests with `packages/claude-sdk` removed. Add that removal check to CI (architecture §5.3). OpenCode is handled the same way: a program the operator installs, never a dependency.
- **R2. Engines never run as the service's account.** Spikes A and B start Claude Code and OpenCode as JUNO's own user. On a real machine, that lets any command an agent runs read the journal key, the grants and the configuration secrets, which breaks D-211's boundary. Increment 1.1 fixes this before anything else in Phase 1.
- **R3. Interactive Claude only.** Engine `claude-sdk` is for sessions the operator is attending. A session marked unattended (later, Bots) must not use it (NS-3). Enforce this in the router (1.6) as a registered parameter, `engine.claude_sdk.unattended_allowed`, governance `operator`, default `false`.

---

## Increment 1.0: carry-in (layer: L0, process)

1. Carry PR #107's merge record (`0.5-merge-record.md`) into `STATE.md`, and B-77 and B-78 into `BACKLOG.md`.
2. Record R1–R3 as D-numbers. Add the CI removal check for `packages/claude-sdk` (R1).
3. Fix the `phone.test.ts` timing (7.4 s against 5 s on #107's head): make it wait on events (D-465), or size its guard from measured work (D-471). Never just raise it.

**Done when:** CI is green, including the removal check.

## Increment 1.1: engine process isolation (layer: L2, L1)

1. Every engine's agent process (Claude Code under the SDK, `opencode serve`), and every command it runs, executes as the **agent account** (`juno-agent` on the operator's machine): an account with no read access to the journal, its keys, grants, the service's configuration secrets or the control sockets' challenge files.
2. The service (`juno-runner`) starts the engine through a narrow, audited launcher (`execFile`, no shell), and talks to it only over sockets the agent account can reach. It passes no secret the agent account could reuse, beyond the engine's own one-time channel token, whose exposure D-505's scrubbing covers.
3. **Proofs**, in the rootless-operator CI job (it already has separate users), each failing when its fix is removed: an agent command cannot read the journal, its key, a grant or the challenge file; it cannot write to the service's folders; an engine started as the service's account is refused at start.
4. The engine conformance suite runs unchanged against both engines under isolation.

**Done when:** all of the above, CI green.

## Increment 1.2: Service API v1 and the session manager (layer: L0, L6)

1. A **versioned Service API** over the service's control socket (the console's challenge, spec §3.6). Clients: the TUI, the CLI and tests. Operations:
   - **projects:** add, list, show settings;
   - **sessions:** create (project, engine, model, profile), list, send, a live event stream, stop, resume, history;
   - **engines and models:** list, with their parameters;
   - **parameters:** the schema, the effective values, set within the caller's authority;
   - **queue:** parks waiting, and the operator's decisions on them.
2. **Sessions are journalled.** A restart of the service loses nothing: a session can be listed and resumed after it (live state is replay, spec §0.7).
3. **One fact, one function across the API:** a session's state, whether it can continue, what a park offers. The TUI never computes any of them.
4. **API conformance tests** for every operation, including refusal of an unauthenticated connection and of a client asking beyond its authority.

## Increment 1.3: projects and grants without hand-writing (layer: L1, L0)

1. **`juno project add <path> --trust <level>`** creates a project and its grant from a trust level. Each level is a named profile in configuration (data, not code), so new levels are added by editing configuration:
   - `read`: read and search the project, fetch the web.
   - `edit`: `read`, plus write and edit inside the project (checkpointed, undoable).
   - `build`: `edit`, plus shell commands from an operator-editable allowlist (package managers, test runners, git without push), run in the project.
2. **The operator signs each project's grant once**, in the terminal: JUNO shows in plain words what the grant allows, then asks for the signing key through `ssh-agent` (the passphrase is typed by him, never seen by JUNO). A changed trust level means a new grant, signed the same way.
3. Grants expire after a registered parameter, `project.grant.days` (default 30, governance `operator`). JUNO warns 3 days before and offers the one-step renewal.
4. A park for a missing permission tells the operator, in the TUI, exactly which trust level or allowlist entry would allow it.

## Increment 1.4: the tools a coding agent needs (layer: L4, L1)

1. **Extend the kernel's tool table**, for both engines, with: search file contents (grep); list a directory; multi-edit or patch; a to-do list (session state only, no side effects); and web search (read-only, external). Each with field roles, provenance and kernel judgement like the six existing tools, and with conformance cases.
2. Remove the unknown-tool denials this makes unnecessary (B-55 and B-56 where they apply), and update the engines' allowed-tool lists.
3. Sub-agents stay off until Phase 3 (delegation provenance, D-006).

## Increment 1.5: the terminal app `juno` (layer: L8)

1. **`juno`** opens the TUI on the current project, or offers to add it. It is a thin client: every fact comes from the Service API. The TUI library is the agent's choice; record it as a D-number (licence rule 13).
2. Chat with streaming output; tool calls shown live with the kernel's decision on each; file diffs; a park shown with its reason and remedy, and the operator's decision taken in place.
3. **Commands:**
   - `/model`: pick an engine and model;
   - `/profile`;
   - `/params`: view the effective parameters; set the `free` ones;
   - `/sessions` and `/resume`;
   - `/undo`;
   - `/grant`: show what the project allows;
   - `/new`;
   - `/help`.
4. The theme, keybindings and prompts are configuration (North Star §4).
5. **Snapshot tests** of the TUI against a scripted session; no logic tests in the TUI (logic is tested at the API).

## Increment 1.6: models, switching and routing (layer: L3)

1. **Per-project defaults:** engine, model and profile, in project configuration.
2. **Switching** within the `open` engine changes the model in place. Switching across engines starts a new session in the same project, seeded with the previous session's transcript summary and a reference to it, and records the handoff.
3. **A router v1:** apply the operator's choice; refuse a model whose data-class ceiling is below the session's data (spec §10); enforce R3. A fallback happens only by a configured policy, and is journalled (architecture §6).
4. **Model parameters for both engines are registered:** temperature, reasoning effort, maximum output, maximum turns, and the rest the engine supports.

## Increment 1.7: undo and checkpoints in engine sessions (layer: L1, L8)

1. Writes and edits in `edit` and `build` projects are checkpointed before they run, reusing the existing reversible-folder machinery (spec §6, mode C).
2. `/undo` reverts the last change, or the last N, or one file. Every undo is journalled.

## Increment 1.8: install on the operator's PC (layer: L0)

1. **One command in WSL** (`juno install`, run once by the operator as his admin account) sets up or upgrades everything:
   - the accounts;
   - the service and the engines' isolation (1.1);
   - OpenCode at a pinned version;
   - the Claude Agent SDK from the operator's install path (R1);
   - the operator's existing journal, keys and grants, **upgraded in place, never deleted**.

   It must upgrade the existing `68c7fa8` install.
2. **A short smoke check replaces the full test suite as the install gate.** The service starts, a session on a scripted model runs a read, an edit, a deny and a park, and undo works. Under 2 minutes on the operator's HDD. The full suite stays in CI.
3. A Windows launcher (`juno.cmd` or `.ps1`) opens Windows Terminal into WSL running `juno`.
4. **Plain-language step-by-step instructions** for the operator, written for him (`docs/operator-install.md`), including:
   - signing in Claude Code as the agent account;
   - getting a free provider key (OpenRouter, Groq or Gemini) and adding it with `juno provider add`, stored only where the agent account cannot read it;
   - his first project.

## Increment 1.9: acceptance (layer: all of Phase 1)

1. **An end-to-end test in CI**, with scripted models on both engines: add a project at `build` trust; a session reads, searches, edits and runs a test command; one call is denied and one is parked, then resumed after a grant; undo; switch the model; restart the service mid-session and resume; the journal verifies.
2. Then post "Report for the director" and stop. The director issues the operator's install and use steps. **The phase ends only after the operator's week of real use.**

---

## Out of scope for Phase 1

Skills and plugins (Phase 2); multiple simultaneous agents, sub-agents and Bots (Phase 3); the desktop app (Phase 4); the parameter control-plane UI (Phase 5). Kernel work beyond 1.1, 1.3, 1.4 and 1.7.

## Increment 1.10: real repositories, real install (layer: L1, L0, L2)

Kernel freeze lifted for this increment only: the exit gate needs it (North Star P5).

0. Carry-in: 1.9's merge record into STATE.md; 1.9's seven review notes into BACKLOG.md from B-219; the host-restore afterEach guard as the next B-item, sized per D-471 in this increment (never just raised).
1. Real repositories in edit and build projects (B-194, B-176, B-178). A project the size of a real Next.js repository with node_modules (fixture: at least 50,000 files and 500 MiB, generated in the test, not committed) is admitted, and its sessions work.
   - What the checkpoint covers is configuration: a registered ignore list (defaults: .git internals, node_modules, common build and cache folders), plus the project's .gitignore when present. Ignored paths are never checkpointed and never undone; the operator is told so in plain words at project add.
   - Checkpoints cost in proportion to what a change touches, not to the folder's size: save each file before it is first changed (edit, write, or a shell command's effect).
   - A shell command's changes to files that are not ignored are undoable file by file, like edits. If a command's effect on some file cannot be captured, the session says so before running it (build trust), never after.
   - The old 2,000-entry and 8 MiB bounds become registered parameters, governance operator, defaults sized from the fixture's measurements.
   - Tests, each failing when its fix is removed, including on the slow-disk CI shape: admission of the fixture; undo of an edit, of a write, and of a shell command's change; an ignored path left alone; admission time on the slow-disk shape recorded and guarded per D-471.
2. The real install path, made deterministic (B-195, B-196).
   - Claude Code's sign-in as juno-agent: the installer provides `juno claude-login`, which runs Claude Code's own login as juno-agent with exactly the home the engine launcher uses, so the engine finds it by construction. A test proves the launcher and the login use the same home.
   - `juno doctor`: one command that checks every real piece in order (accounts and isolation, the service, OpenCode's pinned version through the agent launcher, the sealed container, the Claude Agent SDK path, Claude Code's sign-in as juno-agent, each configured provider key's reachability, the journal and anchors). Each check prints OK or the exact problem and the one command that fixes it, in plain words.
   - docs/operator-install.md is updated to use them, step by step, written for the operator.
3. Then post "Report for the director" and stop. The director then issues the operator's install and use steps.

## Increment 1.11: the operator's real path (layer: L0, L8)

Found on the operator's machine, 2026-12-20. Check item 1's premise first: if the shipped code already signs project grants with the key in Windows' OpenSSH agent, show where, and STOP.

1. Grant signing where the key lives. `juno project add|trust|renew` runs as juno-runner in WSL and calls ssh-add/ssh-keygen there; the operator's key is only ever loaded into Windows' agent from a USB stick (docs/operator-setup.md Part B), which WSL cannot reach, by design. So no project can be added on his PC.
   - Ship a Windows command (scripts/windows, beside juno.cmd) that does add, trust and renew from PowerShell. It asks the service, through WSL as juno-runner, for the draft and its plain words; shows the words; asks yes/no; checks that Windows' agent holds the key (refusing at once otherwise, D-271); signs the exact draft bytes with Windows' ssh-keygen; and hands the signature back for the service to verify.
   - The key, its passphrase and the agent never enter WSL in any form; interop stays off for juno-agent. A signature for any other draft, or for an expired draft, is refused.
   - The terminal app's "add a project" text names this Windows command.
   - Tests for the WSL side as usual; the Windows script under pwsh in CI where possible, with the agent and ssh-keygen faked; a structural test that nothing on the WSL side calls ssh-add for project grants any more.
2. JUNO stays up while the operator is logged in to Windows. The service stops today when Ubuntu goes idle; after a cold start it took about 60 s to answer.
   - Keep the distro and the service up from Windows logon to logoff with no action from him, by a mechanism Microsoft's current WSL documentation supports (cite the page in the decision). Never mirrored networking; nothing that weakens the account separation.
   - juno.cmd starts it when it is down and shows "starting JUNO… (N s)", within a guard sized per D-471 from the cold start measured on his machine, instead of failing.
   - Add a doctor check for it.
3. Doctor's journal check: entries waiting for their anchor within the anchor schedule's window are OK ("N entries waiting for their anchor; normal"). PROBLEM, and any "stop using JUNO", only for a real mismatch, or for entries waiting longer than the window allows. Tests for both, each failing when its fix is removed.
4. A JUNO command prompt. Ship a launcher (scripts/windows) that opens Windows Terminal into WSL as juno-runner, in /srv/juno-work, at a shell. Rewrite docs/operator-install.md steps 4, 6 and 7 to use it and item 1's command. Then walk the whole guide as written against the shipped files and fix any other step that names a window or command that does not exist.
5. Then post "Report for the director" and stop. The director then issues the operator's first-project steps.

## Increment 1.12: JUNO opens like an app (layer: L8, L0, L1)

The operator's daily path becomes: click JUNO, work. No USB stick, no passphrase, no command windows.

1. One shortcut. A "JUNO" entry in the Start menu and on the desktop, with an icon. One click: starts JUNO if it is down (a progress window, not a terminal of text); runs the health check silently and shows only problems, in plain words, with what to do; opens the app on the last project, or on the project list. juno-prompt.cmd stays, for support only; daily use never needs it.
2. Approvals with Windows Hello instead of a USB key. A signing key that Windows holds, that cannot be exported, and that signs only after the operator's Windows Hello confirmation (PIN, fingerprint or face). Find the mechanism in current Microsoft/OpenSSH documentation and cite it in the decision; prove on the real constraints: the key never enters WSL in any form; nothing can use it without his Hello gesture; he remembers nothing beyond his Windows PIN. Its public half becomes a trust anchor at install (as admin); the old anchor stays valid for existing grants. If no mechanism meets all of these, STOP and report the options with their trade-offs. Do not fall back to an unprotected key.
3. Add project from the app. "Add project" → a Windows folder picker → the trust levels in plain words → Windows Hello → JUNO imports the project into /srv/juno-work: a git repository as a bundle (all branches, origin URL kept, no credentials), leaving out .env files and anything named like a secret, and telling the operator which it left out; a plain folder by copying its files. WSL never mounts a Windows drive (D-178). Renewing or changing a trust level: the same flow, from the app; expiry warnings in the app.
4. Send back. One action in the app puts JUNO's commits into the operator's Windows clone as a branch juno/<project>-<date>, never touching his checked-out branch or uncommitted work, and says where it went. No GitHub credential ever enters WSL.
5. The setup, one click. "JUNO Setup" (one double-click) does everything the setup agent did on a PC that has WSL: install or upgrade (keeping the engines configured), keep-up, the shortcut, Claude's sign-in (it opens the browser; the operator only signs in), and an optional free model key (a box to paste it into). It ends by opening JUNO.
6. Tests for every item (the Windows parts under pwsh in CI with Hello and the folder picker faked), each failing when its feature is removed. Replace the operator's guide with a one-page "Using JUNO" (no commands for daily use); keep the technical guide for support.
7. Then post "Report for the director" and stop. The director then issues the operator's steps, which must be: run JUNO Setup, click JUNO, add a project.
