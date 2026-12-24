# STATE of Phase 3B, the desktop app

**Plan:** `docs/plans/phase-3b-desktop-app.md`. **Branch:** `phase-3b`, made from `phase-3a` at `52b1034`. **Time box:** 6 weeks from 2026-12-24. **Layers:** L8, L0.
Decisions: `docs/decisions-3b.md` (from D-1000). Backlog: `docs/backlog-3b.md` (from B-1000). `STATE.md` belongs to Phase 3A.

**To go on after a break:** read the plan, then "Now" below. Every open branch is pushed.

## Now

- 3B.4, pull request 156: second review, MERGE on `54a0ebdf`; its first run failed on macOS on two tests that looked too early, mended in 157's branch.
- Service API 1.18, pull request 157: merges after 156.
- 3B.5, the control room, pull request 161 (158 until its branch took in compiled files by mistake): rounds 1 and 2 said DO NOT MERGE (a folder within a project could not be added; the side list jumped to its top), both mended; round 3 said MERGE on `9813f94`, whose Windows job then failed on a test that wrote a path the wrong way, mended; merges after 157.
- 3B.6: next, only what does not wait for 3A.7 (B-1000, B-1010, B-1018).

## Taken in from phase-3a

| Date | phase-3a at |
|---|---|
| 2026-12-24 | `52b1034` (the start) |

## Merge records

| PR | Merge commit | Pinned head | CI on the head | CI on phase-3b | Verdict |
|---|---|---|---|---|---|
| 150 (3B.0) | `d8ba76b` | `6733f22` | green, 8 jobs | run 51516904496 | MERGE, round 1 |
| 151 (Service API 1.16) | `a589ef4` | `99d2f39` | green, 8 jobs | run 51516927183 | MERGE, round 1 |
| 152 (3B.1) | `aa22b22` | `30b6ea6` | green (run 51494171746) | run 51520040201, green | MERGE, round 1 |
| 153 (Service API 1.17) | `106553a` | `e873a21` | green (run 51520112376) | run 51529108134, green | MERGE, round 2 |
| 154 (3B.2) | `56f8ad9` | `68b96cc` | green, 8 jobs | run 51526550785, green | MERGE, round 1 |
| 155 (3B.3) | `b831a14` | `de8dc9b` | green (run 51521617100) | run 51565086756, green but for macOS, which no machine took | MERGE, round 1 |
| 156 (3B.4) | `4ccff94` | `54a0ebd` | green (run 51525000249, its macOS app job on one re-run) | run 51567232999: the Windows app job failed on a race in a test, mended in 157; no machine took macOS | MERGE, round 2 |
| 157 (Service API 1.18) | `4e34532` | `4f4ec0a` | green (run 51565152501, its macOS app job on one re-run) | see its run | MERGE |

On a pull request into `phase-3b` four jobs stand aside by D-1001 (`verify-windows`, `verify-windows-app`, `verify-confinement`, `verify-native`); they run before `phase-3b` goes into `phase-3a`.
