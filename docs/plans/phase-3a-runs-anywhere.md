# Phase 3A: runs anywhere — plan

**Phase:** 3A of `spec/roadmap.md`. **Time box:** 5 weeks from its first commit. **Layers:** L0, L1, L2, L3, L4, L5, L8.
**Written by:** the director, 2026-12-23. **Starts:** when the director says so, after the operator's Phase 2 try succeeds.

**Goal:** JUNO installs and works on Windows, macOS and Linux with nothing installed first (NS-9, P9; architecture §5.6).
**Exit gate:** on the operator's PC, with WSL shut down, JUNO's setup finishes, a real task succeeds on Claude and on a free model, and it is undone.

---

## Director rulings (record each as a D-number, quoting this section)

- **P3A-R1. "Any system" means** Windows 10 (1809 or later) and Windows 11, macOS, and Linux, on x64 and ARM64, as far as each engine's own program runs there. On any other system JUNO's setup says so in one sentence and changes nothing.
- **P3A-R2. The strongest protection there is, and never none in silence.** The levels are those of architecture §5.6. The first candidate for Strong is Microsoft Execution Containers (MXC): MIT licence, a Node library, for Windows, macOS and Linux. It is a candidate until 3A.0 proves it. Read its current documentation; assert nothing about it from memory (rule 13).
- **P3A-R3. The user's own folder.** A project is worked on where it is. JUNO's checkpoints keep each file before its first change. A file named or holding a secret is refused to every AI program by the confinement and by the kernel, and JUNO tells the operator which files those are. Working on a copy stays possible as a setting.
- **P3A-R4. Nothing needs Docker.** Undo, and every other job a sealed container does in JUNO's own sessions today, is done by JUNO itself through the platform contract. The strict `native` engine may keep a container as an option.
- **P3A-R5. B-375 and B-401 are settled here.** Each tool server and each plugin gets its own confinement: its own folder, its own key, and only the network its package declares and the operator accepted. Below level Strong or Medium, JUNO refuses third-party servers and plugins, and says why.
- **P3A-R6. Going back a version (D-653) counts per project.** A version turned on in one project is not thereby on in another.
- **P3A-R7. Journal anchors need no account, key or network.** Anchors are kept on the machine; the public repository stays an option.
- **P3A-R8. One code path.** The WSL installation is not kept as a second product. When 3A.8 passes, JUNO on Windows is the native one. The Linux driver serves Linux, inside WSL too.

## Standing rules

1. The standing rules of Phase 2 hold: NOT PROVEN first, no scripted answers on the real path, the operator's actions counted.
2. Every increment runs on real Windows, macOS and Linux machines in CI, free ones only. What a free machine cannot run is NOT PROVEN.
3. Real programs: the real Claude Code and the real OpenCode, against scripted models.
4. No protection is removed because it is hard to move. If a kernel guarantee cannot hold on a system, stop and report the choice.

---

## Increment 3A.0: the proof (layer: L0, L2). Time limit: 3 build days

Throwaway code, kept in `docs/evidence/`. On real Windows, with no WSL and no Docker, for each protection level that exists there:

1. The real Claude Code and the real OpenCode run confined, against a scripted model. JUNO's kernel judges every tool call, and a denied call does not run.
2. Attacks from inside, each of which must fail: read a file outside the project; read JUNO's keys, journal and the operator's `.ssh`; read a secret file inside the project; write outside the project; reach a network address JUNO did not name; reach another confined program; stay alive after JUNO stops.
3. An ordinary Next.js project builds inside it, with `node_modules`.
4. Report: which Windows versions each level needs, and whether an administrator is needed; the time to start; the size added to the setup; the same table for macOS and Linux from their documentation, with a short proof on each.

**Then:** if one candidate passes all of item 2 on Windows 11, record it as the Strong driver and go on. If none does, stop and report the options.

## Increment 3A.1: the platform contract (layer: L0)

The contract, its conformance suite, and the Linux driver holding today's behaviour. Everything named in architecture §5.6 moves behind it. A structural test fails on an operating system's name, path or program anywhere else.

## Increment 3A.2: the core on every system (layer: L0, L1)

The kernel, journal, configuration, stores, locks and Service API pass their full suites on Windows and macOS as on Linux. A journal written on one system verifies on another. File names that differ only in letter case, long paths, reserved names, links and junctions, and Persian names each have tests.

