# STATE

**Current phase:** Phase 0, Reset (`docs/plans/phase-0-reset.md`). Time box 1.5 weeks, started 2026-12-12. Layers L0, L2, L3.
**Current increment:** 0.5, Spike B: engine `open` (layers L2, L3). Branch `claude/project-thread-gyoorq`.

The history before the North Star (Slices 1 to 2, every merge record up to PR #101, and the work of PR #102) is archived word for word in [`docs/history/STATE-slices-1-to-2.md`](docs/history/STATE-slices-1-to-2.md) (D-482).

## Done in Phase 0

- **Increment 0.1, Adoption:** merged as PR #103 (`54f2015`); its record is under "Merge records" below.
- **Increment 0.2, Configuration and the Parameter Registry:** merged as PR #104 (`b12dc17`); its record is under "Merge records" below.
- **Increment 0.3, The Engine contract and its conformance suite:** merged as PR #105 (`bde4455`); its record is under "Merge records" below.
- **Increment 0.4, Spike A, engine `claude-sdk`:** merged as PR #106 (`57ebf98`); its record is under "Merge records" below. **For the director (open):** the Claude Agent SDK's licence is Anthropic's own terms, so JUNO does not bundle it; the operator installs it and JUNO loads it from his path (D-495). A ruling is needed before JUNO may depend on it.

## Increment 0.5: Spike B, engine `open`

**Done:**
- 0.4's merge record carried in below; the reviewer's notes added to `BACKLOG.md` (B-46 to B-54).
- Item 1 (candidate A): engine `open` in the new package `packages/open` (L2). Each session starts its own OpenCode 2.5.1 server (`opencode serve`, loopback only, private home, project configuration off, JUNO's configuration only) with JUNO's governor plugin, whose `execute.before` hook hands every tool call to the engine over a private Unix socket and blocks it unless the kernel (mode C's judgement, through the tool table) allowed it (D-499). One reading of verdicts and of mode C's journal for every engine (D-498, closes B-46).
- Item 2: candidate B not needed; A failed no property.
- Item 3: the decision, D-501: candidate A; 9 of 9 conformance properties in CI (fake OpenCode carrying the real plugin) and against the real OpenCode 2.5.1 program here (scripted model, no key), four runs out of four; OpenCode MIT, the Vercel AI SDK inside it Apache-2.0; no dependency added (the operator installs OpenCode as a program).
- Item 4: CI uses the scripted fake model; `docs/evidence/phase-0-open.md` gives the exact commands for a free provider key (OpenRouter, Groq, Gemini) on the operator's machine, and `test/proof/open-provider.proof.ts`.
- Parameters `engine.open.max_turns`, `engine.open.start_deadline` (D-500); the published schema regenerated. Two structural rules name engine `open`'s local connections, each with a stricter check (D-503).

- Review round 1 (head `ccb5203`): DO NOT MERGE on two safety findings, both reproduced on the real program and fixed: a shell command OpenCode moves to the background is stopped at its result (D-504); the server password, the channel token and the provider keys are removed from every command's environment (D-505). Proven by unit tests and `test/proof/open-safety.proof.ts` on the real OpenCode; the conformance proof re-run there, nine of nine. Review notes 3 (a doubled `tool_result` event), 4 (the plugin now under the network guard) and 5 (`OPENCODE_DISABLE_MODELS_FETCH`) fixed; notes 6 to 8 and 10 are B-67 to B-70; B-65 and B-66 record what the fixes leave.

- Review round 2 (head `df0b84d`): MERGE, no blocking finding; six notes, B-71 to B-76. Local verify on `df0b84d` failed one structural test: the new safety proof waited 4 s on a clock (D-465); the proof now asks the system whether the command still runs (a named pipe nobody reads), with no clock wait.

**Remaining:** CI on the new head; review round 3 on the change; the merge gate; record the merge; the Report for the director.

**CI:** `make verify` GREEN locally on `ccb5203` (before the round 1 fixes).

## North Star scorecard (Phase 0)

| | |
|---|---|
| Layers moved | L0 (0.1, merged: the charter binding in the repo, the North Star check, the module boundary rule; 0.2, merged: configuration and the Parameter Registry); L2 (0.3, merged: the Engine contract, its conformance suite, engine `native`; 0.4, merged: engine `claude-sdk`; 0.5, in review: engine `open`); L3 (0.4, merged: Claude on the operator's own plan, its model and effort as parameters; 0.5, in review: any provider through OpenCode, free models first) |
| Days used | 2 of 10.5 (1.5 weeks), started 2026-12-12 |
| Operator use | Not yet: Phase 0's exit gate is the operator reading the director's one-page spike summary. |

## Notes for the next session

- Read `spec/north-star.md` first; it outranks everything. JUNO is the mothership harness; the old "governance layer" framing is void (NS-1).
- Review policy is NS-5: only safety, regression and North Star findings block; everything else goes to `BACKLOG.md`.
- The coordinator runs one increment per thread; 0.5 (Spike B, engine `open`) is the last of Phase 0; at its merge, post the Report for the director and stop.
- Engine `claude-sdk` loads the SDK from the operator's path; its proof runs only on his machine (docs/evidence/phase-0-claude-sdk.md).
- Engine `open` starts the operator's `opencode` program (2.5.1, pinned); `test/proof/open.proof.ts` proves it against the real program with no key (re-run it on any OpenCode upgrade); `open-provider.proof.ts` is the operator's, with a free key (docs/evidence/phase-0-open.md).
- The merge gate now reads the `north-star` workflow's job beside the five verify jobs.

## Merge records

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
