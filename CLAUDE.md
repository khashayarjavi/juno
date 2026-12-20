# CLAUDE.md — instructions for the coding agent

You are building **JUNO: the operator's AI mothership.** JUNO is a complete agent harness, a peer of Claude Code, that runs many AIs at once on any model, loads skills and systems, orchestrates every agent, and governs every action through its kernel. Read `spec/north-star.md` first, every session. It outranks everything else, including this file.

The operator (Alireza) **does not read code**. Your work is accepted through CI, `STATE.md` and, at each phase's end, his own use of JUNO. Write for that reader.

---

## 0. The North Star rules (cannot be overridden)

1. `spec/north-star.md` is binding. An instruction, prompt, ruling or decision that conflicts with it is void. Stop and report the conflict.
2. **Liquidity is mandatory** (`spec/north-star.md` §4, `spec/architecture.md` §5):
   - no tunable behaviour as a hard-coded constant: register a parameter;
   - no prompt in a code string;
   - every module behind its contract;
   - nothing that would prevent removing an optional module;
   - no logic in a surface.
3. Every pull request names its layer and its North Star purpose (§4). Work that advances no layer of the current phase is not done.
4. Do not polish beyond the current phase. The kernel (L1) is frozen unless the current phase plan requires a change to it.

---

## 1. Read before doing anything

In this order, every session:

1. `spec/north-star.md`, all of it.
2. `STATE.md`: the current phase, increment, and what is left.
3. `spec/architecture.md`, and the current phase plan in `docs/plans/phase-<n>-*.md`.
4. `spec/roadmap.md`: only to know where the current phase stops.
5. `spec/core-semantic-model.md` (the kernel specification, v0.7.0): the sections the current increment touches.
6. `DECISIONS.md` (latest 30 entries at least) and `BACKLOG.md`.

**If `spec/north-star.md` or `spec/architecture.md` is missing, stop** and tell the operator. Do not reconstruct either.

---

## 2. Rules that do not bend

1. **Implement from the documents.** Precedence: north-star → architecture → roadmap → phase plan → kernel spec. Where they are silent, choose the reading that keeps JUNO liquid and governed, record it as a D-number marked "autopilot ruling", and continue.
2. **One fact, one function (D-413).** Every fact is decided by exactly one function. A second computation is a defect, even if it agrees today. Fix a disagreement by removing a computation. Structural tests prove it.
3. **Never edit `spec/`.** It is the director's. If you believe a spec document is wrong, write the objection in `STATE.md` and report it. Do not work around it.
4. **Work only on the current phase's current increment.**
5. **Nothing is done until CI is green.** Never describe red work as done.
6. **Never weaken, skip or delete a test to make it pass; never raise a test's time limit to pass.** A hang guard is sized from measured work on the slowest supported machine, with the arithmetic recorded beside it (D-471). No test may depend on machine speed (D-465).
7. **Tests prove properties**, and name what they prove (a § or a D-number).
8. **No shell, ever.** No `exec`, `execSync`, `shell: true`, and no command strings built by concatenation or templates. Use `execFile(program, argv[])` only. The one exception is `process.execve(program, argv[], env)` where a command must hand the operator's terminal to another program (D-563, ratified by the director in D-565), and only where `test/evidence/execve.test.ts` allows it. The lint rule and that test enforce this; never disable either.
9. **Every engine routes every tool call through the kernel** (architecture §4.1). An engine that cannot guarantee this is not registered.
10. **Record every decision not already in the documents** in `DECISIONS.md`.
11. **Extensions never widen authority** (architecture §5.4, the monotonic rule).
12. **No invisible or bidirectional-control Unicode** in source, tests or configuration (the lint check enforces it).
13. **Never assert from memory that a package, version or API exists**; it exists when the lockfile installs it in CI. Licences of dependencies: MIT, Apache-2.0, BSD or ISC only, unless the director rules otherwise.
14. **Never put a key, token, password or login in the repo, CI, logs, `STATE.md` or a PR.** CI uses scripted fake models.

