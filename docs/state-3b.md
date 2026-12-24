# STATE of Phase 3B, the desktop app

**Plan:** `docs/plans/phase-3b-desktop-app.md`. **Branch:** `phase-3b`, made from `phase-3a` at `52b1034`. **Time box:** 6 weeks from 2026-12-24. **Layers:** L8, L0.
Decisions: `docs/decisions-3b.md` (from D-1000). Backlog: `docs/backlog-3b.md` (from B-1000). `STATE.md` belongs to Phase 3A.

**To go on after a break:** read the plan, then "Now" below. Every open branch is pushed.

## Now

- 3B.1, pull request 152: merged.
- 3B.2, pull request 154: reviewed, MERGE on `68b96cc`; its findings are mended in 3B.3's branch.
- Service API 1.17, pull request 153: second review, MERGE on `e873a21`; merges after 154.
- 3B.3, pull request 155: reviewed, MERGE on `de8dc9b9`; merges after 153 and 154.
- 3B.4, branch `claude/phase-3b-4-library`: written and tested; its pull request follows 155.
- 3B.5, the control room: next.

## Taken in from phase-3a

| Date | phase-3a at |
|---|---|
| 2026-12-24 | `52b1034` (the start) |

## Merge records

| PR | Merge commit | Pinned head | CI on the head | CI on phase-3b | Verdict |
|---|---|---|---|---|---|
| 150 (3B.0) | `d8ba76b` | `6733f22` | green, 8 jobs | run 51516904496 | MERGE, round 1 |
| 151 (Service API 1.16) | `a589ef4` | `99d2f39` | green, 8 jobs | run 51516927183 | MERGE, round 1 |
| 152 (3B.1) | `aa22b22` | `30b6ea6` | green (run 51494171746) | run 51520040201 | MERGE, round 1 |

On a pull request into `phase-3b` four jobs stand aside by D-1001 (`verify-windows`, `verify-windows-app`, `verify-confinement`, `verify-native`); they run before `phase-3b` goes into `phase-3a`.
