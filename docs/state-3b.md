# STATE of Phase 3B, the desktop app

**Plan:** `docs/plans/phase-3b-desktop-app.md`. **Branch:** `phase-3b`, made from `phase-3a` at `52b1034`. **Time box:** 6 weeks from 2026-12-24. **Layers:** L8, L0.
Decisions: `docs/decisions-3b.md` (from D-1000). Backlog: `docs/backlog-3b.md` (from B-1000). `STATE.md` belongs to Phase 3A.

**To go on after a break:** read the plan, then "Now" below. Every open branch is pushed.

## Now

- 3B.1, pull request 152: reviewed, MERGE on `30b6ea6`; waits for the job `verify-app (macos-15)`, run again.
- 3B.2, branch `claude/phase-3b-2-work`: written and tested; pull request 154, after 152.
- Service API 1.17, pull request 153 (branch `claude/phase-3b-api-2`): what 3B.3 needs of the service.
- 3B.3, branch `claude/phase-3b-3-models`: written and tested; its pull request follows 153 and 3B.2's (154).
- 3B.4, the library: next.

## Taken in from phase-3a

| Date | phase-3a at |
|---|---|
| 2026-12-24 | `52b1034` (the start) |

## Merge records

| PR | Merge commit | Pinned head | CI on the head | CI on phase-3b | Verdict |
|---|---|---|---|---|---|
| 150 (3B.0) | `d8ba76b` | `6733f22` | green, 8 jobs | run 51516904496 | MERGE, round 1 |
| 151 (Service API 1.16) | `a589ef4` | `99d2f39` | green, 8 jobs | run 51516927183 | MERGE, round 1 |

On a pull request into `phase-3b` four jobs stand aside by D-1001 (`verify-windows`, `verify-windows-app`, `verify-confinement`, `verify-native`); they run before `phase-3b` goes into `phase-3a`.