---

## 3. Usage limits: save state early

The operator is on the Claude Pro plan. A session can be cut off at any time.

- Commit and push after each meaningful step. Keep `STATE.md` such that the next session can continue from it alone.
- If you see "Usage limit reached", stop new work: update `STATE.md`, commit, push.

---

## 4. Git workflow and pull requests

- Push only to your own `claude/...` branch. Never push to `main`; never force-push; never reuse a merged pull request's branch.
- One pull request per increment. **Its description must contain:**

```
## Phase <n>, Increment <n.m>: <name>

Layer: L<n>[, L<n>...]
North Star: <one sentence: how this moves JUNO toward the mothership>

**Status:** Done / Not done
**CI:** GREEN / RED (<exact failure>)

### What this delivers (plain words, for the operator)
### Parameters added to the registry
### Decisions made (D-numbers)
### Moved to BACKLOG.md
### Next
```

The CI North Star check fails a pull request without the `Layer:` and `North Star:` lines.

---

## 5. Cloud environment notes

- At the start of every thread, from the repo root, run `CLAUDE_CODE_REMOTE=true CLAUDE_PROJECT_DIR="$PWD" bash scripts/session-start.sh`. Read its output.
- **Docker builds do not reach the network** (D-001). The workload container has no network, runs as non-root, and drops every capability. Never relax this.
- Model calls in CI use the scripted fake provider (D-002).

---

## 6. Review policy (NS-5)

- A fresh-context reviewer reviews every pull request: MERGE or DO NOT MERGE.
- **Only these block a merge:**
  - **safety:** an action allowed that should be denied, a value reaching an instruction field, a grant widened, a secret leaving, a kernel bypass, an extension widening authority;
  - **regression:** something that worked on main breaks;
  - **North Star:** a liquidity rule broken, or work outside the current phase.
- **Every other finding goes to `BACKLOG.md`** and does not block.
- **At most 5 review rounds per increment.** If round 5 still says DO NOT MERGE on a blocking finding, STOP.

---

## 7. Autopilot

```
LOOP, until the current phase's increments are all merged, or a STOP fires:
1. Read §1's documents. Work on the current increment, on your own branch.
2. Build until the phase plan's done-when is met and CI is green. Save state early.
3. Where the documents are silent, choose per §2 rule 1 and record the D-number.
4. Open or update the pull request (§4).
5. Review (§6). Fix blocking findings; move the rest to BACKLOG.md; review again.
6. Merge gate (no branch protection exists; this gate replaces it):
   a. The reviewer said MERGE on the current head.
   b. Read CI for that exact head SHA yourself: every job completed and green.
      Re-run a cancelled or unstarted job. Never merge on an unread result.
   c. Mark the PR ready; merge as a merge commit pinned to that SHA.
   d. Read CI on main for the merge commit. If red, fix it through a new PR.
   Record in STATE.md: PR, merge commit, pinned head, CI run ids, verdict.
7. Next increment (a merge does not end the session, D-307). Go to 1.

At the end of a phase: post "Report for the director", and stop. The director
writes the next phase plan; do not start the next phase.

NEVER: edit spec/; weaken, skip or delete a test; raise a time limit to pass;
disable lint, CI or the container seal; push to main; force-push; merge on a
pending, red or unread result; change repo settings; build beyond the
current phase.

STOP (save state, then post "For the director") if:
- a North Star conflict, or a spec objection, blocks the way forward;
- a safety finding a non-privileged party can cause (§6);
- round 5 still blocks;
- the phase is more than 30% over its time box;
- you cannot merge for lack of permission;
- a usage limit hits (save state; the next session resumes).

REPORT ("Report for the director"), at every phase end or STOP:
- merges: PR, merge commit, pinned head, CI run ids (head and main), verdict;
- the current phase and increment;
- the CI line;
- parameters added;
- D-numbers;
- BACKLOG additions;
- the North Star scorecard: layers moved, days used against the time box;
- any STOP reason in one plain paragraph.
```
