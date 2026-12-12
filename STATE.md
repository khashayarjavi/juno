# STATE

**Current phase:** Phase 0, Reset (`docs/plans/phase-0-reset.md`). Time box 1.5 weeks, started 2026-12-12. Layers L0, L2, L3.
**Current increment:** 0.1, Adoption (layer L0, process). Branch `claude/project-thread-wydw3i`.

The history before the North Star (Slices 1 to 2, every merge record up to PR #101, and the work of PR #102) is archived word for word in [`docs/history/STATE-slices-1-to-2.md`](docs/history/STATE-slices-1-to-2.md) (D-482).

## Increment 0.1: Adoption

**Done:**
- The director's patch `JUNO-north-star-adoption.patch` (SHA-256 b260039ed07fb4bd9c83351e7a3e574992b8e25a1555073c41d7e436cc0ef2cb, checked) applied on main 08d17d0 with `git am`, unedited, as commit 7994daa: `spec/north-star.md`, `spec/architecture.md`, `spec/roadmap.md`, `docs/plans/phase-0-reset.md`, the rewritten `CLAUDE.md`, `spec/README.md`, and `spec/roadmap-after-slice-1.md` marked superseded.
- Item 1: D-476 (North Star, NS-1 to NS-6), D-477 (architecture v1.0), D-478 (roadmap), D-479 (CLAUDE.md), each quoting its file.
- Item 2: the pull request North Star check (`tools/check-north-star.mjs`, workflow `north-star.yml`), with an 18-case self-test in the job and in `make lint` (D-480).
- Item 3: `BACKLOG.md`, 19 entries moved by reference from the old STATE and DECISIONS (D-482).
- Item 4: `README.md` rewritten from North Star §1 and architecture §2, saying what works today.
- Item 5: this file, in its new shape (D-482).
- Item 6: the module boundary lint `juno/module-boundary` with its probe in `make lint`; its 133 findings fixed by adding entry points (`mediated/src/index.ts`, `runner/src/index.ts`, `enforcement/test/index.ts`, `runner/test/index.ts`, journal exports), no code moved (D-481).

**Remaining:** `make verify` green locally and in CI (all five verify jobs and the North Star check, on this pull request itself); fresh-context review; the §7 merge gate; CI on main; record the merge here.

**CI:** not yet run on this branch.

## North Star scorecard (Phase 0)

| | |
|---|---|
| Layers moved | L0 (process: the charter binding in the repo, the North Star check, the module boundary rule) |
| Days used | 1 of 10.5 (1.5 weeks), started 2026-12-12 |
| Operator use | Not yet: Phase 0's exit gate is the operator reading the director's one-page spike summary. |

## Notes for the next session

- Read `spec/north-star.md` first; it outranks everything. JUNO is the mothership harness; the old "governance layer" framing is void (NS-1).
- Review policy is NS-5: only safety, regression and North Star findings block; everything else goes to `BACKLOG.md`.
- After 0.1 merges, Increment 0.2 (configuration and the Parameter Registry) starts in a new thread; the coordinator runs one increment per thread.
- The merge gate now reads the `north-star` workflow's job beside the five verify jobs.

## Merge records

### Before Phase 0: PR #102 (main's verify red after PR #101, D-474, D-475)
- **PR:** [khashayarjavi/juno#102](https://github.com/khashayarjavi/juno/pull/102), merged 2026-12-12 18:10 UTC as `08d17d0f660563deb3eb031ccc8a420e4593e5ec`, pinned to head `c91683173a26391983748aae38c26cc0815bb030`, branch `claude/main-phone-linear-179709348322969`.
- **Reviewer:** round 1 MERGE on aa1d16a, voided by D-475's commit; round 2 MERGE on c916831.
- **CI on the head c916831:** PR run 49003870146, all five jobs green (verify 150726718487, verify-rootless 150726718507, verify-rootless-operator 150726718591, verify-slow 150726718468, verify-slow-disk 150726718301); dispatched run 49003864046, all five green (verify 150726703611, verify-rootless 150726703820, verify-rootless-operator 150726703310, verify-slow 150726703629, verify-slow-disk 150726703600).
- **CI on main for 08d17d0:** run 49008312186, all five jobs green (verify 150741076587, verify-rootless 150741077001, verify-rootless-operator 150741076879, verify-slow 150741076841, verify-slow-disk 150741076834).
- **Rulings:** D-474 (the phone property's journal read is linear in its runs), D-475 (the disk shape starts from a written-back disk).
