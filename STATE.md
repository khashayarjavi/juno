# STATE

**Current phase:** Phase 0, Reset (`docs/plans/phase-0-reset.md`). Time box 1.5 weeks, started 2026-12-12. Layers L0, L2, L3.
**Current increment:** 0.2, Configuration and the Parameter Registry (layer L0). Branch `claude/project-thread-qno2aw`.

The history before the North Star (Slices 1 to 2, every merge record up to PR #101, and the work of PR #102) is archived word for word in [`docs/history/STATE-slices-1-to-2.md`](docs/history/STATE-slices-1-to-2.md) (D-482).

## Done in Phase 0

- **Increment 0.1, Adoption:** merged as PR #103 (`54f2015`); its record is under "Merge records" below.

## Increment 0.2: Configuration and the Parameter Registry

**Done:**
- 0.1's merge record carried in below; the reviewer's four notes added to `BACKLOG.md` (B-20 to B-23).
- Item 1: the configuration format is JSON with comments (`.jsonc`), no new dependency; the published schema `packages/config/schema/juno-config.schema.json` is generated from the registry (D-483).
- Items 2 and 3: the new package `packages/config` (L0): the Parameter Registry with every field of architecture §5.2 and the four governance classes; layered configuration (defaults, operator, project, agent, session, request, and the kernel's own source); refusal with source, field and reason; the store keeps the last valid configuration. `juno hook serve --config <operator.jsonc>` reads the operator layer; the file is judged by the start-up check like JUNO's state (D-484).
- Item 4: seven tunables registered with their old values as defaults: the interruption budget, the digest time and batch size, the escalation share, the own loop's task limit, and (kernel) the estate recovery fraction and the scan deadline (D-485).
- Item 5: the effective parameters are journalled (`parameters` note, the journal's own record) at the service's start and at every accepted change (D-486).
- Item 6: the structural tests (one definition, read only through the registry, no unread parameter, a kernel parameter refused from every configuration layer), each shown failing on a planted break (D-487).
- Item 7: profiles in configuration; the example `docs/examples/operator-config.example.jsonc` ships the profile `quiet-day` (D-488).
- Locally: typecheck and lint green; unit suite 2,121 of 2,122 passed on the first run; the one failure (the journal report's type pins did not know the parameters' `type` words) fixed and that file re-run green.

**Remaining:** the container suite locally; CI on the pull request; fresh-context review; the merge gate; record the merge.

**CI:** not yet run on this branch.

## North Star scorecard (Phase 0)

| | |
|---|---|
| Layers moved | L0 (0.1, merged: the charter binding in the repo, the North Star check, the module boundary rule) |
| Days used | 1 of 10.5 (1.5 weeks), started 2026-12-12 |
| Operator use | Not yet: Phase 0's exit gate is the operator reading the director's one-page spike summary. |

## Notes for the next session

- Read `spec/north-star.md` first; it outranks everything. JUNO is the mothership harness; the old "governance layer" framing is void (NS-1).
- Review policy is NS-5: only safety, regression and North Star findings block; everything else goes to `BACKLOG.md`.
- The coordinator runs one increment per thread; 0.3 (the Engine contract) follows 0.2's merge.
- The merge gate now reads the `north-star` workflow's job beside the five verify jobs.

## Merge records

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
