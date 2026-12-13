# STATE

**Current phase:** Phase 0, Reset (`docs/plans/phase-0-reset.md`). Time box 1.5 weeks, started 2026-12-12. Layers L0, L2, L3.
**Current increment:** 0.3, The Engine contract and its conformance suite (layer L2). Branch `claude/project-thread-h7tcz9`.

The history before the North Star (Slices 1 to 2, every merge record up to PR #101, and the work of PR #102) is archived word for word in [`docs/history/STATE-slices-1-to-2.md`](docs/history/STATE-slices-1-to-2.md) (D-482).

## Done in Phase 0

- **Increment 0.1, Adoption:** merged as PR #103 (`54f2015`); its record is under "Merge records" below.
- **Increment 0.2, Configuration and the Parameter Registry:** merged as PR #104 (`b12dc17`); its record is under "Merge records" below.

## Increment 0.3: The Engine contract and its conformance suite

**Done:**
- 0.2's merge record carried in below; the reviewer's round 2 notes added to `BACKLOG.md` (B-30 to B-32).
- Item 1: the Engine contract, version 1.0.0, in the new package `packages/engine` (L2): `describe`, `start`, and on the session `send`, `events`, `stop`, `resume`, `usage`; `interceptToolCall` is the engine's mandatory duty, proven from the kernel's own record (D-489).
- Item 2: the conformance suite (`runConformance`), nine properties, run on the scripted model; each shown failing on a toy engine with one flaw, and passing on the same toy with none (D-490). The engine registry takes only a passing report the suite made for that very engine (D-491).
- Item 3: JUNO's own loop wrapped as engine `native` (D-493); it passes every property on the real kernel and is registered. Its preamble to the model moved from a code string to a data file (D-492, closes B-26).
- Done-when: `native` passes; the toy engine that runs a tool without interception is refused, naming `routes_every_call`.

**Remaining:** the full unit and container suites locally; CI on the pull request; fresh-context review; the merge gate; record the merge.

**CI:** not yet run on this branch.

## North Star scorecard (Phase 0)

| | |
|---|---|
| Layers moved | L0 (0.1, merged: the charter binding in the repo, the North Star check, the module boundary rule; 0.2, merged: configuration and the Parameter Registry); L2 (0.3, in review: the Engine contract, its conformance suite, engine `native`) |
| Days used | 2 of 10.5 (1.5 weeks), started 2026-12-12 |
| Operator use | Not yet: Phase 0's exit gate is the operator reading the director's one-page spike summary. |

## Notes for the next session

- Read `spec/north-star.md` first; it outranks everything. JUNO is the mothership harness; the old "governance layer" framing is void (NS-1).
- Review policy is NS-5: only safety, regression and North Star findings block; everything else goes to `BACKLOG.md`.
- The coordinator runs one increment per thread; 0.4 (Spike A, engine `claude-sdk`) follows 0.3's merge.
- The merge gate now reads the `north-star` workflow's job beside the five verify jobs.

## Merge records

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
