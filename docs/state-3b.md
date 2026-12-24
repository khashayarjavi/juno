# STATE of Phase 3B, the desktop app

**Plan:** `docs/plans/phase-3b-desktop-app.md`. **Branch:** `phase-3b`, made from `phase-3a` at `52b1034`. **Time box:** 6 weeks from 2026-12-24. **Layers:** L8, L0.
Decisions: `docs/decisions-3b.md` (from D-1000). Backlog: `docs/backlog-3b.md` (from B-1000). `STATE.md` belongs to Phase 3A.

**To go on after a break:** read the plan, then "Now" below. Every open branch is pushed.

## Now

- 3B.5, the control room, pull request 161 (158 until its branch took in compiled files by mistake): round 4, MERGE on `3133525f`; every check green but macOS, which waits for a machine.
- phase-3a taken in, pull request 163, on top of 161: round 1, DO NOT MERGE (what holds a package's program was read only after the switches), mended; round 2, DO NOT MERGE (a new version that adds a program did not say it), mended; round 3, MERGE on `c4abdb7d`.
- 3B.6, what does not wait for 3A.7: the app's own window, pull request 164, on top of 163 (D-1015): round 1, MERGE on `46f36f9b`; its notes are B-1029, one of them mended; round 2, MERGE on `8b6a23fb`; its first run on a Mac found two safety lines macOS 15 does not keep by itself (D-1015 item 8), mended, and a fresh review follows.
- The rest of 3B.6 waits for 3A.7: setup, first start, the platform's approval in the app, installers (B-1000, B-1018, B-1019, B-1027).

## Taken in from phase-3a

| Date | phase-3a at |
|---|---|
| 2026-12-24 | `52b1034` (the start) |
| 2026-12-24 | `9367021` (3A.5 and 3A.6; D-1016) |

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
| 157 (Service API 1.18) | `4e34532` | `4f4ec0a` | green (run 51565152501, its macOS app job on one re-run) | run 51578118038, green but for macOS, which no machine took | MERGE |

On a pull request into `phase-3b` five jobs stand aside by D-1001 (`verify-windows`, `verify-windows-app`, `verify-confinement`, `verify-engines-native`, `verify-native`); they run before `phase-3b` goes into `phase-3a`.
