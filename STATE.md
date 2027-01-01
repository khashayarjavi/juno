# STATE

**Current phase:** Phase 3A, runs anywhere (`docs/plans/phase-3a-runs-anywhere.md`), merged into `main` and published (step 3 below); the director has ruled on it (D-765). Increment 3A.13 is done, merged into `main` and published (2026-12-26). **STOPPED there, as ordered, with the report.** Time box 5 weeks from 2026-12-23 (D-698). Layers: L0 mainly.
**Phase 2 is closed** (D-657, D-698): on the operator's PC, in his own project, Claude and gemini-4-hydrogen each wrote, read and edited a file, and both were undone. NOT PROVEN there: the farsi-rtl-review skill (B-575), for his next try.
**Accepted by the director** (D-747): 3A.5 to 3A.8, and 3B.0 to 3B.6 on `phase-3b`.
**Main** took the director's Part 1 (PR #147, merge commit 40bc5f6), and since 2026-12-25 all of Phase 3A and 3B (PR #180, merge commit d469d02a), and on 2026-12-26 Increment 3A.13 (PR #188, merge commit 707c27d2). New work branches from `main`.
**Order of work** (D-747, D-749, changed by D-754): step 1, the fixes, one pull request into `phase-3a`; the charter, NS-10; step 2, `phase-3b` into `phase-3a`, with every job; E, JUNO's own engine and then OpenCode's removal (3A.9, 6 build days), and the dependency list (3A.10); A, Setup survives a bad network (3A.11; done); B and C, a level on every machine (3A.12; done); step 3, the merge into `main` with the publishing (done). **STOPPED there, as ordered, with the report.** Step 4 (B-616, B-615) was Increment 3A.13, below.
**Never ask the operator to update his system or to run a proof** (D-749). No pull request waits for him.

## The director's seven points of 2026-12-26 (D-776): before Phase 4

One pull request each, in order: (1) providers and keys, (2) attachments, (3) start, (4) deleting conversations, (5) Blood Browser, (6) several keys, (7) long answers. Publish after 3 and after 7. 8 build days from 2026-12-26. Then Phase 4 (not begun; no Phase 4 plan is in the repository).

**Point 1, providers and keys (D-777 to D-782).** NOT PROVEN: no real key of any provider was tried (B-778); Windows is proven by CI's tests of engine `open`, not by the published JUNO, which comes after point 3. Done: "Another provider" in the app's key screen; NVIDIA, Cohere, Cloudflare, OpenAI, DeepSeek, Mistral, Ollama and LM Studio; one small question with a tool call says whether a model works. Parameter added: `engine.open.provider_trial_seconds`. Service API 1.26.

