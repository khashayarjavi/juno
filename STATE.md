# STATE

**Current phase:** Phase 1, the JUNO agent, terminal (`docs/plans/phase-1-juno-agent.md`). Time box 5 weeks, 2026-12-14 to 2027-01-17. Layers L0, L2, L3, L4, L8.
**Current increment:** 1.0, Carry-in (layer L0, process). Branch `claude/project-thread-dwuxfe`.

The history before the North Star (Slices 1 to 2, every merge record up to PR #101, and the work of PR #102) is archived word for word in [`docs/history/STATE-slices-1-to-2.md`](docs/history/STATE-slices-1-to-2.md) (D-482).

## Phase 0, Reset: done, accepted by the director (2026-12-13)

Increments 0.1 to 0.5 merged as PRs #103 to #107 (main `67890e6`); their records are under "Merge records" below. The open "For the director" item of 0.4 (the Claude Agent SDK's licence) is ruled by R1 (D-506).

## Increment 1.0: Carry-in

**Done:**
- The director's Phase 1 plan applied unedited as this branch's first commit (`git am`, patch SHA-256 `e4044a36…fac80b` checked).
- Item 1: PR #107's merge record carried in below; B-77 and B-78 added to `BACKLOG.md`.
- Item 2: rulings R1 to R3 recorded as D-506 to D-508. R1's removal check built (D-509): `scripts/check-removal.sh` and the CI job `verify-removal`, which builds JUNO and runs the unit suite with engine `claude-sdk` removed, and again with engine `open` removed (closes B-64). Each engine's proofs on real programs moved into its own package (`packages/<engine>/test/proof/`), so they go with it.
- Item 3: `phone.test.ts`'s property test given a hang guard sized from its measured work (D-471, D-510), run on CI's disk shape in `verify-slow-disk` (closes B-77).

**Remaining:** CI on the head; review; the merge gate; record the merge.

**CI:** pending on the head. Locally: `check-removal.sh claude-sdk` GREEN and `check-removal.sh open` GREEN (typecheck, build, unit suite).

## North Star scorecard (Phase 1)

| | |
|---|---|
| Layers moved | L0 (1.0, in review: R1's removal check, every optional engine removable in CI) |
| Days used | 0 of 35 (5 weeks from 2026-12-14); work began 2026-12-13 |
| Operator use | Not yet: the exit gate is a week of his real work with `juno`, after 1.9. |

## Notes for the next session

- Read `spec/north-star.md` first; it outranks everything. JUNO is the mothership harness; the old "governance layer" framing is void (NS-1).
- Review policy is NS-5: only safety, regression and North Star findings block; everything else goes to `BACKLOG.md`.
- One increment per thread. Increment 1.1 (engine isolation, R2) must merge before any later increment starts (the operator, 2026-12-13). No step needs the operator's PC before 1.8, and then only when the director says so.
- The merge gate reads six verify jobs (verify, verify-rootless, verify-rootless-operator, verify-slow, verify-slow-disk, verify-removal) and the `north-star` job.
- Engine `claude-sdk` loads the SDK from the operator's path (R1: never a dependency); its proof runs only on his machine (`packages/claude-sdk/test/proof/`, docs/evidence/phase-0-claude-sdk.md).
- Engine `open` starts the operator's `opencode` program (2.5.1, pinned; never a dependency); `packages/open/test/proof/open.proof.ts` proves it against the real program with no key (re-run on any OpenCode upgrade).
- A new optional package needs its own removal step in `verify-removal` (architecture §5.3).

## Merge records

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
