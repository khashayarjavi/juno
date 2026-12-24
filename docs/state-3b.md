# STATE of Phase 3B, the desktop app

**Plan:** `docs/plans/phase-3b-desktop-app.md`. **Branch:** `phase-3b`, made from `phase-3a` at `52b1034`. **Time box:** 6 weeks from 2026-12-24. **Layers:** L8, L0.
Decisions: `docs/decisions-3b.md` (from D-1000). Backlog: `docs/backlog-3b.md` (from B-1000). `STATE.md` belongs to Phase 3A.

**To go on after a break:** read the plan, then "Now" below. Every open branch is pushed.

## Now

- 3B.0 to 3B.5 are merged into `phase-3b`, and so is the part of 3B.6 that does not wait for 3A.7: the app's own window (D-1015).
- Pull request 165, the last mends that the window's pictures asked for, is the last before the STOP. Its merge record is in the report, `/mnt/project-files/phase-3b/report-for-the-director.md`, and comes here with the next branch.
- The rest of 3B.6 waits for 3A.7: setup, first start, the platform's approval in the app, installers (B-1000, B-1018, B-1019, B-1027). Then 3B.7, his own week with the app.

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
| 161 (3B.5) | `7db6e2a` | `3133525` | green (run 51568580748, its macOS app job after several re-runs: one failed on a race in a test, mended in 164; the others found no machine) | run 51631641839 | MERGE, round 4 |
| 163 (phase-3a taken in) | `aae249e` | `c4abdb7` | green (run 51589531739) | run 51631741738 | MERGE, round 3 |
| 164 (3B.6, the window) | `b8332e0` | `e1a9f7f` | green (run 51607416937, its macOS app job on a re-run) | run 51631776179 | MERGE, round 3 |

On a pull request into `phase-3b` five jobs stand aside by D-1001 (`verify-windows`, `verify-windows-app`, `verify-confinement`, `verify-engines-native`, `verify-native`); they run before `phase-3b` goes into `phase-3a`.