**Point 1 is merged** (#190: merge commit db9ff60a into `main`, pinned head bcb3f963, verify 52030577128 third attempt, north-star 52030577059, 94 check runs green, review MERGE). It went into `main` by mistake: its publish run 52042363553 was cancelled before its publish job, so the release `next` is unchanged; do not re-run it. Point 2's pull request goes into `phase-3a` and brings db9ff60a there.

**Point 2, attachments (D-783 to D-785).** Attach by button, drop and paste in the app, first message too; pictures, PDFs, text and code, Word and Excel. Tried with the real Claude Code on Linux and with scripted models on engine `open`. NOT PROVEN: Windows with the published JUNO (after point 3), the drop and paste in the real window there, and any real provider's handling of a picture or PDF. Parameters added: `service.attachments.file_bytes`, `picture_bytes`, `most`, `text_bytes`, `read_seconds`, `engine.open.picture_models`. Engine contract 1.9, Service API 1.27.

**Point 2 is merged** (#191 into `phase-3a`: merge commit 6919aedc, pinned head 1b4dbd32, verify 52053394328 second attempt, north-star 52053394322, 49 check runs green, review MERGE; a fresh reviewer first said DO NOT MERGE on two faults, both mended). CI on `phase-3a` for the merge commit: verify 52059922298, green. The hang guard of the attached-files test in `claude-code.real.ts` comes from run verify 52048957436 (reviewer's late note).

**Point 3, start (D-786 to D-792).** His click shows a window at once that says what happens and says a failure with a way on; a second click brings it forward; the service no longer waits for the engines' self-test, whose thrown-away journals are no longer flushed. Measured on CI's Windows (run 52066681726), x64 and ARM64: a window after 0.08 to 0.2 s (published JUNO: a blank window after 0.6 s); his conversations after 3.1 to 3.2 s and 3.4 to 4.5 s (published: after the whole start, about 18 to 21 s); an AI ready after about 8 s and 10 to 11.5 s, so the 8 s aim is missed on ARM64; with an update waiting 17 to 21 s (published: 22 to 37 s). Parameter added: `service.up_poll_ms`. Service API 1.28. NOT PROVEN: why his first click did nothing. What is shown: the published window is blank for the whole start, every word the start said was thrown away, and with a waiting update a whole update ran unseen before any window. No start after a restart of the computer was tried.

**Point 3 is merged** (#192 into `phase-3a`: merge commit c05a4dde, pinned head 7d63f30b, verify 52905582495, 48 jobs green, north-star 52905582510; review DO NOT MERGE on ca25bb83 (closing the start window halfway through an update; D-792), then MERGE). The publication of points 1 to 3 is #193, `phase-3a` into `main`; its own record says how it went.

**Point 4, delete and rename conversations (D-794 to D-796).** The app renames a conversation, deletes one, several or all of a project's, with one question that says undo ends. The journal could do it: nothing of the spec had to change. NOT PROVEN: Windows with the published JUNO and its real window; the real Claude Code (its test runs in CI's real-programs job). Engine contract 1.10, Service API 1.29. No parameter added. Not merged before #193 is in `main`.

**Points 1 to 3 are published** (#193, merge commit 725b3a80, pinned head 599e1b7d, verify 52964146833 and 52964139262, north-star 52964146824; publish run 52988117886 green). Before it, into `phase-3a`: #195 (merge 43384265, head 475a9283, verify 52917320820) and #196 (merge 599e1b7d, head 27cdf43d). After it: #197, and #198 (D-797; merge 1de0af14, head f6279d73, verify 53025431283 second attempt, north-star 53025431358, review MERGE).

**Point 4 is merged** (#194 into `phase-3a`: merge commit f508ecbb, pinned head c75f191c, verify 53007089446 second attempt, 48 jobs green, north-star 53007088446, review MERGE).

**Point 5, Blood Browser (D-798).** Both engines offer `ReadPage`, which reads a page after its scripts ran: text, Markdown, HTML, links, chosen data, a screenshot, a PDF. Tried with the real program in the real Linux sandbox. NOT PROVEN: Windows and the published JUNO; its links and chosen data on Windows (B-824). Parameters added: `web.reader.on`, `seconds`, `bytes`, `most_pages`, `pause_ms`, `chars`, `other_sites`. Flag for the director: MPL-2.0 data inside its binary (D-798).

**Point 5 is merged** (#199 into `phase-3a`: merge commit 40df5bad, pinned head 58917979, verify 53045300029, 49 check runs green, north-star 53045300017 and 53052182848; review DO NOT MERGE on an earlier head (saving a screenshot or PDF was refused), MERGE on 58917979; on the merge commit verify 53052320481). B-824 is closed: the real Blood Browser passed in CI in JUNO's own container on Windows Server 2022 and 2025 with every format, and with the real Claude Code. NOT PROVEN: the published JUNO on Windows (after point 7), Windows 11 x64. For the director: MPL-2.0 data inside the program's binary (D-798). **Edge trial (report only, nothing built):** driving Windows' own Edge through a pipe works outside a box and is refuted inside JUNO's box on every Windows tried (runs 53052502466, 53053788918); for clicking and typing the director should not plan on it.

**Point 6, several keys (D-799).** Any number of named keys for a provider; from an open conversation two clicks change the one in use; it shows which is in use and which reached its limit; at most four characters of a key are shown. Tried with scripted providers and the app in a real browser. NOT PROVEN: a real key or a real provider's limit; Windows with the published JUNO (after point 7). No parameter added. Service API 1.30.

**Point 6 is merged** (#200 into `phase-3a`: merge commit 11685f40, pinned head 380e1022, verify 53074461051 (49 jobs green), north-star 53074461079, review MERGE; on the merge commit verify 53079601714).

**Point 7, long answers (D-801).** The app reads an answer fully as Markdown (CommonMark, tables, tasks), reads each block in the direction of its words, has copy buttons on code and answers, and its window fits the screen. Tried in a real browser with twenty long answers written for the test, half-written ones and a conversation of 300 turns. NOT PROVEN: Windows with the published JUNO (after this is published), answers of a real model of his, the copy buttons in the real window. No parameter added.

**Point 7 is merged** (#201 into `phase-3a`: merge commit bd332371, pinned head b89add37, verify 53103881607 (second attempt), 50 check runs green, north-star 53103881603; review MERGE. CI on a Mac found a fault after the fifth review round, and its mend had a sixth: one more than CLAUDE.md §6 allows, for the director). First attempts failed outside point 7 (B-846, B-847).

**Where to go on:** the publication of points 4 to 7 into `main`, the proof on Windows with the published JUNO, and the report.

## Phase 3A, Increment 3A.13: what his first use showed (D-764 to D-775; done, #182 to #185, #187, #188; published)

The director's order of 2026-12-25, limit 6 build days from that day: nine items, one pull request each into `phase-3a`, then one into `main`, which publishes. In order: (1) held commands, (2) Claude keeps its conversation, (3) undo and EPERM, (4) Gemini's silence, (5) `npm install`, (6) a secret file for his own server, (7) git in JUNO's own container, (8) web search for every model, (9) a model knows its name. Then the proof end to end on a clean Windows on both engines, the publishing, an installed JUNO updating itself from the public address, the report, STOP.

**Four pull requests carry items 1 to 4, one each; #187 carries 5 to 9, the README and the proof.** The proof (`scripts/clean-machine/shop.mjs`): a small shop's whole day on an installed JUNO, on both engines, with the real Claude Code: install a package from the real registry, run the server with its secret file, edit, test, commit, undo, stop, go on, start JUNO again, go on. It passes on a clean Windows Server 2022 and on Windows 11 ARM64, held by Microsoft's sandbox and by JUNO's own container, on both engines (run 51921747851, 2026-12-26). It passed on Linux by hand, and on Windows Server 2025 on a branch made for trying (run 51910426286, that job of it), before the last changes; no job runs it on Server 2025 but the one from the public address, and none on Linux. NOT PROVEN: Windows 11 on x64, which GitHub gives nobody, and Windows 10.

**Item 7, git in JUNO's own container (D-773): merged.** Windows refuses the named right; git works on a drive of the container's own instead, with every attack still failing. A commit in his name is tried on Windows 11 ARM64, Windows Server 2025 and Server 2022, and in Microsoft's own sandbox on Windows 11 ARM64. A project on another drive than Windows' own is held by JUNO's own container also where Microsoft's sandbox holds the rest, since that one keeps git from other drives; if he may not change the rights there, Microsoft's holds and git alone fails.

**Item 9, a model knows its name and provider (D-772): merged.**

**Item 8, web search for every model (D-771): merged.** Both free services answered JUNO's own code live on 2026-12-26. Parameter added: `engine.open.search_services`.

**Item 6, a secret file for his own server (D-770): merged.** Tried in Linux' sandbox with a server that reads it, and an AI's box that cannot; on Windows by the proof.

**Item 5, `npm install` (D-769): merged.** Tried in Linux' sandbox with npm and its real registry on both engines; on Windows by the proof.

**Item 4, a provider that goes silent (D-768): merged.** Tested on real connections with a provider that answers once and then goes silent. NOT PROVEN: the cause on his PC, and a real Gemini; JUNO's log will tell the next time. Parameters added: `engine.open.connect_seconds`, `engine.open.first_seconds`, `engine.open.silent_retries`, `engine.open.silence_told_seconds`, `engine.open.line_check_seconds`.

**Item 3, undo of a held file (D-767): merged.** Tried on real Windows (x64 and ARM, drives C: and D:) with files held by another program, read-only, and with a container's rights. NOT PROVEN: which program held `hello.txt` on his PC.

**Item 2, a conversation goes on (D-766): merged.** Tried with the real Claude Code and JUNO's own engine: a stop, a held call, a restart, a lost record. Parameter added: `service.handoff.context_percent`; `service.handoff.summary_bytes` is 262144 now.

**Item 1, held commands (D-764): merged.** PR #182, merge commit 7d727233, pinned head 6d9b1f8f, CI runs 51864944539 and 51872337329 (88 checks, all green), review MERGE in round 3. Tried with the real Claude Code and JUNO's own engine on Linux. On Windows, in JUNO's own container, by the proof.

**Items 5 to 9, the README and the proof: merged.** #187 (D-769 to D-775): merge commit 1b687227, pinned head 4db8de75, run 51921747851 (48 of 48; four Mac jobs asked for again up to three times, GitHub had no Mac free) and the North Star check, review MERGE on that head. It went through more small reviews than five, each on the mend of the one before; the last three found no blocking fault but a red job, mended.

**The update, tried before the publishing:** the JUNO that is public now (d469d02a), used as a person uses it on a clean Windows Server 2025, Windows 11 ARM64 and Linux, took the one to come: the project, its packages, the settings, the key and every line of both conversations stayed, an edit from before was undone after it, both conversations went on (run 51931750775).

**Into `main`, and published:** #188: merge commit 707c27d2, pinned head 47d5da22, run 51943749069 (48 of 48, the second try for three Macs), review MERGE on that head. `publish.yml` on the merge commit: run 51952816501, 54 of 54, five tries, each for Macs GitHub had not free. It published 707c27d2 and set it up from the public address on clean Linux (both processors), macOS, Windows Server 2025 and Windows 11 ARM64; the two Windows machines also did the shop's day on both engines.

**An installed JUNO updated itself from the public address** (run 51971560760, 2026-12-26, Windows Server 2025, Windows 11 ARM64 and Linux): the JUNO published before (d469d02a), used as a person uses it, found 707c27d2 by itself, fetched it and put it in place when it was opened again. The project, its packages, the settings, the key and every line of both conversations stayed, an edit from before was undone after it, and both conversations went on. With it ends what step 3 below names as not proven: the tag `next` stands at 707c27d2, looked at the same day. NOT PROVEN: the same on macOS, and as a job of every publication (B-772).

**Items 2, 3 and 4: merged.** #183 (D-766): merge commit 29a76131, pinned head 29501d33, runs 51881028536 and 51889732432, review MERGE in round 4. #184 (D-767): merge commit 289717d0, pinned head 47e1bd0d, runs 51885538438 and 51902144602, review MERGE in round 3. #185 (D-768): merge commit 6de2bb7b, pinned head fa589af7, run 51889956269, review MERGE in round 2 and for the mend after it. Every job of the full run was green on each head. **#186 is closed without a merge:** its commits (items 5 and 6) are in #187, reviewed on both. On `phase-3a` after these merges: #183's run 51906216846 is red in one of its jobs, a test cut off by its guard on a slow Windows machine (mended in #187, D-774); #184's and #185's runs were cancelled before they began, since #187's merge holds both. That merge's own run was cancelled too: its tree is the one run 51921747851 passed on, and #188's run reads it again.

**For the director:** the kernel specification (§8.3) says a command written by a model that parks at `integrity_floor` is never overridable. His signature on exactly that command now opens it, on the director's order (D-764), as it has opened a listed command since D-521. No Override does. The text of §8.3 could say so.

## Phase 3A, Increment 3A.9: JUNO's own engine (D-757; merged, #173; OpenCode's removal merged, #174)

**NOT PROVEN:** a real provider on the internet: none is asked in the tests. Gemini's and Anthropic's own forms, for paid keys, are tested on scripted answers only.

**Done:** every model but Claude on the operator's plan runs on JUNO's own loop, inside JUNO's own process; only commands run in the box. All tools pass the one kernel door. The whole acceptance of engine `open` passes on it in Linux' real sandbox: skills, agents, tool servers, plugins, systems, undo, a restart, a stop, and the attacks from a command. The app shows an answer as it is written and the model's steps, and takes his words while the model works.

**OpenCode is removed** (D-758), and nothing of JUNO needs it. On the same 24 tasks with a real small model JUNO's own engine had done 24, OpenCode 22, in less than half the time and tokens (`docs/evidence/phase-3a-9-engine.md`).

**Parameters added:** `engine.open.clear_percent`, `engine.open.command_look_seconds`, `engine.open.command_most_seconds`, `engine.open.command_seconds`, `engine.open.context_tokens`, `engine.open.file_bytes`, `engine.open.found`, `engine.open.keep_percent`, `engine.open.line_chars`, `engine.open.output_told_tokens`, `engine.open.page_bytes`, `engine.open.page_seconds`, `engine.open.read_lines`, `engine.open.repairs`, `engine.open.result_chars`, `engine.open.retries`, `engine.open.retry_seconds`, `engine.open.search_seconds`, `engine.open.search_skips`, `engine.open.shorten_percent`, `engine.open.stall_seconds`, `engine.open.wait_seconds`, `service.view.partial_ms`.

## Step 3: into `main`, and the public download (D-761 to D-763; done, #178 and #180)

**NOT PROVEN:** a second publication over the first: the archives of the JUNO before, the moved tag, and an installed JUNO that updates itself from the public address (B-745).

**Done:** `main` publishes JUNO at `https://github.com/khashayarjavi/juno/releases/tag/next` after every test is green, by one job that alone may write, with the licence text of every part in each download. Clean machines then set it up from there: Linux on both processors, macOS, Windows Server 2025, and Windows 11 on ARM64.

**For the owner:** JUNO itself has no licence (D-761 item 7).

## Phase 3A, Increment 3A.12: a level on every machine (D-760; merged, #177)

**NOT PROVEN:** Windows 10, and any Windows on a person's own computer: no free machine has them. On CI, Basic is a machine with its sandbox taken away.

**Done:** Windows without Microsoft's sandbox holds an AI's program in JUNO's own container, at level Strong by its attacks. Basic works on every system: engines run, and every command waits for his yes. A clean machine is set up, used and cleaned at each level.

**For the director:** the approval key on Linux and macOS at Basic (D-760 item 8); `git commit` in JUNO's own container (D-760 item 10).

## Phase 3A, Increment 3A.11: Setup on a bad network (D-755; merged, #176)

Done: resumed downloads for Setup, updates and Claude's programs; the system's proxy; Claude's programs as a part of their own, fetched later by themselves; the whole JUNO in one file per system; the tries on a bad network and the clean machines without one. Open: B-717 to B-719.

## Phase 3A, Increment 3A.10: the dependency list (D-759; merged, #175)

**NOT PROVEN:** the check reads the code, so a program whose name is put together while JUNO runs would escape it.

**Done:** `docs/outside.json` names every outside thing, and CI fails on one that is missing. Packages come from a git address without git, on every system; tried by hand on GitHub and GitLab. Each clean machine sets JUNO up without Claude first, and works in it to the uninstall.

**For the director:** npm, in the download since 3A.7, is under Artistic-2.0, which rule 13 does not name (D-759 item 5).

## Phase 3A, after 3A.8: the fixes (D-747 to D-753)

**NOT PROVEN:** Claude's shared sign-in. Every project's box still reads and may change that one file, since Claude Code itself renews it there, so a program could spoil the sign-in for the others, or send it through Claude's own address (B-617). The variable that keeps the sign-in apart from the rest is not in Claude Code's documents; the pinned version honours it, and the real program is tested with it on every change.

**Done:** kernel specification 0.7.1 is in, and the doctor says whether anchors are kept only on this computer or also off it. JUNO no longer freezes when its journal's folder is deleted (B-693). An undo keeps the operator's bytes on the disk before it changes the first file, or refuses (B-594). Each project's box has a home of its own (B-691), attacked through both real engines. Setup and updates check the room on the drive first and say how much is needed and where, and JUNO warns before its journal's drive is full.

**Parameters added:** `service.room.warn_mb`, `service.room.stop_mb`.

## Phase 3B, the desktop app (D-1000 to D-1021; plan: `docs/plans/phase-3b-desktop-app.md`)

**NOT PROVEN:** the operator has not used the app; his week with it (3B.7) is the exit gate. No real model has answered in it. His key's own prompt opened from the app is proven in parts only. Words come a message at a time (B-1003). The service's own sentences are English under a Farsi one (B-1002), and no Farsi reader has judged the words. A Linux without WebKitGTK 4.1 opens JUNO in the terminal (B-1037). While an update is put in place nothing is on the screen (B-1037).

**Done:** the app on Windows, macOS and Linux: one click opens it; projects, conversations side by side, changes with undo, approvals in a window of their own, models and keys, the library, the control room, the first start; English and Farsi, light and dark. Setup brings it. JUNO's own Persian font comes with it (D-756). Accepted by the director (D-747).

| PR | Merge commit | Pinned head | CI on the head | CI on phase-3b | Verdict |
|---|---|---|---|---|---|
| 150 (3B.0) | `d8ba76b` | `6733f22` | green, 8 jobs | run 51516904496 | MERGE, round 1 |
| 151 (Service API 1.16) | `a589ef4` | `99d2f39` | green, 8 jobs | run 51516927183 | MERGE, round 1 |
| 152 (3B.1) | `aa22b22` | `30b6ea6` | green (run 51494171746) | run 51520040201, green | MERGE, round 1 |
| 153 (Service API 1.17) | `106553a` | `e873a21` | green (run 51520112376) | run 51529108134, green | MERGE, round 2 |
| 154 (3B.2) | `56f8ad9` | `68b96cc` | green, 8 jobs | run 51526550785, green | MERGE, round 1 |
| 155 (3B.3) | `b831a14` | `de8dc9b` | green (run 51521617100) | run 51565086756, green but for macOS, which no machine took | MERGE, round 1 |
| 156 (3B.4) | `4ccff94` | `54a0ebd` | green (run 51525000249, its macOS app job on one re-run) | run 51567232999: the Windows app job failed on a race in a test, mended in 157; no machine took macOS | MERGE, round 2 |
| 157 (Service API 1.18) | `4e34532` | `4f4ec0a` | green (run 51565152501, its macOS app job on one re-run) | run 51578118038, green but for macOS, which no machine took | MERGE |
| 161 (3B.5) | `7db6e2a` | `3133525` | green (run 51568580748, its macOS app job after several re-runs: one failed on a race in a test, mended in 164; the others found no machine) | run 51631641839, green but for macOS, which no machine took | MERGE, round 4 |
| 163 (phase-3a taken in) | `aae249e` | `c4abdb7` | green (run 51589531739) | run 51631741738: the Linux app job failed on a race in a test, mended in 164; no machine took macOS | MERGE, round 3 |
| 164 (3B.6, the window) | `b8332e0` | `e1a9f7f` | green (run 51607416937, its macOS app job on a re-run) | run 51631776179, green | MERGE, round 3 |
| 165 (3B.6, last mends) | `82ef0a6` | `cda7c93` | green (run 51632870355, its macOS app job on a re-run) | run 51644233384, green but for macOS, which no machine took | MERGE, round 2 |
| 167 (phase-3a taken in: 3A.7, 3A.8) | `c571344` | `38bcdeb` | green (run 51656193479) | run 51662399105, green | MERGE, round 1 |
| 168 (3B.6, approval, `juno app`, first start) | `1ae3ebe` | `b92c17f` | green (run 51664130154, its macOS app job on a re-run) | run 51675150150: the Linux app job failed on a race in a new test, mended in 169; no machine took macOS | MERGE, round 2 |
| 169 (3B.6, the app in the setup) | `67aacb1` | `aca64ca` | green (run 51676276805) | run 51682481177, green on its second attempt | MERGE, round 3 |

## Phase 3A, Increment 3A.0: the proof (D-673 to D-678)

**NOT PROVEN:** Windows 11 on x64; OpenCode inside the sandbox on Windows; JUNO's own kernel judging there (a stand-in rule answered). The whole list, and every attack with its result on each system, is in `docs/evidence/phase-3a-0-runs-anywhere.md`.

**Done:** the real Claude Code works inside Windows' own sandbox on Windows 11 ARM64; it and the real OpenCode do on macOS and Ubuntu. An ordinary Next.js project builds inside on all three. No administrator is needed on Windows or macOS. macOS has two holes that 3A.4 must close.

## Phase 3A, Increment 3A.1: the platform contract (D-680, D-681)

**NOT PROVEN:** Windows and macOS have no driver yet (3A.2), so JUNO does not start there. 24 files still name Linux, WSL or Docker; each is listed with the increment that ends it.

**Done:** `packages/platform`: the contract, its conformance suite, and the Linux driver, which holds today's code. Every other package asks it. `test/lint/platform-names.test.ts` fails on a new name elsewhere. Nothing the operator sees changes; no parameter was added.

## Phase 3A, Increment 3A.2: the core on every system (D-682, D-683, D-686, D-687)

**NOT PROVEN:** Windows 11 on x64 (GitHub's Windows 11 is ARM64). JUNO as a whole does not start on Windows or macOS yet: engines, tool servers and setup are 3A.5 to 3A.7. The sessions' own suite (`packages/mediated`) needs undo without a container, so it runs there from 3A.3 on. Eight test files are about means Windows does not have; `test/support/unix-only.ts` names each with why. Anchors do not go over SSH from Windows (B-525).

**Done:** drivers for Windows and macOS. The kernel, journal, settings, stores, locks, service, model router, packages and terminal app pass their suites on Windows 11, macOS and Linux (`verify-native`). A journal written on one system verifies on another. Names that differ only in letter case, long paths, reserved names, links and junctions, and Persian names each have a test. No parameter was added.

## Phase 3A, Increment 3A.3: undo without containers (D-684, D-685, D-690)

**NOT PROVEN:** Windows 11 on x64. On macOS and Linux the undo's program is held by Node's permission rules, which are weaker than the container (D-684). Between the last look at a file and its replacement an instant is left in which the operator's own save could be lost (D-685). A project of another account, as in today's installation, still uses the container.

**Done:** checkpoints and undo work in the operator's own folder, for edits, writes and commands, with no Docker. An undo never takes away a change the operator made since: it shows the lines and asks. The sessions' own suite (`packages/mediated`) now runs on Windows 11 and macOS too. Three faults of Windows were found that way and fixed: an undo could not put back a file JUNO itself held open; two parts of one JUNO had two names in the lock table; and `..` after a link leads elsewhere there, so JUNO refuses it. The list of every place that still assumes Linux, for 3A.5 to 3A.7, is `docs/evidence/phase-3a-linux-assumptions.md`. New parameter: `checkpoint.runs_in`.

## Phase 3A, Increment 3A.4: confinement and protection levels (D-688, D-689)

The director has read the proof and accepts D-673 to D-676 (D-698).

**NOT PROVEN:** Windows 11 on x64, as on the operator's PC. The engines do not start through the sandbox yet: that is 3A.5, so nothing an AI does today is held by it. The sandbox on macOS stops no program from using the machine's time or memory. Linux stays at Medium.

**Done:** what a program leaves running in the macOS sandbox is now ended, and JUNO is told once none is left (D-704, B-567). Two reviews found four things open to a held program on macOS: the person's Terminal windows, Homebrew's data, the words and environment other programs were started with, and the disk by its other name. All are closed, each with an attack on a real Mac (D-710, D-711). JUNO finds at every start how strongly it can hold an AI's program, by trying: it starts a small program of its own in the system's sandbox and lets it attack decoys. Windows and macOS give Strong; a machine whose sandbox does not hold gives Basic, with the reason. The level is shown in the app, when a project is added and in what the operator approves; an approval given at one level does not cover a lower one. At Basic only commands approved word for word run by themselves. 3A.0's attacks are permanent tests (`verify-confinement`), red below Strong.

## Phase 3A, Increment 3A.5: the engines (D-706 to D-709, D-712 to D-716, D-720 to D-728)

**NOT PROVEN:** Windows 11 on x64. A real sign-in of Claude in the box, and a real model: in CI the model is scripted. The public anchor repository over SSH from Windows (B-525). At level Basic no engine starts until 3A.7 can ask an administrator (D-682). Linux without JUNO's own account has no sandbox yet.

**Done:** the real Claude Code and the real OpenCode work through JUNO inside the system's own sandbox. Each has one way out, to JUNO, which opens its provider's address and nothing else. A program an allowed command starts gets at no file outside the project, no secret file, git's settings, another program, another port or another host (`attack-acceptance.ts`, through each engine). `/server` runs a project's own web server closed in, and the browser reaches it (D-709). Claude signs in inside the box (D-712). A held program reads only the packages that are on in its project (D-713).

**Review:** round 1 on 5e31c15 said DO NOT MERGE on two findings, both mended: a command could have OpenCode load a plugin of its own (D-722), and a closed folder in a project stopped all work there (D-724). An attack #141's third review asked for found that macOS copies a folder whole with the secret file in it; closed (D-723). Round 2 on f44df6c said DO NOT MERGE on one: OpenCode reads its plugins anew after an hour of rest, before JUNO looked; mended (D-722). On 0b590ef 23 of 25 jobs were green; the two with the real AI programs on Windows failed in tests' own clean-up and in one check of Unix file modes (B-642), mended. Round 3 said MERGE on 09afab2; its Windows job with the real OpenCode then found a fault of JUNO's own: after a real task the clean-up of its scratch folder could end the service on Windows. Mended (`folderRemoved`). Round 4 said MERGE on 1f527f7; merged.

**Parameters added:** `engine.claude_sdk.hosts`, `project.kept_paths`, `project.server.script`, `project.server.hosts`, `project.server.start_seconds`, `project.server.lines`.

## Phase 3A, Increment 3A.6: tool servers and plugins (D-717 to D-719)

**NOT PROVEN:** Windows 11 on x64. A real tool server of somebody else's: the ones tried are JUNO's own test packages. Python servers in the sandbox (B-624). In WSL and on Linux all of them still share one account, and JUNO says so.

**Done:** on Windows and macOS each tool server's and each plugin's program runs in a sandbox of its own, with its own folder and key and only the internet addresses its package names and he accepted; each is attacked from inside (`own-box.test.ts`). Where nothing can hold a program JUNO starts none and says why. Going back a version counts for each project. No parameter was added.

**Review:** round 1 on 75ac2ef said DO NOT MERGE on one finding: a package that names no internet address could end JUNO's service by trying the box's own bridge. Mended, with a test; so are a frame no bridge sends and the folder MXC's program starts in. The rest are B-648 to B-650. Round 2 said MERGE on 8c07446; its notes are B-658 to B-660.

## Phase 3A, Increment 3A.7: setup, update, uninstall, and the move from WSL (D-729 to D-736)

**NOT PROVEN:** Windows 11 on x64, as on the operator's PC: GitHub's x64 Windows is a Server without the sandbox, so it is tried there at level Basic only. A real download from the internet: nothing is published before the merge into main (D-735). Windows Hello's own window in a new installation. The move from a real WSL on a real Windows: the old installation is read and removed on a real Ubuntu, the Windows half is tried with stand-ins.

**Done:** one pasted line and one question set JUNO up for one person, with no administrator but on a Linux that needs a profile for its sandbox (D-733). It updates itself (D-734), and uninstalls whole. Projects are worked on where they lie (D-729). Linux holds an AI's program at Strong with bubblewrap (D-730). `juno move` brings an old JUNO's projects, settings, keys, packages and journal over (D-736). CI packs the downloads (`pack`) and uses them on clean machines of each system (`verify-clean-machine`, 3A.8 item 1).

**Review:** round 1 on fe6da6e said DO NOT MERGE on three findings, each mended: the earlier installer read the wrong places from `/opt/juno.next`; a program that used up the watches Linux gives the person could end JUNO's service; a folder the operator keeps from change was writable beside a secret file in it. Round 2 on de289d8 said DO NOT MERGE on two more ways a held program on Linux could use the rights of its own folder: to end the service, and to have a secret file forgotten by the next box. Both are mended, with an attack for each. Round 3 on 3195450 said DO NOT MERGE on three: a link that an AI's program put in the place of a kept path opened what it leads to, outside the project, to the next AI's program (Linux; Windows is closed against the same); and a pipe put in a file's place, in two readings of JUNO's, could freeze its service. All are mended: a kept path is never taken where a link leads, the box's own first program looks whether each place is the one JUNO meant, and JUNO opens a project's file without waiting. The attacks are tests. Round 4 on 78fd242 confirmed them (2,493 starts beside two attacking programs, no leak) and said DO NOT MERGE on two more, about links the operator made himself: a program could take away a link with a secret's name, and the next one could read what it had led to; and a kept path that led to nothing yet, or through a second link, let a program choose what his git runs. Both are closed on the three systems, with the attacks (D-741); so are a program's own folder that it spoiled, and a planted link to the whole project. That test showed that Windows points each held program at a folder for temporary files that nobody made; the box now gives it JUNO's, and Windows PowerShell a place for its own files, which it had put into the project, where an undo took them for the AI's work (D-743, D-744). Round 5 on b6f8b2d, the last the rules allow, said DO NOT MERGE on two, both in what was new since round 4: a program that closed the folder above a secret made JUNO forget it (D-741), and JUNO's clearing away of earlier boxes' folders on Windows could be led through a link (D-744). Both are mended, each with its test; the first fails without the mend, and both ran on a real Windows 11. CI then met a journal write that a scanner of Windows' own stood in the way of; JUNO tries again now (D-745). The operator allowed a sixth review (a tap on 2026-12-24): on 654a29e it confirmed the first mend with 12 attacks and said DO NOT MERGE on the second, because another JUNO process does not see that a program is alive in Claude's folder; tried on a real Windows 11 and mended (D-746). He then allowed up to three more; the seventh said MERGE on 4e90be0. After it only the name of a variable in a test changed, which a structural check took for a walk of the source tree. The rest are B-663 to B-673 and B-682 to B-691.

**Parameters added:** `service.stop_seconds`, `service.log_lines`, `update.automatic`, `update.check_hours`.

## Phase 3A, Increment 3A.8: acceptance (D-737 to D-740, D-742)

**NOT PROVEN:** what 3A.7 names. In the clean-machine try the models are scripted, and Windows' own question about the key is answered only in the real-window check, where no AI runs.

**Done:** item 1, CI sets the packed JUNO up on clean Windows, macOS and Linux machines and uses it there: a project, a real edit on each engine, a denied call, undo, a skill, the invented system, a restart, the uninstall (`verify-clean-machine`). Item 2, the scripts that installed JUNO into WSL are gone (D-737). Item 3, one page for all three systems (D-739).

**Parameters removed:** `install.service_start_seconds`, `project.import.max_bytes`, `project.import.git_seconds`, `app.windows_link_seconds`, `app.windows_link_poll_ms` (D-738). None was added.

**Review:** round 1 on e26b58e said DO NOT MERGE on one finding: the Setup of the JUNO on his PC brings its folder to GitHub's `main` first, so once this is there it would have broken the JUNO he has without a word. Mended (D-742): it is put back and says how the new one is set up; the real old Setup is run against it in CI. The rest is B-674. Round 2 on e704aac said MERGE; its notes are B-675 to B-679. The clean Windows 11 then showed an undo that gave back nothing, mended in 3A.7 (D-743, D-744). Round 3 looked at what changed since and said MERGE on 384f09f; its notes are B-692. After it only what 3A.7 brought and these records changed.

The history before the North Star (Slices 1 to 2, every merge record up to PR #101, and the work of PR #102) is archived word for word in [`docs/history/STATE-slices-1-to-2.md`](docs/history/STATE-slices-1-to-2.md) (D-482).

## Phase 0, Reset: done, accepted by the director (2026-12-13)

Increments 0.1 to 0.5 merged as PRs #103 to #107 (main `67890e6`); their records are under "Merge records" below. The open "For the director" item of 0.4 (the Claude Agent SDK's licence) is ruled by R1 (D-506).

## Phase 1, the JUNO agent, terminal: done under NS-7 (2026-12-22)

Increments 1.0 to 1.12 and the field fixes after them merged as PRs #108 to #124 (main `779df61`); their records are under "Merge records" below. The exit gate is met by the operator's decision NS-7 (`spec/north-star.md` §8), word for word:

> Testing. The operator: "for now i will be delaying the testing to later in the build". Approved form: a try of about 10 minutes on his PC at the end of each phase, and the full week of real use once the desktop app exists. Phase 1 closes on his use of 2026-12-22: he added a real project on his PC, and Claude answered in it.

The week of real work is now Phase 3's gate (`spec/roadmap.md`).

## After the operator's try on 87be211: the director's Part 1 (D-698 to D-703)

**NOT PROVEN:** nothing of this ran on the operator's PC. His own cause is inferred: the same fault was reproduced on 87be211's code with a slow anchor, on the real Claude Code. On the real OpenCode that code only waited about 27 s. The models are scripted (D-002), and the slow and unreachable repositories are stand-ins on the test machine.

**Done:**
- Item 1 (D-699): no call waits for the network. Anchors are kept on this machine first and copied to the public repository in the background; a contradiction still stops every session. Parameters: `anchors.copy_seconds`, `anchors.copy_retry_seconds`, `anchors.copy_stop_seconds`.
- Item 2 (D-700): a call whose asker has gone is withdrawn: shown and journalled as a denial, and it costs the next call nothing. A parked call tells the model that it is parked.
- Items 1 and 2 on the real Claude Code and the real OpenCode, with a slow and an unreachable repository: `packages/runner/test/anchor-acceptance.ts`, in `verify-real-programs`.
- Item 3 (D-701): a malformed request, or a provider's answer with no status, no longer ends the service.
- Item 4 (D-702): a command typed at a numbered list is done.
- Item 5 (D-703): gemini-4-argon is marked as needing payment.
- Backlog: B-568 to B-589.

**Review:** round 1 DO NOT MERGE on 770686b: a public repository that answers with a file that is no anchor counted as one that cannot be reached, so a contradiction it proves was not seen. Fixed, with a test for the repository and for this machine; the rest are B-576 to B-581.

Round 2 DO NOT MERGE on cade28c: the same fault once more, with a file name in the public repository that no file system takes. JUNO now writes out only what is at an anchor's path, and looks at the repository's history at every copy. Fixed, with tests; the rest are B-582 to B-584.

Round 3 DO NOT MERGE on 4230547: the same kind again, three more ways (a second ref with the same ending, a link that cannot be made, more names than are read). The whole kind is closed now: once the repository's branch is on this machine, what git cannot read of it is a contradiction (D-699). Six kinds of push are in the test; the rest are B-585 to B-587.

Round 4 DO NOT MERGE on e676399: a full disk was then taken for a contradiction, because git has many words for it. JUNO now reads what the repository holds as git's own objects and writes nothing for it, so a full disk only delays the copies. Fixed, with tests; the rest are B-585, B-588 and B-589.

Round 5 DO NOT MERGE on 637245f: for a second or two after a start, or as long as a failed copy lasted, the clone's files were not written out yet, and `juno doctor` then said that the journal does not verify. The fetched repository now takes the clone's place only once its files are written out. Fixed, with a test.

Five rounds were used, so the pull request stopped there. The operator then allowed one more round (2026-12-23, 20:38 UTC, on a card in the build's thread).

Round 6, MERGE on 106c0be. It also ran a real upgrade from 87be211, a rollback, starts on a full disk and 1,568 malformed gateway requests. Its notes are B-599 to B-603.

**For the director:** kernel spec §3.4.1 needs your patch, in three places: "Anchored head" ("copied off the host at intervals"), "Who signs, and what counts as off-host" (the public repository as v1's place), and its closing sentence on the interval. D-699 says what each no longer fits.

Merged as PR #147:

- **PR:** [khashayarjavi/juno#147](https://github.com/khashayarjavi/juno/pull/147), merged 2026-12-23 as `40bc5f632a334f599c9030cf71e1a472ec78bf1f`, pinned to head `106c0be36861080fb44feb1bcace10898da64a27`, from main 87be211.
- **CI on the head 106c0be:** verify run 51431390026, all nine jobs green on the first attempt (verify 158925237027, verify-rootless 158925236929, verify-rootless-operator 158925236561, verify-slow 158925237046, verify-slow-disk 158925236989, verify-removal 158925237129, verify-windows 158925236817, verify-windows-app 158925237182, verify-real-programs 158925237347); north-star 158924974808, and after the description's edit 158951251567, green.
- **CI on main for 40bc5f6:** verify run 51439145970, read in the next increment's record. Main's tree equals the green head.

## Phase 2, after 2.9: the director's Part 1 (D-668 to D-671)

**NOT PROVEN:** nothing ran on the operator's PC. The locks are proven on the real Claude Code and the real OpenCode, on Linux, with a scripted model (D-002). What a stopped command may leave behind unseen is B-493; a session the kernel ends by itself still lets go at once (B-491).

**Done:**
- Item 1: 2.9's merge record is below; round 3's notes are B-484 to B-490.
- Item 2 (D-669, closes B-484 and B-485): a stopped session lets go of the project once nothing its calls started is alive, and never before. Both faults were reproduced on 1bc6845's code, and a third with them: the lock could go too early. `packages/runner/test/stop-acceptance.ts`, on both real programs, in `verify-real-programs`.
- Item 3 (D-670, closes B-487): `doctor.task_seconds` and the doctor's other two settings take effect. Before, a settings file that named one was refused whole.
- Item 4 (D-671): CI runs for `phase-3a` too.
- New in the backlog: B-491 to B-508. No parameter was added.

**Review:** round 1 DO NOT MERGE on 3982dfd: a program that keeps handing itself on to a new process was missed, so the lock went too early. Fixed, with a test on both real programs that fails without the fix; the rest are B-497 to B-502.

Round 2 DO NOT MERGE on 6e639db: the same fault with thousands of new processes a second, when process numbers are used again within one look. Fixed, with a test; the rest are B-503 to B-506.

Round 3 DO NOT MERGE on 46ac8f3: the same fault once more, with thousands of processes in the list, because the system does not read the list in one instant. Fixed, with a test; the rest are B-507 and B-508.

**CI on superseded heads:** 3982dfd and 6e639db: verify and verify-removal failed in `claude-login.test.ts`, whose cleanup waited for a launcher that was still looking for what is left; the test now ends its launcher's connections, as the others do.

Merged as PR #136. Its record is under "Merge records" below.

## Phase 2, Increment 2.9: real work on his PC (D-656 on)

**NOT PROVEN:** nothing has run on the operator's PC since the failed try, so no real tool call has succeeded there yet; Phase 2 stays open until one does, on each engine (D-657). In CI the models are scripted and the sign-in is not a real one: Anthropic's and Google's own answers are not tried. JUNO Setup's end with a passing real task is proven in two halves, Setup with a stand-in's answer and the task on the real programs (B-474).

**Done:**
- First commit: the director's patch (NS-9, Phase 3A's plan), verbatim. Then 2.8's merge record and review notes.
- Item 1 (D-659): the guest hook and JUNO's own Claude sessions work side by side; each call is judged once and journalled once; a borrowed conversation id gains nothing. Upgrading repairs his PC.
- Item 2 (D-658, closes B-201): the real Claude Agent SDK, Claude Code and OpenCode run every acceptance in CI, in `verify-real-programs`, beside the guest hook. On 9683aed all 11 of Claude Code's tests fail.
- Item 3 (D-667): JUNO Setup and `juno doctor` ask each engine for one real task. Service API 1.13.0; parameter `doctor.task_seconds`.
- Item 4 (D-660): changed instructions reach the running conversation.
- Item 5 (D-663): a failed or empty turn says why and what to do; models known to need payment are marked. Engine contract 1.5.0.
- Item 6 (D-662): final token counts; cost was also counted more than once in a resumed conversation, and is not now.
- Item 7 (D-664, D-665, D-666): the screens. Item 8 (D-661): Claude Code's own memory is off. Item 9 (D-657): recorded.
- His actions: upgrading JUNO 3 (double-click JUNO Setup, Yes, and OK at the end), one more OK for each AI that did not do its real task. Choosing a model 2 (/model, its number).

Merged as PR #135. Its record is under "Merge records" below.

## Phase 2, Increment 2.8: before the operator's try (D-651 to D-655)

**NOT PROVEN:** nothing was tried on the operator's PC. The upgrade from 779df61 ran on a real Ubuntu with systemd, but these were stand-ins: Windows and its windows, WSL, his approval key, GitHub, the AI provider, the Claude Agent SDK and Claude Code (`docs/evidence/phase-2-upgrade.md`). Windows Hello's way was not run there. No real AI model has used a package (D-002).

**Done:**
- Item 0: the last merge records (2.7's CI on main, PR #133) are below; every review note of 2.0 to 2.7 was already in BACKLOG.md, checked one by one; the `queue.test.ts` failure is B-462.
- Item 1 (D-653, closes B-396): going back to a version he never turned on leaves the package off; JUNO shows what it is and asks. One rule, in the journal's replay, for every kind and every part of a system. The tests that fail on 3322c3f are in `packages/extensions/test/packages.test.ts` and `systems.test.ts`. Service API 1.12.0. `verify-windows-app` does it in JUNO's real window.
- Item 2 (D-654, closes B-462): the queue's hang guards are sized from counted disk writes, and run on the slow disk in CI.
- Item 3 (D-652): `docs/notes/extension-isolation-options.md`, for the director. Nothing is built.
- Item 4 (D-655): JUNO Setup upgrades 779df61 to this version, in `verify-rootless-operator`.
- **CI on a superseded head:** 50009f6: verify-windows-app 158077072026 hung to its limit with no log; the cause is not known (B-463).
- His actions: go back 3 (/extensions, the package's number, a number), and 1 more to turn the older version on. Upgrading JUNO: 3 (double-click JUNO Setup, Yes, and OK at the end), and none of his keys or projects again.

Merged as PR #134. Its record is under "Merge records" below.

## Phase 2, Increment 2.7: acceptance (D-643)

**NOT PROVEN:** nothing was tried on the operator's PC; no real AI model has used a package (D-002); DPBDS was not used (P2-R6).

**Done:**
- Item 1: a skill, a tool server, a plugin and the invented system in one session, on `claude-sdk` and on `open`, across a restart, an upgrade and a step back; then all removed, JUNO as it was, and the journal verifies (`packages/runner/test/phase-2-acceptance.ts`; `docs/evidence/phase-2-acceptance.md`).
- Items 2 and 3: held by `verify-windows-app` and `verify-removal`, which have run them since 2.1 and 2.2.
- Item 4: `docs/using-juno.md`, "Installing and removing".
- Item 5: the manifest's schema and the example system are with the project's files, `phase-2/for-the-director`.
- His actions, for the exit gate: install and turn on a skill 3, and a system 3; use the skill 3; remove one 4.

**Review:** round 1 MERGE on 5fc06cb; three notes fixed since, two are B-432 and B-433. A later head is reviewed again.

**CI on superseded heads:** a191b98: verify-slow-disk 157730662811 timed out in tests 2.7 does not touch, after the copy took 149 s to reach the disk (B-390).

Merged as PR #132. Its record is under "Merge records" below.

## Phase 2, Increment 2.6: systems (D-639 to D-642)

**NOT PROVEN:** nothing was tried on the operator's PC, and DPBDS was not used (P2-R6): the system in the tests is invented. No real AI model has worked from a large document: both engines are proven with scripted models (D-002). That a document reaches the model whole is proven on the real OpenCode 2.5.1, outside CI, with three signs written its own way (B-417); for Claude Code it is not. Whether a document fits is an estimate from its size (B-420).

**Done:**
- Items 1, 3 and 5 (D-639): a system is one package with parts, documents, declared version ranges, and what is not active yet with its phase.
- Item 2 (D-640, D-641): a document is not in a session until the model asks for it; then the whole of it, or none, with a model named where it fits.
- Item 4 (D-642): an upgrade keeps where it is on, its keys and his approvals, and shows each part that changed. A package cannot bring settings of its own yet (B-421).
- Item 6 and done when: `packages/runner/test/systems/night-watch` works on `claude-sdk` and on `open` (`packages/runner/test/system-acceptance.ts`; `docs/evidence/phase-2-systems.md`). Service API 1.11.0, package contract 1.1.0.
- `verify-windows-app` installs a system, sees a document refused on a small model and given on a larger one, upgrades it and removes it, with no scripted answers.
- His actions: install and turn on a system 3, as any package; a model with room 1 (/model and its number); upgrade 2 (/install, the folder); remove 4.
- Fixed on the way, found by `verify-windows-app` on 1943549: what he typed while an answer was ending was read out of order (`/model 2` as `del 2/mo`, sent to the AI). `packages/tui/test/lines.test.ts`.

**Review:** round 1 DO NOT MERGE on a73578a: with the store unreadable, a plugin that an upgrade brought to a system was not counted as on, and an upgrade that dropped a plugin lifted its check without his word. Both fixed, each with a test; the rest are B-422 to B-426.

Round 2 DO NOT MERGE on 1943549: a part JUNO turned off for failing stayed off in another version, so a check he accepted, or went back to, did not run. Fixed: it is off in the version that failed only; the rest is B-427.

Round 3 MERGE on d62d63c, no blocking finding; its notes are B-428 to B-431. CI on it: all green but verify-removal, a 5 s timeout this increment does not touch (B-441). The head then moved with 2.5's.

Merged as PR #131. Its record is under "Merge records" below.

## Phase 2, Increment 2.5: plugins and the monotonic rule (D-633 to D-638)

**NOT PROVEN:** nothing was tried on the operator's PC, no published plugin was used, and no real AI model has worked with one: both engines are proven with scripted models (D-002). A plugin's attempt on a file or a socket is refused by Linux and is not in JUNO's journal; only what it tries over the contract is. All plugins and local tool servers share one account, so a hostile plugin could disturb another plugin's check, though never the kernel's (B-401).

**Done:**
- Items 1 and 2 (D-633, D-635, D-636): plugins run as `juno-extension` over contract 1.0.0, at four points: watch a session, add to the instructions, change how a result is shown, stop or hold a call.
- Item 3 (D-634): one combining function; every attack fails and is journalled. The one-line removals: `docs/evidence/phase-2-plugins.md`. The two plugins of `packages/runner/test/plugins` work, and are stopped, on `claude-sdk` and on `open`.
- Items 4 and 5 (D-637, D-638): what a failure means; the order. Service API 1.10.0.
- The rootless jobs prove that a plugin's process reads neither the journal nor a key (`packages/extensions/test/tool-servers.rootless.ts`).
- `verify-windows-app` installs a plugin, sees its words and its denial, and removes it, with no scripted answers.
- His actions: install and turn on a plugin 3; let a held call pass 1 (type resume); turn one off 3 (/extensions, its number, a number).

**Review:** round 1 DO NOT MERGE on 41392cd, two findings, both fixed: after a switch to another engine the plugins were sent a session's words as if nothing sensitive had been read; and an old version's failures could turn off a version he had just accepted (`packages/service/test/plugins.test.ts`, `packages/extensions/test/plugins.test.ts`).

Round 2 DO NOT MERGE on 94bb69b: the first fix judged earlier work by the project's grant now, so a trust level lowered before the switch hid what had been read. Fixed: it is what the kernel holds of each earlier run.

Round 3 DO NOT MERGE on a28c640: a call he let pass once, when it ran with no plugin holding it, left its "once" for a later hold. Fixed: the call's next pass spends it.

Merged as PR #130. Its record is under "Merge records" below.

## Phase 2, Increment 2.4: MCP servers (D-626 to D-632)

**NOT PROVEN:** nothing was tried on the operator's PC, and no published tool server was used: the servers in the tests are JUNO's own. No real AI model has called a tool: both engines are proven with scripted models (D-002). That a real program uses JUNO's door is proven on the real OpenCode 2.5.1, outside CI (`docs/evidence/phase-2-tools.md`); for Claude Code it rests on the options JUNO starts it with. A local server's own network and file access is limited by its account only, and all local servers share that account.

**Done (on the branch):**
- Item 1 (D-626, D-627): a local program and an https address, from the MCP specification of 2026-07-28.
- Item 2 (D-628): one door for each run, on `claude-sdk` and on `open`; the same two test servers work on both (`packages/runner/test/tool-acceptance.ts`). A call the kernel did not just allow never reaches a server (`packages/mediated/test/tool-door.test.ts`).
- Items 3 and 4 (D-629, D-630): the tools listed with a class, corrected by number, approved on Windows; a changed tool is off. `/approve` for the one call that cannot be undone. Service API 1.9.0 (`tools.*`, `grants.held`), Engine contract 1.4.
- Items 5 and 6 (D-631): results are untrusted; a key reaches its own server only.
- Items 7 and 8 (D-632): `juno-extension`; the rootless jobs prove that a server's process reads neither JUNO's keys nor Claude Code's sign-in (`packages/extensions/test/tool-servers.rootless.ts`).
- `verify-windows-app` installs a server, gives its key, corrects a class, approves it and one call, with no scripted answers.
- His actions: install and turn on a server 3; then, with one key and every class right, 4 (paste the key, the number that approves, Approve, Windows' own Allow); a class corrected 2 more; one call that cannot be undone 3 (/approve, Approve, Allow).

**Review:** round 1 DO NOT MERGE on 494ae6e: an approval also covered another server under the same package name. Fixed: the capability holds the server's address or program, and a package's removal ends its approvals (`packages/service/test/tools.test.ts`).

Round 2 DO NOT MERGE on 839e683: the same by another route, a package installed over the approved one from another place, which also got its key. Fixed: a server's identity holds where it came from, for approvals and keys alike, and a tool server that is on never changes its code until he accepts it.

**CI on superseded heads:** f950323 (run 50997316466): the two tool acceptance tests left the store's read-only folders behind, which an ordinary user cannot clear; they now remove their packages, and prove that no key and no tool stays. verify-slow-disk timed out in tests this increment does not touch (B-390).

Merged as PR #129. Its record is under "Merge records" below.

## Phase 2, Increment 2.3: agents and profiles as packages (D-622 to D-625)

**NOT PROVEN:** nothing was tried on the operator's PC. No real AI model has worked as an agent: both engines are proven with scripted models (D-002).

**Done:**
- Item 1 (D-622, D-623): an agent is `agent.jsonc` and `agent.md`. The tools it names are a limit the kernel keeps beside the grant (`tools` in the session's request); naming one gives nothing.
- Item 2 (D-624): `/agent`; the session's record holds the agent whole at its version. Service API 1.8.0 (`agents.list`, `sessions.create` with `agent`, `profiles.list` of a project).
- Item 3 (D-622, D-625): a profile package's values are judged at install by the rule every layer has; `/profile` lists it by number.
- Done when: one package (`packages/runner/test/agents/note-keeper`) works on `claude-sdk` and on `open` (`packages/runner/test/agent-acceptance.ts`): its command beyond the grant parks as without the agent, and its edit is refused though the grant allows it.
- `verify-windows-app` installs an agent through the folder picker and starts a session as it.
- His actions: start as an agent 2 (/agent, its number); install and turn on one 3, as any package; a profile 2 (/profile, then /profile and its number).

Merged as PR #128. Its record is under "Merge records" below.

## Phase 2, Increment 2.2: skills (D-615 to D-621)

**NOT PROVEN:** nothing was tried on the operator's PC. No real AI model has used a skill: both engines are proven with scripted models (D-002). That OpenCode loads nothing by itself is proven on the real OpenCode 2.5.1; the same for Claude Code rests on its options (`settingSources` empty, `strictMcpConfig` on), which tests check, not on the real program, because it needs a sign-in.

**Done:**
- Items 1 to 4 (D-615, D-616, D-618): a session's model starts with a list of the skills that are on, opens one with its ordinary Read tool, and the kernel judges and journals each file with the skill's hash. The same package, with a script and a reference file, works on `claude-sdk` and on `open` (`packages/runner/test/skill-acceptance.ts`); its `allowed-tools` gives it nothing.
- Item 3: `/skill` in a project. Item 5 (D-617): skills in a project's folder are offered, never loaded unasked; a changed one waits.
- P2-R1 (D-619): `docs/evidence/phase-2-skills.md`. Service API 1.7.0 (`skills.*`), Engine contract 1.3.
- `verify-windows-app` turns on a project's own skill and uses one by its number, with no scripted answers.
- His actions: use a skill 3 (/skill, its number, what to do); turn on one from the project's folder 3 (/skill, its number, a number).

Merged as PR #127. Its record is under "Merge records" below.

## Phase 2, Increment 2.1: packages and the store (D-608 to D-614)

**NOT PROVEN:** nothing was tried on the operator's PC. A git address is proven with the real git against a local repository standing at the https address, not against GitHub. No AI uses an installed package yet (2.2 to 2.6).

**Done, merged as PR #126:**
- Items 1 to 6 (D-608 to D-613): `packages/extensions`, the store `/var/lib/juno-extensions`, Service API 1.6.0 (`extensions.*`), `juno hook serve --extensions`, `juno extensions`.
- Item 7: `/install` (folder picker, `zip`, or an https address) and `/extensions`, in a project and in the project list. The Windows pickers, and the copy into JUNO, are in `verify-windows-app` with no scripted answers.
- Item 8: `runPackageConformance`; all six kinds pass it as fixtures.
- His actions: install a folder 3 (type /install, pick the folder, a number to turn it on), a zip 3, an address 2; turn off, go back or decide 3 (/extensions, the package's number, the action's number); remove 4 (one number more).

Its record is under "Merge records" below.

## Phase 2, Increment 2.0: adoption and carry-in (D-599 to D-607)

Merged as PR #125 (record below).

## Field fix after 1.12: /add, keys in JUNO, ordinary repositories (D-590 to D-598)

On the operator's PC at ad2a68d, /add closed JUNO's window and nothing happened, twice, and Setup asked for an API key. The director's ruling (quoted in D-590) has five items.

**Done (on the branch):**
- Item 1 (D-591 to D-593): reproduced first with the real Windows Terminal (run 50932595977): `wt.exe` returns at once, so the Windows app ended before he typed. JUNO's own window now says when it opened and ended; it stays open during a Windows action and shows the result; every window opens in front; every failure is shown and written to `%LOCALAPPDATA%\JUNO\juno.log`.
- Item 2 (D-594, D-595): `/keys` in the app; Setup asks for no key; Service API 1.5.0 (`providers.*`).
- Item 3 (D-596, D-597): templates and source files are judged by their content; a real secret in the history gives the offer of the current files without the history; /send-back works for those too.
- Item 4 (D-598): CI job `verify-windows-app` runs the whole path on a real Windows with a real Ubuntu and no scripted answers; it fails on ad2a68d. The branch list: docs/evidence/phase-1-windows-real-path.md.
- Item 5: docs/using-juno.md and docs/operator-install.md §4.

**NOT PROVEN:** see docs/evidence/phase-1-windows-real-path.md.

**Merged** as PR #124 (record below).

## Field fix after 1.12: approvals without Windows Hello (D-584 to D-588)

JUNO Setup at 7c091c0 stopped on the operator's PC because Windows Hello is not set up there. The operator's decision (quoted in D-584): JUNO must not depend on Windows Hello.

**Done (on the branch):**
- Item 1 (D-584): the parameter `approval.method` (auto, hello, device; default auto) in `/etc/juno/operator.jsonc`; Setup uses Windows Hello when the PC has it, else the device method, never stops for a missing Hello, and says which it set up and how to switch; `juno approval`.
- Item 2 (D-585): the device method: a non-exportable key in Windows' own key store, JUNO's approval window (Cancel the default, Enter never approves), then Windows' own question on each use, which works without Hello (Microsoft's documentation, and proven on the Windows runner).
- Item 3 (D-586): the method that signed is read from the key that signed, kept in the journal with each grant, and shown by `/grant` and doctor check 10; one Setup run switches, old grants stay valid. Service API 1.4.0.
- Item 4: the Hello path is unchanged.
- Found and fixed on the way (D-588): /add would have failed on the operator's PC after his approval, whatever the method, because git checked the incoming project from a folder that is no repository.
- Item 5 (D-587): verify-windows section 6 runs all of it on a real Windows with no Hello; each check fails with its feature removed (run 50910046778). `docs/using-juno.md` and `docs/operator-install.md` ("How you approve") updated.

- CI (D-589): an older phone test whose limit was never sized for the slow disk (B-157) failed twice there; its hang guard is now sized from its measured work, as D-510 did for its neighbour.

**Merged** as PR #123 (record below).

## Field fix after 1.12: JUNO Setup on Windows PowerShell 5.1 (D-580 to D-583)

The director's ruling of 2026-12-21 (quoted in D-580): JUNO Setup at d67a9ba failed at its first step on the operator's PC ("Ubuntu (Ubuntu-24.04) does not answer in WSL: /bin/bash: line 1: -d: command not found"): Windows PowerShell 5.1 quoted every argument and wsl.exe ran the quoted "-d" as a shell command.

**Done (on the branch, PR #122):**
- Item 1 (D-580): `scripts/windows/juno-start.ps1`, the one place a Windows command line is made (quoted only when needed, escaped by the CommandLineToArgvW rules, wsl.exe's options bare); every program start, Start-Process, the logon task and the shortcut use it.
- Item 2 (D-581): CI job `verify-windows` on windows-latest runs `packages/runner/test/windows-native/run.ps1` under powershell.exe 5.1 with a stand-in wsl.exe (`wsl-standin.cs`) that splits its raw line with Windows' CommandLineToArgvW and treats a quoted option as wsl.exe does. On today's code it failed with the operator's exact words (run 50874885843, job 157031257631, on 5a3ccb7).
- Item 3 (D-582): found and fixed under 5.1: the Hello stand-in key (PEM unreadable by .NET Framework; now XML), non-ASCII "…" in the scripts, and a byte-order mark written in front of every file or key sent to a program when the console is at code page 65001 (the bundle failed on the runner until fixed). Covered on the runner: Setup end to end with a real logon task and real shortcuts, the app and /add, juno-project.ps1 with real ssh-agent/ssh-keygen, Windows Forms and WinRT loading.
- Item 4 (D-583): JUNO Setup step 0 brings the Windows JUNO folder to the commit GitHub names for main (ls-remote, fetch, exact match, detached checkout), then runs the new Setup with `--updated`; offline or with changed files it says so and installs what is there.

**Merged** as PR #122 (record below).

## Increment 1.12: JUNO opens like an app (D-572)

The operator has no USB stick and rejected the daily path as too complicated (D-572). The "field-fixes PR" the ruling names did not exist (no branch, PR or commit; PR #120 was the last); its three fixes are folded into 1.12: engines kept on upgrade (a real bug, D-578), cold start (Setup restarts WSL and starts JUNO through the logon path) and doctor check 9 (Setup runs the keep-up and juno-up.ps1, which records the start).

**Done (on the branch):**
- Item 1 (D-576, D-577): the JUNO shortcut (Start menu and desktop, `scripts/windows/juno.ico`) runs `juno-app.ps1`: a progress window while JUNO starts, `juno doctor --problems` shown only as problems with their fixes, then the app on the last project or the project list (`juno app open|request`, `/projects`).
- Item 2 (D-573): Windows Hello through Windows' KeyCredentialManager; RSA-2048 SSHSIG (rsa-sha2-256) joins Ed25519; the trust anchor holds several keys (the old one stays valid); `juno install --add-anchor`; a grant's signature bound is `GRANT_SIGNATURE_MAX`.
- Item 3 (D-574): /add: folder picker, trust levels in plain words, Windows Hello, then the project comes in as a git bundle (all branches, clean origin) or as its files; secret-named files stay on Windows and are listed; a secret in history refuses the import. /renew and /trust from the app.
- Item 4 (D-575): /send-back: JUNO's commits land in the Windows clone as `juno/<project>-<date>`; the checked-out branch and uncommitted work are untouched.
- Item 5 (D-578, D-579): `JUNO Setup.cmd` → `juno-setup.ps1`: Hello key, Claude (optional, installed after a yes), install or upgrade (engines kept), a free key through standard input, keep-up, WSL restart and start, Claude's sign-in in the browser, the shortcut, then JUNO opens.
- Item 6 (D-579): pwsh tests for the app and Setup with Hello, the folder picker and wsl.exe faked; `docs/using-juno.md` (one page, no commands); `docs/operator-install.md` kept as the technical guide.

**Merged** as PR #121 (record below). "Report for the director" was due after it; the director's field-failure ruling came first.

## Increment 1.11: the operator's real path (D-567): merged, PR #120

Items 1 to 4 (D-568 to D-571) merged as PR #120; its record is under "Merge records" below. "Report for the director" was posted after it.

## North Star scorecard (Phase 2)

| | |
|---|---|
| Layers moved | L0 (2.0, merged: adoption and carry-in); L5, L0 (2.1, merged: packages and the store); L5, L2 (2.2, merged: skills); L5, L3, L1, L8 (2.3, merged: agents and profiles); L5, L1, L2 (2.4, merged: MCP servers); L5, L0, L1 (2.5, merged: plugins); L5 (2.6, merged: systems); all of Phase 2 (2.7, merged: acceptance); L5, L8, L0 (2.8, merged: going back, the upgrade check); L2, L0, L1, L8 (2.9, merged: real work on his PC); L2, L1, L0 (the director's Part 1, on its branch: locks after a stop) |
| Days used | 1 of 21 (3 weeks from 2026-12-23): 2026-12-23. Work began 2026-12-22, before the box opened |
| Operator use | One try, 2026-12-23, at 9683aed: it FAILED (D-656). The next runs on main after Part 1, when he has time (D-668). |

## North Star scorecard (Phase 1, closed)

| | |
|---|---|
| Layers moved | L0 (1.0, merged: R1's removal check, every optional engine removable in CI); L2, L1 (1.1, merged: engines run as the agent account); L0, L6 (1.2, merged: Service API v1 and the session manager); L1, L0 (1.3, merged: projects and grants from trust levels); L4, L1 (1.4, merged: the coding tools); L8, L0, L2 (1.5, merged: the terminal app `juno`); L3, L2 (1.6, merged: models, switching and routing); L1, L8 (1.7, merged: undo and checkpoints); L0, L2, L6 (1.8, merged: install); all of Phase 1 (1.9, merged: acceptance); L1, L0, L2 (1.10, merged: real repositories, real install); L0, L8 (1.11, merged: the operator's real path); L8, L0, L1 (1.12, merged: JUNO opens like an app); L8, L0 (the field fix, merged: JUNO Setup on Windows PowerShell 5.1); L8, L0, L1 (merged: approvals without Windows Hello); L8, L0, L3, L1 (merged: the field failures at ad2a68d) |
| Days used | 9 of 35 (5 weeks from 2026-12-14); work began 2026-12-13 |
| Operator use | Yes, 2026-12-22: he added a real project on his PC, and Claude answered in it (NS-7). The full week of real work is Phase 3's gate. |

## Notes for the next session

- Read `spec/north-star.md` first; it outranks everything. JUNO is the mothership harness; the old "governance layer" framing is void (NS-1).
- Review policy is NS-5: only safety, regression and North Star findings block; everything else goes to `BACKLOG.md`.
- One increment per thread. No step needs the operator's PC until the director says so.
- Phase 2's standing rules (its plan): each report opens with **NOT PROVEN**; a change to what he sees on Windows extends `verify-windows-app` with no scripted answers; count his actions for each thing he does.
- DPBDS never enters this repository, and its files are not asked for (P2-R6, D-605).
- The merge gate reads nine verify jobs (verify, verify-rootless, verify-rootless-operator, verify-slow, verify-slow-disk, verify-removal, verify-windows, verify-windows-app, verify-real-programs) and the `north-star` job.
- Engine `claude-sdk` loads the SDK from the operator's path (R1: never a dependency); its proof runs only on his machine (`packages/claude-sdk/test/proof/`, docs/evidence/phase-0-claude-sdk.md).
- Engines run as the agent account through its launcher (D-511): the real-program proofs need the launcher's variables (docs/evidence/phase-1-isolation.md).
- A new optional package needs its own removal step in `verify-removal` (architecture §5.3).

## Merge records

### Phase 3A, step 3: everything into `main`, PR #180

- **PR:** [khashayarjavi/juno#180](https://github.com/khashayarjavi/juno/pull/180), merged into `main` 2026-12-25 as `d469d02a06cbb2e06819389780f8bdc7094dd320`, pinned to head `3f74c365706266148b470732258109f1f138e231`, branch `claude/into-main-17982159199162`. It took the place of #179 (D-762).
- **CI on the head:** `verify` 51818649001 and GitHub's code scan, all 54 checks green (four Mac jobs GitHub had not started were run again).
- **CI on `main`:** `publish` 51831746606: every test green (three Mac jobs run again), published, then set up from the public address on all five clean machines (the Mac at the sixth attempt, once GitHub had one free). The run is green. The code scan 51831712366, green.
- **Review:** MERGE on `phase-3a` as a whole (3821db96), and a look at each of the three commits after it; the last on `3f74c365`. The rest is B-744 to B-746.
- **On `phase-3a` before it:** 51813544319 for #177 red at Basic on Windows Server 2025, the fault D-763 mends; 51813598611 for #178, nothing red, four Mac jobs got no machine.

### Phase 3A, step 3: the publishing, PR #178

- **PR:** [khashayarjavi/juno#178](https://github.com/khashayarjavi/juno/pull/178), merged into `phase-3a` 2026-12-25 as `3821db9626ab52f1c5f77f363882ded80ca04e03`, pinned to head `9762727a31cf97d3b4363f68e2e5128aa6d7d1a5`, branch `claude/publish-179818364815000`.
- **CI on the head:** `verify` 51792475246, all 49 checks green (two Mac jobs GitHub had not started were run again).
- **Review:** three rounds and two later looks; MERGE on `9762727a`. The rest is B-735, B-736, B-742, B-743 and B-745.

### Phase 3A, 3A.12: a level on every machine, PR #177

- **PR:** [khashayarjavi/juno#177](https://github.com/khashayarjavi/juno/pull/177), merged into `phase-3a` 2026-12-25 as `547c0bad15757bff5d73a547c3bbf149420a4fa4`, pinned to head `261db8297ca39066670c646f856b3b1d70b57ec1`, branch `claude/ladder-179817436427924`.
- **CI on the head:** `verify` 51792471239, all 49 checks green (Mac jobs GitHub had not started were run again; `verify` once failed in two tests whose guards depend on the machine's speed, B-641).
- **Review:** MERGE, and a look at each later change; the last on `261db829`. The rest is B-741 and B-744.

### Phase 3A, 3A.11: Setup on a bad network, PR #176

- **PR:** [khashayarjavi/juno#176](https://github.com/khashayarjavi/juno/pull/176), merged into `phase-3a` 2026-12-25 as `651b0964234d946d1293b3b12f8d130466bbdf2a`, pinned to head `9636120473c629c9f0519ae24e0797d8bf1cc70a`, branch `claude/setup-network-179817152212422`.
- **CI on the head:** `verify` 51792342264, all 39 checks green (two Mac jobs GitHub had not started were run again). On `phase-3a`: 51805582371, nothing red, four Mac jobs got no machine; its files are those of the head.
- **Review:** two rounds and two later looks; MERGE on `96361204`. The rest is B-717 to B-719, B-740 and B-742.

### Phase 3A, 3A.10: the dependency list, PR #175

- **PR:** [khashayarjavi/juno#175](https://github.com/khashayarjavi/juno/pull/175), merged into `phase-3a` 2026-12-25 as `ae2927f432065bc0fc5692e97b53b5f88091039c`, pinned to head `f736a8b4e72395cfaa5b52a7cd947ff8e5c68419`, branch `claude/outside-list-179817016732687`.
- **CI on the head:** `verify` 51774186030, all 39 jobs green at the first try, the Macs too.
- **Review:** four rounds and a last look at the list's one new line; MERGE on `f736a8b4`. The rest is B-715, B-716, B-738 and B-739.

### Phase 3A, 3A.9: OpenCode is removed, PR #174

- **PR:** [khashayarjavi/juno#174](https://github.com/khashayarjavi/juno/pull/174), merged into `phase-3a` 2026-12-25 as `b85a059a19c9de5c4242af7e9732a53645ed8760`, pinned to head `d4a057e1eb312d102cb5d03e83811feb3cb7e590`, branch `claude/opencode-out-179816921210088`.
- **CI on the head:** `verify` 51763025814, all 39 jobs green (Mac jobs GitHub had not started were run again).
- **Review:** two rounds; MERGE on `d4a057e1`.

### Phase 3A, 3A.9: JUNO's own engine, PR #173

- **PR:** [khashayarjavi/juno#173](https://github.com/khashayarjavi/juno/pull/173), merged into `phase-3a` 2026-12-25 as `7622e7c33b0414e2bfd23713d23d8fa1f95c83a8`, pinned to head `fc8f3dcea0f54d285e32c60792be6f9b270013ad`, branch `claude/engine-juno-17981643285664`.
- **CI on the head:** `verify` 51746252579 and `proof` 51746252570, every job green (macOS jobs GitHub had not started were run again, and one test over the runner's 5 s once: its guard is sized since). On `phase-3a`: `verify` 51760232094. For `5a373f13` (#172): 51739472068, green.
- **Review:** five rounds; the fifth said MERGE on `fc8f3dce`. Its closest call, an answer with a sign that is never closed, which could hold the service, is mended in the next pull request (D-757 item 14); the rest is B-737.

### Phase 3A, step 2: `phase-3b` into `phase-3a`, PR #172
- **PR:** [khashayarjavi/juno#172](https://github.com/khashayarjavi/juno/pull/172), merged into `phase-3a` 2026-12-25 as `5a373f13655013d09f0c95a1a6d428b4890e73f1`, pinned to head `be75b962066234c9f508a13e77cce5376f0c9bb3`, branch `claude/phase-3b-into-3a-1798162568320`.
- Reviewer: MERGE on be75b962, nothing blocking (B-724 to B-727).
- CI on the head: verify run 51721702415 (second attempt: a race in a test on Linux, and no free Mac before), proof 51721702386, all green. On `phase-3a` for the merge commit: verify run 51739472068.

### Phase 3A, the charter (NS-10), PR #171
- **PR:** [khashayarjavi/juno#171](https://github.com/khashayarjavi/juno/pull/171), merged into `phase-3a` 2026-12-25 as `1d63123cdf11cf4ec90c19fbbfaff5dbe8a18a72`, pinned to head `ae3507bc0dd82bfbabcd18fb54fdde18d2044e03`, branch `claude/charter-ns10-17981625184838`.
- Reviewer: MERGE on ae3507bc, nothing blocking.
- CI on the head: verify run 51715928566, proof 51715928737 (its Mac job on the fifth attempt: no free Mac before), north-star 51715924888, all green. On `phase-3a` for the merge commit: verify run 51739386185.

### Phase 3A, step 1: the fixes after 3A.8, PR #170
- **PR:** [khashayarjavi/juno#170](https://github.com/khashayarjavi/juno/pull/170), merged into `phase-3a` 2026-12-25 as `328a6e19990695d4f95bb30abbb8831189b581fe`, pinned to head `1075514b1df4afd839c923eaa78b2ecc8287e508`, branch `claude/project-thread-2tq36c`. It takes in #166, which is closed.
- Reviewer: MERGE on 1075514b (round 2), nothing blocking.
- CI on the head: verify run 51706074291 (two Mac jobs on a second attempt: GitHub had no free Mac before), proof 51706074345, north-star 51706074347, all 34 checks green. On `phase-3a` for the merge commit: verify run 51715876053, green (third attempt: no free Mac before).

### Phase 3A, Increment 3A.8: acceptance, PR #162
- **PR:** [khashayarjavi/juno#162](https://github.com/khashayarjavi/juno/pull/162), merged into `phase-3a` 2026-12-24 as `f02681209c2b772425d28ea731761b72ffeba4a2`, pinned to head `1dacc23014f6b18954bd50e18787d518adbd35c5`, branch `claude/phase-3a-8-acceptance`.
- Reviewer: MERGE on 384f09f (round 3), confirmed on 1dacc23, nothing blocking.
- CI on the head: verify run 51626889491, proof 51626889543 (a Mac job of each on a later attempt: GitHub had no free Mac before), north-star 51626889490 and 51627037400, all 34 checks green. On `phase-3a` for the merge commit: verify run 51647939234.

### Phase 3A, Increment 3A.7: setup, PR #160
- **PR:** [khashayarjavi/juno#160](https://github.com/khashayarjavi/juno/pull/160), merged into `phase-3a` 2026-12-24 as `8ef5a7f79cf8ade0fce148a3f298e86fefc2df68`, pinned to head `4f5643ccefee50af76e223ca6831df5c77d452ce`, branch `claude/phase-3a-7-setup`.
- Reviewer: MERGE on 4e90be0 (round 7; the operator allowed the rounds after the fifth), confirmed on 4f5643c, nothing blocking.
- CI on the head: verify run 51626873081 (two Mac jobs on later attempts), proof 51626873163, north-star 51626873018 and 51627036590, all 34 checks green. On `phase-3a` for the merge commit: verify run 51647932225, not green: one Linux job hung twice, from a fault that is older than this increment (B-693); the job was green on the next merge commit by chance: 3A.8's split of a test did not keep the fault away. It is fixed in D-751.

### Phase 3A, Increment 3A.6: tool servers and plugins, PR #159
- **PR:** [khashayarjavi/juno#159](https://github.com/khashayarjavi/juno/pull/159), merged into `phase-3a` 2026-12-24 as `93670218549633d5ab793f2015f86922b45d4697`, pinned to head `8c0744682afa0cfcbfcc4681c9e95a5c6eb11f6b`, branch `claude/phase-3a-6-servers`.
- Reviewer: MERGE on 8c07446 (round 2), nothing blocking.
- CI on the head: verify run 51567607942 (two Mac jobs on a later attempt: GitHub had no free Mac before), proof 51567608017, north-star 51567147304, all 25 checks green. On `phase-3a` for the merge commit: verify run 51585129821.

### Phase 3A, Increment 3A.5: the engines, PR #149
- **PR:** [khashayarjavi/juno#149](https://github.com/khashayarjavi/juno/pull/149), merged into `phase-3a` 2026-12-24 as `9c16bc4bb78f2d31c80a2f0ae8856a616706e253`, pinned to head `1f527f78f2bb0d285e32209a8f36a136cf418cc3`, branch `claude/phase-3a-5-engines`.
- Reviewer: MERGE on 1f527f7 (round 4), nothing blocking.
- CI on the head: verify run 51520621353, proof 51520621366 (its Mac job on a later attempt: GitHub had no free Mac before), north-star 51520621336 and 51521390558, all 26 checks green. On `phase-3a` for the merge commit: verify run 51567065693.

### Phase 3A, Increment 3A.4: confinement and protection levels, PR #141
- **PR:** [khashayarjavi/juno#141](https://github.com/khashayarjavi/juno/pull/141), merged into `phase-3a` 2026-12-24 as `52b10345d22b6caf0f5eab27f028a0c999eea3ca`, pinned to head `cc4b09fd7aa4ef04fb7c0757258074b366664200`, branch `claude/phase-3a-4-confinement`.
- Reviewer: MERGE on cc4b09f (round 3), nothing blocking.
- CI on the head: runs 51452778958, 51452778998, 51452779029 and north-star 51484142682, all 21 checks green. On `phase-3a` for the merge commit: verify run 51484284835, not green: the Windows ARM64 box (`verify-confinement`) kept a file open a moment after it ended, which 3A.5 mends (D-720), and one lock test met a real program with the number it takes for nobody's, mended in 3A.5 too.

### Phase 3A: main's Part 1 into `phase-3a`, PR #148
- **PR:** [khashayarjavi/juno#148](https://github.com/khashayarjavi/juno/pull/148), merged into `phase-3a` 2026-12-23 as `e0835be6a58b80c6750e9df379c0addf7bd80410`, pinned to head `774c520255883d345d20d212f147f334c4ad1de7`, branch `claude/phase-3a-takes-main`.
- Reviewer: MERGE on 774c520, nothing blocking; its notes are B-608 to B-610.
- CI on the head: verify run 51439697436 (its Mac jobs on a later attempt: GitHub had no free Mac before), proof 51439697413, north-star 51439697500 and its reruns, all green. On `phase-3a` for the merge commit: verify run 51452531569.

### The director's Part 1, PR #147 (into `main`)
- **PR:** [khashayarjavi/juno#147](https://github.com/khashayarjavi/juno/pull/147), merged into `main` 2026-12-23 as `40bc5f632a334f599c9030cf71e1a472ec78bf1f`, pinned to head `106c0be36861080fb44feb1bcace10898da64a27`.
- Reviewer: MERGE on 106c0be in round 6, the one more round the operator allowed on 2026-12-23; its notes are B-599 to B-603.
- CI on `main` for the merge commit: verify run 51439145970, green. Main is frozen again.

### Phase 3A, Increment 3A.3: undo without containers, PR #140
- **PR:** [khashayarjavi/juno#140](https://github.com/khashayarjavi/juno/pull/140), merged into `phase-3a` 2026-12-23 as `fc25c9eecc48cf79727a7e49bfad3dd1815e6878`, pinned to head `0b57156d6af7c6a06bca46fce69abe286a98fb34`, branch `claude/phase-3a-3-undo`.
- Reviewer: MERGE on 0b57156 (round 5), nothing blocking; its notes are B-594 to B-598.
- CI on the head: verify run 51360953330 (second attempt), proof 51360953207, north-star 51388194909, all green. On `phase-3a` for the merge commit: verify run 51431202330.

### Phase 3A, Increment 3A.2: the core on every system, PR #139
- **PR:** [khashayarjavi/juno#139](https://github.com/khashayarjavi/juno/pull/139), merged into `phase-3a` 2026-12-23 as `76659d8190cb87de9409aeebd7034b9801bac7a7`, pinned to head `49d0efe3adc158053570656599db74a780e95899`, branch `claude/phase-3a-2-core`.
- Reviewer: MERGE on 49d0efe, one more round allowed by the director for what came after 50455ea (D-698), nothing blocking; its notes are B-590 to B-593.
- CI on the head: verify run 51356023853, proof 51356023855 (sixth attempt: GitHub had no free Mac before), north-star 51388191504, all green. On `phase-3a` for the merge commit: verify run 51429535214.

### Phase 3A, Increment 3A.1: the platform contract, PR #137
- **PR:** [khashayarjavi/juno#137](https://github.com/khashayarjavi/juno/pull/137), merged into `phase-3a` 2026-12-23 as `24a3022146bada3c68073d6ad60bf156bed1b26a`, pinned to head `3a06e7395642f701e4f97d30f723ac0c440ef250`, branch `claude/phase-3a-1-platform`.
- Reviewer: MERGE on 3a06e73, nothing blocking.
- CI on the head: verify run 51299471611, all nine jobs green; north-star 51299471651 green; proof 51299471790 green on its second attempt (GitHub never started its macOS job the first time). On `phase-3a` for the merge commit: verify run 51311500452.

### Phase 3A, Increment 3A.0: the proof, PR #138
- **PR:** [khashayarjavi/juno#138](https://github.com/khashayarjavi/juno/pull/138), merged into `phase-3a` 2026-12-23 as `0cc65a540a75fffa0e926271c270989184ddfac7`, pinned to head `e9632f03a3dbea30d811f867d662e05360f2b133`, branch `claude/phase-3a-0-proof`.
- Reviewer: MERGE on e9632f0, nothing blocking.
- CI on the head: verify run 51297508579, proof 51297508599 and north-star 51297508539, all green. On `phase-3a` for the merge commit: verify run 51306034134, all green on the first attempt.

### Phase 3A, the overnight list: B-392, PR #144
- **PR:** [khashayarjavi/juno#144](https://github.com/khashayarjavi/juno/pull/144), merged into `phase-3a` 2026-12-23 as `314dc921d4d74267ec168c67d78cabfff9238211`, pinned to head `1be4813cd07b5435c906f9d434978c0339617b1b`.
- Reviewer: round 3 MERGE on 1be4813, nothing blocking; its note is B-556.
- CI on the head: verify run 51322527707, proof 51322527703 and north-star 51322527685, all green on the first attempt. On `phase-3a` for the merge commit: verify run 51329744809.

### Phase 3A, the overnight list: B-480, PR #145
- **PR:** [khashayarjavi/juno#145](https://github.com/khashayarjavi/juno/pull/145), merged into `phase-3a` 2026-12-23 as `7815b46a37f9fcaff55195228ff5e5296aca9038`, pinned to head `7f781485afb52603745f0ddd12aed12420c0ed99`.
- Reviewer: round 4 MERGE on 7f78148, nothing blocking; earlier notes are B-554 and B-555.
- CI on the head: verify run 51326699964, proof 51326699977 and north-star 51326700012, all green on the first attempt. On `phase-3a` for the merge commit: verify run 51336333102.

### Phase 2, the director's Part 1: a stopped session's lock, PR #136
- **PR:** [khashayarjavi/juno#136](https://github.com/khashayarjavi/juno/pull/136), merged 2026-12-23 as `87be21159956a85c69842bf7fa9d9552096fc9b8`, pinned to head `cfb91f63f2a3f68f19a5991562c5390a4fb5d28b`, branch `claude/project-thread-ignqeu`. **Main is frozen here** (D-671); the branch `phase-3a` was made from this commit.
- Reviewer: rounds 1 to 3 DO NOT MERGE, each on one way the lock could go too early, each fixed with a test; round 4 MERGE on cfb91f6, nothing blocking. Its notes: B-509 to B-511, and that this file's "Next" stopped at 3A.3 while D-672 goes on.
- CI on the head: verify run 51269976934, all nine jobs green; north-star green. On main for the merge commit: verify run 51277176582, all nine green on the first attempt.

### Phase 2, Increment 2.9: real work on the operator's PC, PR #135
- **PR:** [khashayarjavi/juno#135](https://github.com/khashayarjavi/juno/pull/135), merged 2026-12-23 at 03:32 UTC as `1bc6845ac6c31966978d4953f34f09d6ff847d53`, pinned to head `6cf3bd01d9addddf4969b262002e85b5db2090e5`, branch `claude/project-thread-bf1vp5`. Main's tree equals the head (`git diff --stat` empty).
- Reviewer: round 1 DO NOT MERGE on 50ef4cf (two safety faults, fixed in 7a8e049); round 2 DO NOT MERGE on 7a8e049 (one regression, fixed in 6cf3bd0); round 3 MERGE on 6cf3bd0, nothing blocking. Its notes: B-484 to B-490; those of rounds 1 and 2: B-471 to B-483.
- CI on the head 6cf3bd0: verify run 51231315755, all nine jobs green on the first attempt (verify 158245287203, verify-rootless 158245287244, verify-rootless-operator 158245287146, verify-slow 158245287321, verify-slow-disk 158245287254, verify-removal 158245287615, verify-windows 158245286919, verify-windows-app 158245287242, verify-real-programs 158245287172). North-star 158245133397 and, after the description edit, 158268664827 green; 158245122180 was cancelled by the first, its re-run 158268653155 by the second, and it is green as 158269093063.
- Superseded heads: b10c6b2, red (run 51222543711: a doctor that ended when the launcher refused, and two structural tests); fixed in 50ef4cf.
- CI on main for 1bc6845: verify run 51238609243: all nine jobs green on the first attempt (verify 158269283233, verify-rootless 158269283384, verify-rootless-operator 158269283509, verify-slow 158269283032, verify-slow-disk 158269283359, verify-removal 158269283543, verify-windows 158269283491, verify-windows-app 158269283614, verify-real-programs 158269283843).

### Phase 2, Increment 2.8, PR #134
- **PR:** [khashayarjavi/juno#134](https://github.com/khashayarjavi/juno/pull/134), merged 2026-12-22 at about 23:08 UTC as `9683aede40515abe3a4deb68733d29f3a22b51db`, pinned to head `bb1c017f9bc0361e946ddfa3572bd09f64788208`, branch `claude/project-thread-xdp2vm`. Main's tree equals the head (`git diff --stat` empty).
- Reviewer: round 1 MERGE on bb1c017, nothing blocking. Its notes: B-464 to B-470.
- CI on the head bb1c017: verify run 51185638697, all eight jobs green on the first attempt (verify 158091486709, verify-rootless 158091487557, verify-rootless-operator 158091487195, verify-slow 158091487283, verify-slow-disk 158091487335, verify-removal 158091487270, verify-windows 158091487528, verify-windows-app 158091487312). North-star 158091314454 and, after the description edit, 158118667416 green; 158091292678 was cancelled by the first and is green on its re-run.
- CI on main for 9683aed: verify run 51193985924: all eight jobs green on the first attempt (verify 158119934013, verify-rootless 158119934118, verify-rootless-operator 158119933941, verify-slow 158119933590, verify-slow-disk 158119934242, verify-removal 158119934082, verify-windows 158119934001, verify-windows-app 158119934226).

### Phase 2, after Increment 2.7: the slow-disk check starts on a quiet disk, PR #133
- **PR:** [khashayarjavi/juno#133](https://github.com/khashayarjavi/juno/pull/133), merged 2026-12-22 as `3322c3f75d6d39d3fab664593d9115c8da702369`, pinned to head `681c5de45cc5f20de7f9cdc2cd69f4bfd99c618a`, branch `claude/quiet-disk-1797949994550`, with main d31de3f merged in. Main's tree equals the head (`git diff --stat` empty).
- Decision D-650; B-390 closed; B-460, B-461 (and B-449, B-450 from the review of #132). No parameter; JUNO's own code does not change.
- **Reviewer (fresh context each round):** round 1 MERGE on d4ea391; round 2 MERGE on cb16879; round 3 MERGE on 681c5de. No blocking finding.
- **Trial run 51083583165, eight machines, all green:** measurements in D-650.
- **CI on the head 681c5de:** verify run 51131126633, all eight jobs green on the first attempt (verify 157901838908, verify-rootless 157901839566, verify-rootless-operator 157901840192, verify-slow 157901839755, verify-slow-disk 157901839310, verify-removal 157901839585, verify-windows 157901839480, verify-windows-app 157901839677). North-star 157902634057 and, after the description edit, 157932783876 green.
- **CI on main for d31de3f (2.7):** verify run 51130586678, all eight jobs green on the first attempt.
- **CI on main for 3322c3f:** verify run 51140238511, all eight jobs green on the first attempt (verify 157933708068, verify-rootless 157933707822, verify-rootless-operator 157933707808, verify-slow 157933707785, verify-slow-disk 157933707967, verify-removal 157933707136, verify-windows 157933708152, verify-windows-app 157933708383). verify-slow-disk ran on a slow machine: the copy took 1547 s, then the conformance proofs 1.3 s and 1.4 s.

### Phase 2, Increment 2.7: acceptance, PR #132
- **PR:** [khashayarjavi/juno#132](https://github.com/khashayarjavi/juno/pull/132), merged 2026-12-22 as `d31de3fb7c8dade4dbe71294893f2f410364414d`, pinned to head `271a10216abf998e4b07e9a4558571553329b277`, branch `claude/project-thread-503s0d`, on main 29cfff0. Main's tree equals the head (`git diff --stat` empty).
- Decision D-643. No parameter, no change of a contract, no change to JUNO's own code.
- **Reviewer (fresh context each round):** round 1 MERGE on 5fc06cb; round 2 MERGE on 271a102, after 2.5 and 2.6 had merged.
- **CI on the head 271a102:** verify run 51093207961, all eight jobs green on the first attempt (verify 157768406350, verify-rootless 157768406878, verify-rootless-operator 157768406893, verify-slow 157768406956, verify-slow-disk 157768406997, verify-removal 157768406991, verify-windows 157768407234, verify-windows-app 157768407003). North-star 157768433264 and, after the description edit, 157899450283 green (157768408290 was cancelled by an edit).
- **CI on superseded heads:** a191b98: verify-slow-disk 157730662811 timed out in tests 2.7 does not touch (B-390).
- **CI on main for the merges this record closes:** cda41cd (2.4) run 51073644336, green on attempt 2 (attempt 1: verify-slow-disk, B-390); 00bde0e (2.5) run 51089544912, green on the re-run (first: verify-removal 157755642434, `queue.test.ts` at vitest's 5 s, of the B-297 kind); 29cfff0 (2.6) run 51093036378, all eight green.
- **CI on main for d31de3f:** verify run 51130586678, all eight jobs green on the first attempt (verify 157899952107, verify-rootless 157899952068, verify-rootless-operator 157899951485, verify-slow 157899952145, verify-slow-disk 157899952198, verify-removal 157899952269, verify-windows 157899952095, verify-windows-app 157899952385).
- BACKLOG: B-432, B-433; carried in B-442 to B-448. Round 2's two notes: B-449, B-450.

### Phase 2, Increment 2.6: systems, PR #131
- **PR:** [khashayarjavi/juno#131](https://github.com/khashayarjavi/juno/pull/131), merged 2026-12-22 as `29cfff08e0bceac79f7173ac966ff6a841be06cc`, pinned to head `08c233480c4d5de23bffeffa0e97a63459c2279e`, branch `claude/project-thread-59osfy`, on main 00bde0e. Main's tree equals the head (`git diff --stat` empty).
- Decisions D-639 to D-642. Service API 1.11.0, package contract 1.1.0. Parameters: `service.documents.bytes_per_token`, `service.documents.working_tokens`, `router.model.unlisted_context`.
- **Reviewer (fresh context each round):** round 1 DO NOT MERGE on a73578a (a plugin an upgrade brought was not counted as on when the store could not be opened; an upgrade that dropped a plugin lifted its check without his word); round 2 DO NOT MERGE on 1943549 (a part turned off for failing stayed off in another version); round 3 MERGE on d62d63c; round 4 MERGE on 08c2334, after 2.5's newer head was merged in.
- **CI on the head 08c2334:** verify run 51081633545, attempt 2, all eight jobs green (verify 157756254749, verify-rootless 157756148670, verify-rootless-operator 157756275874, verify-slow 157756275908, verify-slow-disk 157756145265, verify-removal 157756263612, verify-windows 157756150028, verify-windows-app 157756250483). Attempt 1: the same, but verify-slow-disk 157728244695 timed out in tests 2.6 does not touch (B-390). North-star 157728047445 and, after the description edit, 157767143060 green (157728014799 was cancelled by an edit).
- **CI on superseded heads:** 1943549: verify-windows-app 157712628233 failed on a real defect of the terminal app (typed-ahead text read out of order), fixed. d62d63c: verify-removal 157717283701 timed out in native-engine.test.ts (B-441).
- **CI on main for 29cfff0:** verify run 51093036378, all eight jobs green.
- BACKLOG: B-417 to B-431, B-441; B-442 and B-443 from round 4 were carried in by 2.7.

### Phase 2, Increment 2.5: plugins and the monotonic rule, PR #130
- **PR:** [khashayarjavi/juno#130](https://github.com/khashayarjavi/juno/pull/130), merged 2026-12-22 as `00bde0e470e07a1d1dc5f9989549e2bc8fcd9b5b`, pinned to head `3725e85cb9d39845fc0e1d48ec9909bbc931c249`, branch `claude/project-thread-mjh59u`, with main cda41cd merged in. Main's tree equals the head (`git diff --stat` empty).
- Decisions D-633 to D-638. Service API 1.10.0, plugin contract 1.0.0. Parameters: `service.plugins.sensitivity`, `service.plugins.max_failures`, `extensions.plugin_start_seconds`, `extensions.plugin_answer_ms`, `extensions.plugin_max_answer_bytes`, `extensions.plugin_order`.
- **Reviewer (fresh context each round):** round 1 DO NOT MERGE on 41392cd (after a model switch plugins were sent a sensitive session's words; an old version's failures could turn off a newly accepted version); round 2 DO NOT MERGE on 94bb69b (the first of these, when the trust level was lowered before the switch); round 3 DO NOT MERGE on a28c640 (a call let pass once could lift a later hold); round 4 MERGE on 3725e85.
- **CI on the head 3725e85:** verify run 51079409250, all eight jobs green on the first attempt (verify 157720517765, verify-rootless 157720517117, verify-rootless-operator 157720518073, verify-slow 157720517965, verify-slow-disk 157720517741, verify-removal 157720517995, verify-windows 157720517806, verify-windows-app 157720517914). North-star 157720296767 and, after the description edit, 157755177832 green (157720281270 was cancelled by an edit).
- **CI on superseded heads:** 41392cd, 94bb69b and a28c640 were cancelled by the next push; every job that had finished on 41392cd and 94bb69b was green.
- **CI on main for 00bde0e:** verify run 51089544912, green on the re-run (first: verify-removal 157755642434, `queue.test.ts` at vitest's 5 s, of the B-297 kind).
- BACKLOG: B-396 to B-416, B-440. Round 4's five notes: B-444 to B-448.

### Phase 2, Increment 2.4: MCP servers, PR #129
- **PR:** [khashayarjavi/juno#129](https://github.com/khashayarjavi/juno/pull/129), merged 2026-12-22 as `cda41cd7377b20afe8a49e99d20cee9085d594c2`, pinned to head `76c5b745cb54da0ada15938b623ef52fe9ff7a84`, branch `claude/project-thread-7z3cup`, with main d159d5f merged in. Main's tree equals the head (`git diff --stat` empty).
- Decisions D-626 to D-632 (D-630 narrows D-612). Service API 1.9.0, Engine contract 1.4.
- **Reviewer (fresh context each round):** round 1 DO NOT MERGE on 494ae6e (an approval also covered another server with the same package name); a review of f950323 was cut off by the usage limit without a verdict; round 2 DO NOT MERGE on 839e683 (a package installed over the approved one from another place kept the approval and got its key); round 3 MERGE on 76c5b74.
- **CI on the head 76c5b74:** verify run 51065793153, all eight jobs green on the first attempt (verify 157673618870, verify-rootless 157673619060, verify-rootless-operator 157673619094, verify-slow 157673618624, verify-slow-disk 157673619256, verify-removal 157673619319, verify-windows 157673619237, verify-windows-app 157673618936). North-star 157673451711 and, after the description edit, 157698863639 green.
- **CI on superseded heads:** 494ae6e: a test expected the key JUNO now takes out of a server's answer. f950323: tests left read-only folders behind; verify-slow-disk timed out on a busy disk (B-390).
- **CI on main for cda41cd:** verify run 51073644336: attempt 1 seven of eight jobs green, verify-slow-disk failed (157700370991: the tests started on a busy disk); attempt 2 green (157733399841). PR #133 removes the likely cause (D-650).
- BACKLOG: B-375 to B-386, B-390 to B-395; carried in B-387 to B-389. Round 3's five notes: B-396 to B-400.

### Phase 2, Increment 2.3: agents and profiles as packages, PR #128
- **PR:** [khashayarjavi/juno#128](https://github.com/khashayarjavi/juno/pull/128), merged 2026-12-22 as `d159d5f809200d3e444d89d22bae3d60dbb6f387`, pinned to head `c772350ef990ebc006c797d2e331e28b557a1067`, branch `claude/project-thread-7h0x9q`, built on PR #127's head 208d0ef. Main's tree equals the head (`git diff --stat` empty).
- Decisions D-622 to D-625. Service API 1.8.0. Parameters: `extensions.max_agent_prompt_bytes`; `service.skills.list_bytes` may now be set by an agent.
- **Reviewer (fresh context each round):** round 1 MERGE on e590379; round 2 MERGE on b7eaea3; round 3 MERGE on c772350. No blocking finding.
- **CI on the head c772350:** verify run 50989590902, all eight jobs green on the first attempt (verify 157416850442, verify-rootless 157416850426, verify-rootless-operator 157416850681, verify-slow 157416850454, verify-slow-disk 157416849869, verify-removal 157416850437, verify-windows 157416850634, verify-windows-app 157416850195). North-star jobs 157416708621 and, after the description edit, 157431360956 green.
- **CI on superseded heads:** e590379 and b7eaea3 were cancelled by the next push; what had finished was green on e590379.
- **CI on main for d159d5f:** verify run 50996399427, all eight jobs green on the first attempt (verify 157438816346, verify-removal 157438816485, verify-rootless 157438816316, verify-rootless-operator 157438816398, verify-slow 157438815966, verify-slow-disk 157438816318, verify-windows 157438816237, verify-windows-app 157438816227).
- BACKLOG: B-361 to B-374. Round 3's notes: the first is done on 2.4's branch, the second is in B-388.

### Phase 2, Increment 2.2: skills, PR #127
- **PR:** [khashayarjavi/juno#127](https://github.com/khashayarjavi/juno/pull/127), merged 2026-12-22 as `a746ce66a3f87b942a4f63eb180bb6df82de58e4`, pinned to head `208d0ef26655cb263a2dab9f2df262c368373b4c`, branch `claude/project-thread-ur8bny` from 2.1's branch, with main e446acc merged in. Main's tree equals the head (`git diff --stat` empty).
- Decisions D-615 to D-621. Service API 1.7.0, Engine contract 1.3. Parameters: `service.skills.list_bytes`, `service.skills.sensitivity`, `extensions.project_skills`.
- **Reviewer (fresh context each round):** round 1 MERGE on 5cdf7a5; round 2 MERGE on c71df18; round 3 MERGE on 9075c00; round 4 MERGE on 208d0ef. No blocking finding.
- **CI on the head 208d0ef:** verify run 50989532466, all eight jobs green on the first attempt (verify 157416685175, verify-rootless 157416685283, verify-rootless-operator 157416684837, verify-slow 157416685737, verify-slow-disk 157416685425, verify-removal 157416685505, verify-windows 157416685164, verify-windows-app 157416685503). North-star runs 50989532276 and, after the description edit, 50996180196 green.
- **CI on superseded heads:** verify-windows-app failed on 5cdf7a5 (the check expected version 1.0.0 of a skill that states none), 7d57676 (157406790685: a model's list of skills was not in `/skill`'s order, fixed; the check also expected a line a terminal does not show), c71df18 (157411345970: the file picker lost the first letter typed, D-621) and 9075c00 (157414493056: the check misread the picker's field).
- **CI on main for e446acc (2.1):** verify run 50987728038, all eight jobs green (verify 157410627734, verify-rootless 157410627630, verify-rootless-operator 157410627451, verify-slow 157410627056, verify-slow-disk 157410627514, verify-removal 157410627653, verify-windows 157410627627, verify-windows-app 157410627862).
- **CI on main for a746ce6:** verify run 50996255135, all eight jobs green on the first attempt (verify 157438352016, verify-removal 157438352232, verify-rootless 157438352148, verify-rootless-operator 157438352268, verify-slow 157438352345, verify-slow-disk 157438352074, verify-windows 157438351816, verify-windows-app 157438352147).
- BACKLOG: B-346 to B-360. Rounds 3 and 4's notes: B-387 to B-389.

### Phase 2, Increment 2.1: packages and the store, PR #126
- **PR:** [khashayarjavi/juno#126](https://github.com/khashayarjavi/juno/pull/126), merged 2026-12-22 as `e446acc0f6a75e4a575858b2f01e85e3cf29d5ab`, pinned to head `f0e40bcdb3dd7b0e2ecc8601c605042090b55a9c`, branch `claude/project-thread-9ruk2i` from main 5e2e0e7. Main's tree equals the head (`git diff --stat` empty).
- Decisions D-608 to D-614. Service API 1.6.0. Parameters: `extensions.max_bytes`, `extensions.max_file_bytes`, `extensions.max_files`, `extensions.max_source_bytes`, `extensions.max_source_files`, `extensions.max_choices`, `extensions.fetch_seconds`.
- **Reviewer (fresh context each round):** round 1 MERGE on ebc0c11; round 2 MERGE on 82bff4a; round 3 MERGE on f0e40bc. No blocking finding; the stronger notes of rounds 1 and 2 were fixed.
- **CI on the head f0e40bc:** verify run 50982974338, all eight jobs green on the first attempt (verify 157395395389, verify-rootless 157395395759, verify-rootless-operator 157395395564, verify-slow 157395395672, verify-slow-disk 157395395651, verify-removal 157395395631, verify-windows 157395395727, verify-windows-app 157395395777). North-star runs 50982975776, 50982974251 and 50987440237 green (the last two on a re-run: one had cancelled the other).
- **CI on superseded heads:** verify failed on ebc0c11 (157388560224): two tests left read-only folders an ordinary user could not clear; the tests now remove their packages.
- **CI on main for e446acc:** verify run 50987728038, all eight jobs green; the job ids are in 2.2's record.
- BACKLOG: B-330 to B-345; B-327 widened. Round 3's notes: B-350 to B-354; the third was done here (D-620).

### Phase 2, Increment 2.0: adoption and carry-in, PR #125
- **PR:** [khashayarjavi/juno#125](https://github.com/khashayarjavi/juno/pull/125), merged 2026-12-22 as `5e2e0e7c11b3d1a818567f6cdca14af6170790b5`, pinned to head `b2259c4ec28b731f67e55f3954846079fb8009d9`, branch `claude/project-thread-cleb6h` from main 779df61. Main's tree equals the head (`git diff --stat` empty).
- **Director's patch:** SHA-256 `4df3d1d1b4672fa03068f1c8c80c0773d740a2180d6e6086489cd06de28569bd`, applied with `git am` as 6d63653. Decisions D-599 to D-607. Parameters: none.
- **Reviewer (fresh context each round):** round 1 MERGE on c8809fc; round 2 MERGE on 1f16984; round 3 MERGE on b2259c4. No blocking finding.
- **CI on the head b2259c4:** verify run 50969998288, all eight jobs green on the first attempt (verify 157352932888, verify-rootless 157352933176, verify-rootless-operator 157352932420, verify-slow 157352933120, verify-slow-disk 157352933207, verify-removal 157352933137, verify-windows 157352932907, verify-windows-app 157352932943). North-star runs 50969998350 and, after the description edit, 50976061198 green; 50969998245 was cancelled by the first and is green on its re-run.
- **CI on superseded heads:** verify-windows-app failed on c8809fc (157347220414) and 1f16984 (157348414995), two races in the check, fixed by D-607 (seven of seven green on 32b8204: run 50969494050, job 157351325188). On 32b8204 verify-windows failed once (157351325445, review notes item 4) and verify-slow-disk (157351325080) refused the temporary repeat workflow, since removed.
- **CI on main for 5e2e0e7:** verify run 50976229381, all eight jobs green on the first attempt (verify 157373254104, verify-rootless 157373254103, verify-rootless-operator 157373254097, verify-slow 157373253654, verify-slow-disk 157373253957, verify-removal 157373254130, verify-windows 157373253925, verify-windows-app 157373253973).
- BACKLOG: B-324 to B-329; B-108 widened.

### Phase 1, field fix after 1.12: /add, keys in JUNO, ordinary repositories, PR #124
- **PR:** [khashayarjavi/juno#124](https://github.com/khashayarjavi/juno/pull/124), merged 2026-12-22 as `779df614e05af0840aeba03ddd3f8620bfbcb98d`, pinned to head `a6fedceb0a7196e44a0d2de5de8a598a020e54a0`, branch `claude/project-thread-jqqme2` from main ad2a68d. Main's tree equals the head (`git diff --stat` empty).
- **Ruling:** the director's of 2026-12-22 (D-590, quoted). Decisions D-590 to D-598. Service API 1.5.0. Parameters: `app.windows_link_seconds`, `app.windows_link_poll_ms`, `engine.open.provider_ceiling`, `engine.open.provider_check_seconds`, `engine.open.provider_offer_minutes`, `project.import.template_names`, `project.import.source_names`, `project.import.scan_bytes`.
- **Reviewer (fresh context each round):** round 1 DO NOT MERGE on 6fcd7ec (a stricter ceiling raised by replacing a key; objects no ref reaches came in, against D-596's words); round 2 MERGE on f41fbfa; round 3 MERGE on a6fedce (a mistyped trust level refused at once).
- **CI on the head a6fedce:** verify run 50950817283, all eight jobs green on the first attempt (verify 157289599376, verify-rootless 157289600063, verify-rootless-operator 157289599757, verify-slow 157289599951, verify-slow-disk 157289599765, verify-removal 157289599806, verify-windows 157289599952, verify-windows-app 157289599815); north-star 157289460847.
- **The fault reproduced on ad2a68d:** run 50932595977. **The whole-path check fails on ad2a68d:** runs 50946230974, 50946740040. **It passed** in run 50945826278 and three times in run 50947313043 before the pull request.
- **CI on main for 779df61:** verify run 50957155267, all eight jobs green on the first attempt (verify 157310561434, verify-rootless 157310561983, verify-rootless-operator 157310561893, verify-slow 157310561710, verify-slow-disk 157310561767, verify-removal 157310561730, verify-windows 157310561660, verify-windows-app 157310561563).
- BACKLOG: B-315 to B-323; closed B-274, B-276, B-303; B-298 narrowed.
- Round 3's two notes: B-324, B-325.

### Phase 1, field fix after 1.12: approvals without Windows Hello, PR #123
- **PR:** [khashayarjavi/juno#123](https://github.com/khashayarjavi/juno/pull/123), merged 2026-12-21 (UTC) as `ad2a68d357dddc2281a428ea8a3e3359bd6d1a33`, pinned to head `6a1e4b40c43228626e9e65aee26dece480de9559`, branch `claude/project-thread-hq3j3p` from main 7c091c0. Main's tree equals the head (`git diff --stat` empty).
- **Ruling:** the director's, operator decision of 2026-12-22 (D-584, quoted). Decisions D-584 to D-589. Parameter: `approval.method`. Service API 1.4.0.
- **Reviewer:** round 1 MERGE on 6199848 (fresh context; notes B-308 to B-314); confirmed MERGE on db7e0cc (documents), 4b68e16 (D-589's hang guard) and 6a1e4b4 (wording).
- **CI on the head 6a1e4b4:** verify run 50915560529, all seven jobs green on the first attempt (verify 157171149518, verify-rootless 157171148974, verify-rootless-operator 157171149091, verify-slow 157171149424, verify-slow-disk 157171148803, verify-removal 157171148998, verify-windows 157171148308). North-star run 50915560513 green, and its re-run after the description edit, run 50922088494, green.
- **CI on superseded heads:** verify-slow-disk failed on 6199848 (157163038461) and db7e0cc (157166452608): phone.test.ts against vitest's 5 s default, outside the change; D-589 sizes its guard (closes B-157).
- **Fails with the feature removed:** Windows, run 50910046778 (seven of eight removals fail; the eighth is recorded in D-585); thirteen one-line removals in the other tests; D-588's fix, six tests.
- **CI on main for ad2a68d:** verify run 50922292068, all seven jobs green on the first attempt (verify 157193757924, verify-rootless 157193757422, verify-rootless-operator 157193757999, verify-slow 157193758244, verify-slow-disk 157193758019, verify-removal 157193758135, verify-windows 157193758068).
- BACKLOG: B-305 to B-314; B-157 closed.

### Phase 1, field fix after 1.12: JUNO Setup on Windows PowerShell 5.1, PR #122
- **PR:** [khashayarjavi/juno#122](https://github.com/khashayarjavi/juno/pull/122), merged 2026-12-21 as `7c091c0614e30a79476f3c416de457949f71b448`, pinned to head `e2d54c7bc0f420d538a39d37464b600201321223`, branch `claude/project-thread-ylo4rz` from main d67a9ba. Main's tree equals the head (`git diff --stat e2d54c7 origin/main` empty).
- **Ruling:** the director's of 2026-12-21 (D-580, quoted). Decisions D-580 to D-583.
- **Fails on old code:** verify-windows run 50874885843, job 157031257631 (head 5a3ccb7, d67a9ba's scripts): "Ubuntu (Ubuntu-24.04) does not answer in WSL: /bin/bash: line 1: -d: command not found".
- **Reviewer:** round 1 MERGE on 79d7377 (fresh context; notes B-299 to B-304); confirmed MERGE on e2d54c7 (BACKLOG-only delta).
- **CI on the head e2d54c7:** verify run 50887432092. Attempt 1: six jobs green (verify-windows 157074820871, verify-rootless 157074820346, verify-rootless-operator 157074821216, verify-slow 157074820728, verify-slow-disk 157074820719, verify-removal 157074820781); verify 157074820837 failed outside the change (packages/enforcement/test/phone.test.ts "never acts on an update that is not a live button press", 5 s timeout; the known timing item of 1.5). Attempt 2 (failed jobs re-run once): all seven green (verify 157094686670, verify-slow 157094689374, verify-removal 157094691036, verify-slow-disk 157094768984, verify-rootless 157094776367, verify-rootless-operator 157094789393, verify-windows 157094796232). North-star run 50887432358 green, and its re-run after the description edit, run 50888144776, green.
- **CI on main for 7c091c0:** verify run 50895098243, all seven jobs green on the first attempt (verify 157100956405, verify-rootless 157100956412, verify-rootless-operator 157100956322, verify-slow 157100956603, verify-slow-disk 157100956702, verify-removal 157100956284, verify-windows 157100955741).
- **Local:** typecheck, lint, full unit suite 2,448 of 2,448 on 1b71c08+ (the scripts' final form); Windows tests under pwsh 7.4.6.
- **Parameters:** none. BACKLOG: B-290 to B-304; B-255 done.

### Phase 1, Increment 1.12: JUNO opens like an app, PR #121
- **PR:** [khashayarjavi/juno#121](https://github.com/khashayarjavi/juno/pull/121), merged 2026-12-21 as `d67a9ba3db5e23f918cd6fa5c5a225593a9a8f29`, pinned to head `35caf23f8ee4c43856c9a6bd829bf9716eae9437`, branch `claude/project-thread-528as6` from main 9a45b01.
- **Reviewer:** round 1 DO NOT MERGE on 7ad8f70 (secret file added only in a merge escaped the history check); round 2 DO NOT MERGE on 7a780b2 (git-quoted non-ASCII names escaped the patterns); round 3 DO NOT MERGE on 71c13b6 (names with line breaks escaped the patterns); each fixed with tests that fail on the old code. Round 4 MERGE on 44b6d2b; round 5 MERGE on f2ae678 (lint-only regex rewrite); verify-removal on f2ae678 failed (a core guide test read the optional tui package), fixed in 35caf23 by moving that check into packages/tui/test; confirmed MERGE on 35caf23. Notes: B-278 to B-289 in the PR; round 4's seven notes are B-290 to B-296; main's timing note is B-297.
- **CI on the head 35caf23:** verify run 50849408476, all six jobs green on the first attempt (verify 156942369729, verify-rootless 156942369569, verify-rootless-operator 156942369638, verify-slow 156942369650, verify-slow-disk 156942368942, verify-removal 156942369759). North-star run 50849408515 green, and its re-run after the description edit, run 50856450009, green.
- **CI on f2ae678 (superseded):** verify run 50844745258: verify-removal failed (the tui read above); the rest green.
- **CI on main for d67a9ba:** verify run 50856779608. Attempt 1: five jobs green (verify 156967699506, verify-rootless 156967699530, verify-rootless-operator 156967699567, verify-slow 156967699747, verify-slow-disk 156967699329); verify-removal 156967699544 failed on timing outside the change (sealed-kill.test.ts unconfirmed-kill wording, native-engine.test.ts 5 s timeouts; both passed on the same tree at the head). Main's tree equals the head (`git diff --stat 35caf23 origin/main` empty). Attempt 2 (failed jobs re-run once): all six green (verify-removal 156990909837).
- **Local:** typecheck, lint, full unit suite 2,439 of 2,439 on f2ae678's tree; `check-removal.sh tui` green on 35caf23; pwsh tests under pwsh 7.4.6.
- **Rulings:** D-572 to D-579. Parameters: project.import.secret_names, project.import.max_bytes, project.import.git_seconds. BACKLOG: B-265 to B-289.

### Phase 1, Increment 1.11: the operator's real path, PR #120
- **PR:** [khashayarjavi/juno#120](https://github.com/khashayarjavi/juno/pull/120), merged 2026-12-20 as `9a45b011769db09f150175f0ea2ea2eb8320bd1a`, pinned to head `bddc5e6f5027de99817185ec7964efa9ff3b7281`, branch from 79e9f33 (main 08a020e at merge).
- **Reviewer:** round 1 DO NOT MERGE on 38426a6 (overdue anchoring could mask a later record's mismatch; fixed in bddc5e6 with a test that fails on the old code; the rest B-256 to B-264); round 2 MERGE on bddc5e6 (its notes are B-265 to B-268).
- **CI on the head bddc5e6:** verify run 50567067603, all six jobs green on the first attempt (verify 156030329793, verify-rootless 156030329849, verify-rootless-operator 156030329646, verify-slow 156030329828, verify-slow-disk 156030329944, verify-removal 156030329858). North-star run 50567067598 green, and its re-run after the description edit, run 50570415771, green.
- **CI on main for 9a45b01:** verify run 50570501099, all six jobs green on the first attempt (verify 156041096764, verify-rootless 156041096727, verify-rootless-operator 156041096784, verify-slow 156041096798, verify-slow-disk 156041096863, verify-removal 156041096543).
- **Rulings:** D-567 to D-571. Parameters: project.draft.minutes, service.cold_start_seconds, doctor.anchor_wait_intervals. BACKLOG: B-249 to B-268.

### Housekeeping before 1.11 (D-565), PR #119
- **PR:** [khashayarjavi/juno#119](https://github.com/khashayarjavi/juno/pull/119), merged 2026-12-20 as `08a020e5f7d020e5460eceda762ed2ca0e252d9e`, pinned to head `79e9f3306e7f65cd9f02c77d33df4d97807b3a23`, from main 0ff5955.
- **Reviewer:** round 1 MERGE on 79e9f33; five non-blocking notes (B-249 to B-253).
- **CI on the head:** verify run 50563544735, all six jobs green on the first attempt (verify 156019295446, verify-rootless 156019295443, verify-rootless-operator 156019295486, verify-slow 156019295220, verify-slow-disk 156019295424, verify-removal 156019295459). North-star run 50563544724 green.
- **CI on main for 08a020e:** verify run 50567190724, all six jobs green (verify 156030636349, verify-rootless 156030636207, verify-rootless-operator 156030636385, verify-slow 156030636258, verify-slow-disk 156030636347, verify-removal 156030636345).

### Phase 1, Increment 1.10: real repositories, real install, PR #118
- **PR:** [khashayarjavi/juno#118](https://github.com/khashayarjavi/juno/pull/118), merged 2026-12-19 as `0ff59555ab64d1392c150ee4e8e9c393f4fd3b77`, pinned to head `6ca615047976c7051914e5bd8fb2edf341b10246`, from main a5a2439.
- **Reviewer:** round 1 MERGE on c351db3 (notes 1, 2, 4, 5, 12 fixed in 99ca88e; notes 3, 6, 8, 9, 10, 11 are B-235 to B-240); round 2 MERGE on 99ca88e; round 3 MERGE on 6ca6150 (after a test-only fix: claude-login's test read the launcher configuration through the launcher's root-owner check, and CI is not root). Rounds 2 and 3's notes: 1.10-review-notes.md (carry into BACKLOG.md from B-241).
- **CI on 99ca88e:** verify run 50419596776: verify and verify-removal red (claude-login.test.ts, the root-owner check above); four jobs green.
- **CI on the head 6ca6150:** verify run 50421608554, all six jobs green on the first attempt (verify 155573134771, verify-rootless 155573134798, verify-rootless-operator 155573134666, verify-slow 155573134538, verify-slow-disk 155573134191, verify-removal 155573134678). North-star run 50421608650 green, and its re-run after the description edit, run 50424784088, green.
- **D-560 on CI:** fixture written 1,183 ms, admitted 429 ms, removed 959 ms on the operator-disk shape; 1,059 / 588 / 817 ms at half a CPU. Guards: 600 s, 240 s, 600 s.
- **CI on main for 0ff5955:** verify run 50424984147, all six jobs green on the first attempt (verify 155584218543, verify-rootless 155584218196, verify-rootless-operator 155584218661, verify-slow 155584218489, verify-slow-disk 155584218677, verify-removal 155584218698).
- **Local:** typecheck, lint, full unit suite GREEN (161 files, 2,379 tests); make build GREEN; check-removal open GREEN; new tests also run as a non-root user.
- **Rulings:** D-557 to D-564. Parameters: checkpoint.max_entries, checkpoint.max_bytes, checkpoint.ignore, checkpoint.gitignore, doctor.check_seconds. BACKLOG: B-219 to B-240 (B-226 done by D-562).

### Phase 1, Increment 1.9: Acceptance, PR #117
- **PR:** [khashayarjavi/juno#117](https://github.com/khashayarjavi/juno/pull/117), merged 2026-12-17 as `a5a2439997c82d2853b3d1712609e8fa91d420e0`, pinned to head `1da9ca13c94bebea23fe2e91f929d9e1a5e71b5d`, from main bdd108e. Main's tree equals the head (`git diff --stat 1da9ca1 origin/main` empty).
- **Reviewer:** round 1 MERGE on 1da9ca1 (fresh context, NS-5); no blocking finding; seven non-blocking notes in 1.9-review-notes.md (carry into BACKLOG.md from B-219).
- **CI on the head 1da9ca1:** verify run 50086245157, all six jobs green on the first attempt (verify 154419989607, verify-rootless 154419989232, verify-rootless-operator 154419988943, verify-slow 154419988363, verify-slow-disk 154419989016, verify-removal 154419988834). North-star run 50086244792 green, and its re-run after the description edit, run 50092313877, green. The acceptance tests at half a CPU (verify-slow): claude-sdk 4,713 ms, open 5,281 ms, against their 90 s guards.
- **CI on main for a5a2439:** verify run 50092426066. First attempt: five jobs green (verify 154441896808, verify-rootless 154441897299, verify-rootless-operator 154441896850, verify-slow 154441896335, verify-slow-disk 154441896881); `verify-removal` 154441896880 failed outside this change, in its `check-removal.sh claude-sdk` step: `packages/enforcement/test/host-restore.test.ts` "judges and undoes a workspace of 200,000 entries" (22.8 s) then its `afterEach` cleanup hit vitest's default 10 s hook limit. Re-run once: all six jobs green (verify-removal 154461234240; verify 154461310240, verify-rootless 154461238611, verify-rootless-operator 154461237502, verify-slow 154461346006, verify-slow-disk 154461236799). Add a BACKLOG item (B-226 if the review notes take B-219 to B-225): size that afterEach's guard from measured work per D-471 (removing a 200,000-entry folder), never just raise it.
- **Local:** typecheck, lint, full unit suite GREEN (155 files, 2,353 tests); container suite GREEN (25 files, 186 tests).
- **Rulings:** D-556. Parameters: none. BACKLOG: B-211 to B-218 (PR #116 round 2 carry-in).
- **Result:** both engines passed the phase's acceptance on main's code as it stood: no product change was needed.

### Phase 1, Increment 1.8: Install, PR #116
- **PR:** [khashayarjavi/juno#116](https://github.com/khashayarjavi/juno/pull/116), merged 2026-12-17 as `bdd108ea398f20e3b7fdfa0bafc4665a62683c49`, pinned to head `24626d4d7a29f3962b42165bcf220ae2c20fa7a0`, from main dd695b6. Main's tree equals the head (`git diff --stat 24626d4 origin/main` empty).
- **Reviewer:** round 1 DO NOT MERGE on c932b58 (safety: `juno install`, run as root, made, chowned and wrote paths inside `juno-runner`'s folders following links, D-226); fixed by D-555 in 24626d4. Round 2 MERGE on 24626d4 (fresh context, NS-5); no blocking finding. Round 1's notes are B-202 to B-210; round 2's eight notes are B-211 to B-218.
- **CI on the head 24626d4:** verify run 50069182855, all six jobs green (verify, verify-rootless, verify-rootless-operator, verify-slow, verify-slow-disk, verify-removal). North-star run 50069182824 green, and its re-run after the description edit, run 50077612565, green.
- **CI on main for bdd108e:** verify run 50077870113, all six jobs green.
- **Local:** `make verify` unit suite 2,348 passed; container suite passed; `check-removal.sh` open, claude-sdk and tui GREEN.
- **Rulings:** D-549 to D-555. Parameters: `service.run.minutes`, `service.run.tool_calls`, `service.run.internet_sensitivity`, `install.service_start_seconds`. BACKLOG: B-187 to B-218.
- **For the director (no STOP):** D-554 / B-194 (the folder checkpoint's bounds refuse repositories with `node_modules` in `edit` and `build` projects); B-195 (the install's real path has run only on scripted programs until the operator's first install).

### Phase 1, Increment 1.7: Undo and checkpoints in engine sessions, PR #115
- **PR:** [khashayarjavi/juno#115](https://github.com/khashayarjavi/juno/pull/115), merged 2026-12-17 as `dd695b60b2852e73c59b858e6dcd8d7b698d3712`, pinned to head `aca25cc6272ddf49b4b7086cb175a275c598c1ce`, from main 1aa7fa3.
- **Reviewer:** round 1 DO NOT MERGE on d25f4b2 (regression only: three tests red, `service_undo` unplaced in the report table, no counted example for `note:change_refused`, hook-serve expecting API 1.2.0); fixed in aca25cc, which also made a part-way undo lose nothing (`stopped` answer), denied a change whose note would not read back, and let a reversible root be /work. Round 2 MERGE on aca25cc (fresh context, NS-5); no blocking finding. Round 1's notes are B-181 to B-186 (on the branch); round 2's seven notes are in 1.7-review-notes.md (carry into BACKLOG.md from B-187).
- **CI on the head aca25cc:** verify run 50029469789, all six jobs green on the first attempt (verify 154223166001, verify-rootless 154223166357, verify-rootless-operator 154223166060, verify-slow 154223165876, verify-slow-disk 154223165294, verify-removal 154223165842). North-star run 50029469786 green, and its re-run after the description edit, run 50036635255, green.
- **CI on main for dd695b6:** run 50036926008, all six jobs green on the first attempt (verify 154248860107, verify-rootless 154248860327, verify-rootless-operator 154248859432, verify-slow 154248860018, verify-slow-disk 154248859834, verify-removal 154248860028). Main's tree equals the green head.
- **Local:** `make verify` GREEN on aca25cc's tree (146 files, 2,320 tests; container suite 25 files, 186 tests, including the new sealed-copy test for `files` and `put`).
- **Rulings:** D-546 to D-548. Parameters: none new (the sealed copier's 2,000-entry and 8 MiB bounds reused, B-177). Contracts: Service API 1.3.0 (minor: `sessions.changes`, `sessions.undo`). New journal notes: `change`, `change_refused` (counted as denied), `change_undo`, `service_undo`. BACKLOG: B-164 to B-186.
- **Visible change:** a Write, Edit or Patch in an `edit` or `build` project whose file cannot be kept (over 8 MiB, a hard link, a link as its last name, a special bit) is now denied (B-182).
- **Still open:** 1.8 must make the folder checkpoint fit a real repository (B-178); shell commands' changes are not undone file by file (B-176).

### Phase 1, Increment 1.6: Models, switching and routing, PR #114
- **PR:** [khashayarjavi/juno#114](https://github.com/khashayarjavi/juno/pull/114), merged 2026-12-17 as `1aa7fa381c90c1d767499c821a0089296ff3d8d7`, pinned to head `811987a44fcd9e9fc2cdbd775b76b64c31397d3b`, from main 147a90a.
- **Reviewer:** round 1 MERGE on 811987a (fresh context, NS-5 policy); no blocking finding; eleven non-blocking notes in 1.6-review-notes.md (carry into BACKLOG.md from B-164).
- **CI on the head 811987a:** verify run 50008550844. First attempt: five jobs green (verify 154152024076, verify-rootless 154152024031, verify-rootless-operator 154152023967, verify-slow 154152023897, verify-removal 154152023989); `verify-slow-disk` 154152023638 failed: both engines' isolation conformance tests (`packages/open/test/isolation.rootless.ts`, `packages/claude-sdk/test/isolation.rootless.ts`) hit their 140 s and 210 s guards, and the agent launcher's log shows neither reached its first engine launch in that time (the same tests took 1.1 to 1.6 s on verify-rootless and verify-rootless-operator in the same run, and 1.5 to 1.9 s on main's slow-disk for 147a90a). Re-run once: `verify-slow-disk` 154168209444 green (OpenCode 2,229 ms, Claude Code 2,088 ms). Add a BACKLOG item: find what stalls a world's setup before its launch on the operator-disk shape (the run's launcher log has the timings); never raise the guards. North-star run 50008550836 green, and its re-run after the description edit, run 50015360680, green.
- **CI on main for 1aa7fa3:** run 50015509130, all six jobs green on the first attempt (verify 154175531164, verify-rootless 154175531155, verify-rootless-operator 154175531143, verify-slow 154175531514, verify-slow-disk 154175530662, verify-removal 154175531268). Main's tree equals the green head.
- **Local:** full unit suite GREEN on 811987a's tree (143 files, 2,299 tests); typecheck, lint, unicode check clean; `make build` copies the model catalogue (`dist/router/models`) and the service's prompts.
- **Rulings:** D-538 to D-545. Parameters: `router.default.engine`, `router.default.model`, `router.default.profile`, `router.fallback.policy`, `router.model.unlisted_ceiling`, `engine.claude_sdk.unattended_allowed` (R3), `engine.claude_sdk.thinking`, `engine.open.temperature`, `engine.open.top_p`, `engine.open.max_output_tokens`, `engine.open.reasoning_effort`, `service.handoff.summary_bytes`. Contracts: Service API 1.2.0, Engine contract 1.2.0 (both minor; one behaviour change: creating a session on an unregistered engine answers `refused`, not `not_found`). New core package `packages/router` (L3). BACKLOG: B-149 to B-163.
- **Still open:** real engine registration and session composition in 1.8 (D-537); OpenCode's models unclassified (public only) until the operator's `--models` catalogue lists them (B-161).

### Phase 1, Increment 1.5: The terminal app `juno`, PR #113
- **PR:** [khashayarjavi/juno#113](https://github.com/khashayarjavi/juno/pull/113), merged 2026-12-17 as `147a90acae91b6087c2488a1cc988fabf6a0035a`, pinned to head `78a57d1e550af1ecfec9b4c355a570817012849d`, from main ab211b4.
- **Reviewer:** round 1 MERGE on 78a57d1 (fresh context, NS-5 policy); no blocking finding; nine non-blocking notes in 1.5-review-notes.md (carry into BACKLOG.md from B-149).
- **CI on the head 78a57d1:** verify run 49992567531. First attempt: five jobs green (verify 154099497378, verify-rootless 154099496867, verify-rootless-operator 154099497124, verify-slow 154099497147, verify-removal 154099497194, which now includes `check-removal.sh tui`); `verify-slow-disk` 154099497192 failed outside this change: `packages/enforcement/test/phone.test.ts` "never acts on an update that is not a live button press..." ran 6,574 ms against its 5 s limit. Re-run once: `verify-slow-disk` 154110013095 green (the re-run's other jobs green too: 154110014976, 154110015443, 154110060325, 154110077411, 154110078574). Add a BACKLOG item: size that phone test's guard per D-471 or make it wait on events (D-465), as 1.0 did for its neighbour (D-510); never just raise it. North-star run 49992567649 green, and its re-run after the description edit, run 49997671432, green.
- **CI on main for 147a90a:** run 49997917964, all six jobs green on the first attempt (verify 154116913836, verify-rootless 154116913645, verify-rootless-operator 154116913925, verify-slow 154116913922, verify-slow-disk 154116913803, verify-removal 154116913972). Main's tree equals the green head.
- **Local:** full unit suite GREEN on 78a57d1's tree (141 files, 2,270 tests); `scripts/check-removal.sh tui` GREEN (2,264 tests); typecheck, lint, unicode check clean; `make build` copies `tui.jsonc`, and the built `juno` opens the app.
- **Rulings:** D-532 to D-537. Parameters: `service.event.input_bytes`, `service.view.diff_lines`. Contracts: Service API 1.1.0, Engine contract 1.1.0 (both additive). BACKLOG: B-139 to B-148.
- **Still open:** the engines' session composition and real engine registration move to 1.8 (D-537; B-122, B-136, B-148); Claude Code's isolation proof on the operator's machine (B-90, 1.8).

### Phase 1, Increment 1.4: The tools a coding agent needs, PR #112
- **PR:** [khashayarjavi/juno#112](https://github.com/khashayarjavi/juno/pull/112), merged 2026-12-17 as `ab211b45b6e847778ff661e364554632a4026ed3`, pinned to head `f405a6529423f157d00e4b55a9f6292a0882b7b5`, from main f594351.
- **Reviewer:** round 1 MERGE on f405a65 (fresh context, NS-5 policy); no blocking finding; six non-blocking notes in 1.4-review-notes.md (carry into BACKLOG.md from B-139). The reviewer read OpenCode 2.5.1's own patch parser from the binary and confirmed JUNO's reading refuses every form it treats leniently.
- **CI on the head f405a65:** verify run 49980865538, all six jobs green (verify 154061347257, verify-rootless 154061347382, verify-rootless-operator 154061347597, verify-slow 154061347212, verify-slow-disk 154061347278, verify-removal 154061346955); north-star run 49980865513 green, and its re-run after the description edit, run 49984377373, green.
- **CI on main for ab211b4:** run 49984444924, all six jobs green on the first attempt (verify 154073051145, verify-rootless 154073050917, verify-rootless-operator 154073050582, verify-slow 154073050901, verify-slow-disk 154073050906, verify-removal 154073050896).
- **Local:** full unit suite GREEN on f405a65's tree (139 files, 2,255 tests); typecheck, lint, unicode check clean.
- **Rulings:** D-525 to D-531. Parameters: none. BACKLOG: B-122 to B-138 (B-55, B-56 closed where they apply).
- **Still open:** no production session takes its project's grant yet (B-122, 1.5/1.8); web searches need the session composition to declare the internet (B-136); Claude Code's isolation proof on the operator's machine (B-90, 1.8).

### Phase 1, Increment 1.3: Projects and grants without hand-writing, PR #111
- **PR:** [khashayarjavi/juno#111](https://github.com/khashayarjavi/juno/pull/111), merged 2026-12-17 as `f594351da614c6f23d119ea66a20e291771d8093`, pinned to head `bc2bc2a21b4e54d2b69d26a2e7853c841cc7a7dc`, from main 558209d.
- **Reviewer:** round 1 MERGE on bc2bc2a (fresh context, NS-5 policy); no blocking finding; ten non-blocking notes in 1.3-review-notes.md (carry into BACKLOG.md from B-122). Note 1 matters for 1.5/1.8: no production session yet takes its project's grant (`sessionAccess` is wired by the engines' composition); say so in STATE.md.
- **CI on the head bc2bc2a:** verify run 49964854078, all six jobs green (verify 154008650668, verify-rootless 154008650591, verify-rootless-operator 154008650572, verify-slow 154008650068, verify-slow-disk 154008650676, verify-removal 154008650609); north-star run 49964854079 green, and its re-runs after the description edits, runs 49970589858 and 49970729790, green.
- **CI on main for f594351:** run 49970916476. First attempt: five jobs green (verify-rootless 154028679746, verify-rootless-operator 154028679522, verify-slow 154028679615, verify-slow-disk 154028679632, verify-removal 154028679590); `verify` 154028679193 failed outside this change: `packages/runner/test/pins-runner.test.ts` "fails verification when an input changed at the same size" ran 5,375 ms against its 5 s limit (its neighbours ~0.6 s), and a vitest worker crashed with SIGSEGV in `packages/enforcement/test/content-scan.test.ts`. Main's tree is byte-identical to the green head bc2bc2a. Re-run once: `verify` 154046447893 green (the re-run's other jobs green too: 154046450748, 154046450111, 154046492620, 154046490973, 154046459675). Add a BACKLOG item: size pins-runner's guard per D-471 or make it wait on events (D-465), as 1.0 did for phone.test.ts; never just raise it.
- **Local:** full unit suite GREEN on bc2bc2a (137 files, 2,229 tests); typecheck, lint, unicode check clean; `make build` copies the trust levels.
- **Rulings:** D-519 to D-524. Parameters: `project.grant.days`, `project.grant.warn_days`. BACKLOG: B-111 to B-121.
- **Still open from 1.1:** Claude Code's isolation proof runs on the operator's machine in Increment 1.8 (B-90).

### Phase 1, Increment 1.2: Service API v1 and the session manager, PR #110
- **PR:** [khashayarjavi/juno#110](https://github.com/khashayarjavi/juno/pull/110), merged 2026-12-13 as `558209d3a64dd2b1038ccf5dcf306992bdec6a33`, pinned to head `8d5838b32f2ecd9946c423bce5b5dd8a7a39ce74`, from main 012743f.
- **Reviewer:** round 1 MERGE on 8d5838b (fresh context, NS-5 policy); no blocking finding; nine non-blocking notes: B-111 to B-117 in BACKLOG.md (notes 6 and 7 answered by D-520 in 1.3).
- **CI on the head 8d5838b:** verify run 49117753459, all six jobs green (verify 151091833474, verify-rootless 151091833379, verify-rootless-operator 151091833215, verify-slow 151091833463, verify-slow-disk 151091833484, verify-removal 151091833421); north-star run 49117753458 green, and its re-run after the description edit, run 49120485968, green.
- **CI on main for 558209d:** run 49120535263, all six jobs green (verify 151100591431, verify-rootless 151100591787, verify-rootless-operator 151100591650, verify-slow 151100591809, verify-slow-disk 151100591742, verify-removal 151100591705).
- **Local:** full unit suite GREEN on 8d5838b (135 files, 2,206 tests); typecheck and lint clean.
- **Rulings:** D-514 to D-518. Parameters: `service.api.max_request_bytes`, `service.api.history_page`. BACKLOG: B-98 to B-110.
- **Still open from 1.1:** Claude Code's isolation proof runs on the operator's machine in Increment 1.8 (B-90).

### Phase 1, Increment 1.1: Engine process isolation, PR #109
- **PR:** [khashayarjavi/juno#109](https://github.com/khashayarjavi/juno/pull/109), merged 2026-12-13 as `012743f379d48a83fc78e74b130b21e7ac02a972`, pinned to head `5dfe6a1d4609356fe49b63d211f128059571e21c`, from main 3eb2190.
- **Reviewer:** round 1 DO NOT MERGE on 4bdfe36: no safety finding; one blocker, CI red (verify-slow-disk, job 151041913090: the claude-sdk conformance proof under isolation ran 69.0 s against the 60 s default). Fixed by D-512 (guards sized from measured work: 210 s, 140 s) and D-513 (the rootless run syncs its copy before the tests; on d3701be the proof had run 211 s, on cf901cb 18.9 s, the launcher's timed log showing the time outside the launcher). Round 2 MERGE on d3701be; round 3 MERGE on 5dfe6a1. Round 1's notes are B-87 (widened), B-91 to B-97; rounds 2 and 3's notes are in 1.1-review-notes.md (carry into BACKLOG.md from B-98).
- **CI on the head 5dfe6a1:** verify run 49106166096, all six jobs green (verify 151055231183, verify-rootless 151055231159, verify-rootless-operator 151055230960, verify-slow 151055231260, verify-slow-disk 151055231280, verify-removal 151055231228); north-star run 49106166079 green, and its re-run after the description edit, run 49109106321, green.
- **Slow-disk times on 5dfe6a1 (D-513's confirmation, add to D-513):** the copy written to disk in 29 s; the conformance proofs under isolation 1,895 ms (claude-sdk) and 3,678 ms (open), against their 210 s and 140 s guards.
- **CI on main for 012743f:** run 49109160705, all six jobs green (verify 151064690273, verify-rootless 151064690307, verify-rootless-operator 151064690230, verify-slow 151064689947, verify-slow-disk 151064690261, verify-removal 151064690264).
- **Local:** `make verify` GREEN (2,184 unit tests); `scripts/check-removal.sh claude-sdk` GREEN (2,174 tests), `scripts/check-removal.sh open` GREEN (2,161 tests); the real OpenCode 2.5.1 passed `open.proof.ts` (nine PASS) and `open-safety.proof.ts` as juno-agent through the launcher.
- **Rulings:** D-511 to D-513.
- **Open:** Claude Code's proof under isolation runs on the operator's machine in Increment 1.8 (needs a signed-in Claude Code there; B-90).

### Phase 1, Increment 1.0: Carry-in, PR #108
- **PR:** [khashayarjavi/juno#108](https://github.com/khashayarjavi/juno/pull/108), merged 2026-12-13 as `3eb21904e998cde680bba0209290e9a1c8e01e9a`, pinned to head `e75a23f4aeee8e3d9a80c3f26e716f66ead16e13`, from main 67890e6. First commit b9dce16: the director's Phase 1 plan, `git am` unedited (patch SHA-256 e4044a36…fac80b checked).
- **Reviewer:** round 1 MERGE on e75a23f (fresh context, NS-5 policy); no blocking finding; eight non-blocking notes, B-79 to B-84 (see 1.0-review-notes.md).
- **CI on the head e75a23f:** verify run 49091943283, all six jobs green (verify 151010228240, verify-rootless 151010228216, verify-rootless-operator 151010228329, verify-slow 151010228042, verify-slow-disk 151010228391, verify-removal 151010228201); north-star run 49091943290 green, and its re-run after the description edit, run 49094850340, green.
- **CI on main for 3eb2190:** run 49095004342, all six jobs green (verify 151019874321, verify-rootless 151019874358, verify-rootless-operator 151019874417, verify-slow 151019874311, verify-slow-disk 151019874375, verify-removal 151019874092).
- **Local:** `scripts/check-removal.sh claude-sdk` GREEN (2,158 tests), `scripts/check-removal.sh open` GREEN (2,148 tests).
- **D-510's measurement:** the phone property took 11,362 ms on CI's disk shape (verify-slow-disk, job 151010228391), against the 12.1 s the flush count predicted and its 40 s guard; 2,450 ms at half a CPU (verify-slow, job 151010228042). Add this line to D-510.
- **Rulings:** D-506 to D-510.

### Phase 0, Increment 0.5: Spike B, engine open, PR #107
- **PR:** [khashayarjavi/juno#107](https://github.com/khashayarjavi/juno/pull/107), merged 2026-12-13 as `67890e6bc8a0f1f67621b5d8309276edf00b46ae`, pinned to head `b0fd210cc173a42da618720c4cdde38e3bccec5a`, from main 57ebf98.
- **Reviewer:** round 1 DO NOT MERGE on ccb5203, two safety findings: (1) OpenCode moves a shell command still running at its timeout to the background, so a file-changing command could run on past its result; (2) OpenCode's server password, its configuration (holding JUNO's channel token) and the provider keys reached every shell command's environment. Both reproduced on the real OpenCode 2.5.1 and fixed (D-504, D-505). Round 2 MERGE on df0b84d. Local verify then failed one structural test (the new safety proof waited on a clock, D-465), fixed in b0fd210; round 3 MERGE on b0fd210. Round 1's notes 3 to 5 fixed in the PR; its others are B-67 to B-70; B-65, B-66 record what the fixes leave; round 2's notes are B-71 to B-76 (all already on main).
- **CI on the head b0fd210:** verify run 49067893014, all five jobs green (verify 150941662084, verify-rootless 150941663946, verify-rootless-operator 150941663428, verify-slow 150941692687, verify-slow-disk 150941664249). The verify job's first attempt (150934482064) failed one test outside this change, `packages/enforcement/test/phone.test.ts` "sends counts, park reasons and task ids only…", which ran 7.4 s against its 5 s limit (2.4 s on main, 2.7 s on the re-run); re-run once, green. North-star run 49067893019 green, and its re-run after the description edit, run 49071110428, green.
- **CI on main for 67890e6:** run 49071211342, all five jobs green (verify 150944960118, verify-rootless 150944960204, verify-rootless-operator 150944959858, verify-slow 150944960226, verify-slow-disk 150944960175).
- **make verify:** GREEN locally on b0fd210 (unit 130 files / 2,165 tests; containers 25 files / 185 tests).
- **Rulings:** D-498 to D-505.
- **Proofs on the real OpenCode 2.5.1 (never CI):** `test/proof/open.proof.ts` 9/9 (five runs, including one after the round 1 fixes); `test/proof/open-safety.proof.ts` passes, and fails with the D-504 guard removed (checked by hand on both the clock and the named-pipe versions).

### Phase 0, Increment 0.4: Spike A, engine claude-sdk, PR #106
- **PR:** [khashayarjavi/juno#106](https://github.com/khashayarjavi/juno/pull/106), merged 2026-12-13 as `57ebf98bac69bbf5e9a03f73fdf0d22fb82020f3`, pinned to head `672e6457d9e67309720f80c3f0a444f85f09dee5`, from main bde4455.
- **Reviewer:** round 1 MERGE on 672e645 (fresh context, NS-5 policy); no blocking finding; nine non-blocking notes, B-46 to B-54 below.
- **CI on the head 672e645:** verify run 49056846315, all five jobs green (verify 150898886467, verify-rootless 150898886263, verify-rootless-operator 150898886463, verify-slow 150898886434, verify-slow-disk 150898886368); north-star run 49056846316 green, and its re-run after the description edit, run 49059021258, green. (The first head, 9b3d4e4, was red on one placement test, fixed in 672e645.)
- **CI on main for 57ebf98:** run 49059056270, all five jobs green (verify 150906055211, verify-rootless 150906055049, verify-rootless-operator 150906055261, verify-slow 150906055179, verify-slow-disk 150906055467).
- **make verify:** GREEN locally on 672e645 (unit 129 files / 2,147 tests; containers 25 files / 185 tests).
- **Rulings:** D-494 to D-497.
- **For the director (open):** the Claude Agent SDK's licence is Anthropic's own terms, so it is not a dependency; the operator installs it and JUNO loads it from his path (D-495). A ruling is needed before JUNO may depend on it.

### Phase 0, Increment 0.3: The Engine contract and its conformance suite, PR #105
- **PR:** [khashayarjavi/juno#105](https://github.com/khashayarjavi/juno/pull/105), merged 2026-12-13 as `bde44559cdffe2c603c3af72fe7a0b47cfc33c12`, pinned to head `5a64f7d527bd8563dfbcc62a833b49f3d3808a52`, from main b12dc17.
- **Reviewer:** round 1 MERGE on 5a64f7d (fresh context, NS-5 policy); no blocking finding; eight non-blocking notes, B-35 to B-41 below (note 4 was already B-34).
- **CI on the head 5a64f7d:** verify run 49045497234, all five jobs green (verify 150861786750, verify-rootless 150861786991, verify-rootless-operator 150861787039, verify-slow 150861787057, verify-slow-disk 150861787127); north-star run 49045497240 green, and its re-run after the description edit, run 49047431530, green.
- **CI on main for bde4455:** run 49047472039, all five jobs green (verify 150868252940, verify-rootless 150868253140, verify-rootless-operator 150868253116, verify-slow 150868253122, verify-slow-disk 150868253097).
- **make verify:** GREEN locally on 5a64f7d (unit 128 files / 2,136 tests; containers 25 files / 185 tests).
- **Rulings:** D-489 to D-493.

### Phase 0, Increment 0.2: Configuration and the Parameter Registry, PR #104
- **PR:** [khashayarjavi/juno#104](https://github.com/khashayarjavi/juno/pull/104), merged 2026-12-12 as `b12dc17f2798bab718ac1600b791f02dc033c989`, pinned to head `658439166361eb260cf2ab41a661893866196fdd`, from main 54f2015.
- **Reviewer:** round 1 DO NOT MERGE on c268f16 (safety: a profile defined at a higher layer could be applied with a lower layer's authority, including the kernel's); fixed in 6584391 (profiles defined at the operator layer only, the kernel source names none, D-488). Round 2 MERGE on 6584391 (fresh context, NS-5 policy). Round 1's other notes are B-27 to B-29 (already on main); round 2's notes are B-30 to B-32 below.
- **CI on the head 6584391:** verify run 49037759380, all five jobs green (verify 150836662158, verify-rootless 150836662139, verify-rootless-operator 150836661781, verify-slow 150836662132, verify-slow-disk 150836662046); north-star run 49037759388 green, and its re-run after the description edit, run 49040488340, green.
- **CI on main for b12dc17:** run 49040589426, all five jobs green (verify 150845782012, verify-rootless 150845782215, verify-rootless-operator 150845782343, verify-slow 150845782107, verify-slow-disk 150845782240).
- **make verify:** GREEN locally on c268f16's tree (unit 126 files / 2,122 tests after the one placement fix, containers 25 files / 185 tests); config and content-scan tests re-run green on 6584391.
- **Rulings:** D-483 to D-488.

### Phase 0, Increment 0.1: Adoption, PR #103
- **PR:** [khashayarjavi/juno#103](https://github.com/khashayarjavi/juno/pull/103), merged 2026-12-12 as `54f201515fe21d71516e046765eeba5c00673d62`, pinned to head `a9a4074070a87155993b78444ba50445654ec483`, from main 08d17d0.
- **Reviewer:** round 1 MERGE on a9a4074 (fresh context, NS-5 policy). No blocking finding; six non-blocking notes, moved to BACKLOG.md (B-20 to B-23; two were already covered or are process notes).
- **CI on the head a9a4074:** run 49029851699 (verify 150810983082, verify-rootless 150810983047, verify-rootless-operator 150810983020, verify-slow 150810983128, verify-slow-disk 150810982829), all green; north-star run 49029851804 green, and its re-run after the description edit, run 49032014735, green.
- **CI on main for 54f2015:** run 49032110724, all five jobs green (verify 150818298232, verify-rootless 150818297887, verify-rootless-operator 150818298266, verify-slow 150818298185, verify-slow-disk 150818298198).
- **make verify:** GREEN locally on a9a4074 (unit 123 files / 2,093 tests, containers 25 files / 185 tests).
- **Rulings:** D-476 to D-482.

### Before Phase 0: PR #102 (main's verify red after PR #101, D-474, D-475)
- **PR:** [khashayarjavi/juno#102](https://github.com/khashayarjavi/juno/pull/102), merged 2026-12-12 18:10 UTC as `08d17d0f660563deb3eb031ccc8a420e4593e5ec`, pinned to head `c91683173a26391983748aae38c26cc0815bb030`, branch `claude/main-phone-linear-179709348322969`.
- **Reviewer:** round 1 MERGE on aa1d16a, voided by D-475's commit; round 2 MERGE on c916831.
- **CI on the head c916831:** PR run 49003870146, all five jobs green (verify 150726718487, verify-rootless 150726718507, verify-rootless-operator 150726718591, verify-slow 150726718468, verify-slow-disk 150726718301); dispatched run 49003864046, all five green (verify 150726703611, verify-rootless 150726703820, verify-rootless-operator 150726703310, verify-slow 150726703629, verify-slow-disk 150726703600).
- **CI on main for 08d17d0:** run 49008312186, all five jobs green (verify 150741076587, verify-rootless 150741077001, verify-rootless-operator 150741076879, verify-slow 150741076841, verify-slow-disk 150741076834).
- **Rulings:** D-474 (the phone property's journal read is linear in its runs), D-475 (the disk shape starts from a written-back disk).