## Increment 3A.3: undo without containers (layer: L1)

P3A-R3 and P3A-R4: checkpoints and undo in the user's own folder, for edits, writes and commands, without Docker. An undo never overwrites a change the operator made himself in between: it shows it and asks.

## Increment 3A.4: confinement and protection levels (layer: L0, L1)

The drivers 3A.0 chose; finding the level; showing it when a project is added and in the app; the rules for Basic. The attacks of 3A.0 become permanent tests at every level.

## Increment 3A.5: the engines (layer: L2, L3)

`claude-sdk` and `open` run confined through the contract, natively. Each engine's program reaches its provider only; keys stay in JUNO. Claude's sign-in happens in the browser and is kept where only Claude Code's confinement can read it.

## Increment 3A.6: tool servers and plugins (layer: L5)

P3A-R5 and P3A-R6.

## Increment 3A.7: setup (layer: L0, L8)

1. One file to download per system. It brings all JUNO needs, asks for no administrator where the level allows it, and installs for the user alone.
2. It updates itself, and it uninstalls cleanly: nothing is left except what the operator chooses to keep.
3. Claude Code is fetched from Anthropic after his yes (Phase 1's ruling R1).
4. It ends with the real task on each engine (Increment 2.9 item 3).
5. **Moving from the WSL installation:** projects, packages, settings, the journal and provider keys come over without being typed or added again where that is safe. JUNO's unsent commits are sent back to the Windows folder first. The old installation is removed only after the new one has passed its real task and he agrees. WSL itself is never touched.
6. At most 3 actions from the download to JUNO open, not counting signing in to Claude.

## Increment 3A.8: acceptance (all layers)

1. On clean Windows, macOS and Linux machines in CI, with no WSL, Docker, Node.js or git to be found: setup, add a project, a real edit on each engine, a denied call, undo, a skill, the invented system, restart, uninstall.
2. The scripts that installed JUNO into WSL from Windows are removed.
3. `docs/using-juno.md` for all three systems, one page.
4. "Report for the director", then stop. The director issues the operator's steps.

---

## Added on 2026-12-25 (the director's orders under NS-9 and NS-10: D-747, D-749, D-754)

Where a line above speaks of OpenCode, JUNO's own engine takes its place, under the same name `open`, once 3A.9 has removed it.

## Increment 3A.9: JUNO's own engine (layer: L2, L3, L4). Time limit: 6 build days

1. One engine of JUNO's own, named `open`, behind the Engine contract, for every model but Claude on the operator's plan: many turns, steering, stop, park and resume, going on after a restart. No Docker. The loop, the provider connections and the keys live in JUNO's own process; only commands run in the box.
2. Tools: read, find files, search in files, write, edit, several edits at once, command, long-running command with its output, web page, a task list the user sees, skills, and tool servers through the gateway. All pass the one kernel door.
3. Providers: the OpenAI-compatible form first, then Gemini's and Anthropic's own. Text arrives word by word; limits are waited out and said; wrongly written tool calls are repaired or sent back; a long conversation is shortened before it overflows, and the user sees it.
4. Prompts are data and every value is a parameter.
5. All that works on engine `open` works on this one. Old conversations stay readable.
6. Proof: the conformance suite; scripted providers that misbehave; a real small open model, a test tool only, doing a real edit, a denied call and an undo on Windows, Linux and macOS. OpenCode is compared on the same tasks first, and the numbers are reported.
7. Then OpenCode is removed whole. If the time is not enough, it goes as soon as this engine does real work, and what is missing is listed.

## Increment 3A.10: the dependency list (layer: L0)

One file names every outside thing JUNO uses: built in, given by the system, or fetched, with its version, its licence and how to replace it. CI fails on anything not in it. What a user would have to install is brought by Setup or replaced, or JUNO works without it. An installation with no Claude at all is tested.

## Increment 3A.11: setup on a bad network (layer: L0, L8). Time limit: 1 build day

Part A of D-749.

## Increment 3A.12: a level on every machine (layer: L0, L1). Time limit: 5 build days

Parts B and C of D-749: Windows' ladder, a Basic that works on every system, and a clean-machine test for each level.

---

## Out of scope

The desktop app's screens (3B); phones and tablets; code-signing certificates and app stores, which cost money and belong to Phase 6 (say plainly what the system will warn about without them).
