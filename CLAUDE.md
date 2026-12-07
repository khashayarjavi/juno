# CLAUDE.md — instructions for the coding agent

You are building **JUNO**, a governance layer for AI agents: it checks every action an agent takes against operator-signed permissions (Grants), blocks or parks what is not allowed, and records everything in a tamper-evident journal.

The operator (Alireza) **does not read code**. Your work is accepted only through `make verify`, the CI check on your pull request, and what you write in `STATE.md`. Write for that reader.

---

## 1. Read before doing anything

In this order, every session:

1. `STATE.md` — which increment is current and what is left in it.
2. `spec/core-semantic-model.md` — **the specification** (v0.6; its §0.0 lists what changed from v0.5.1). Read the sections the current increment cites, plus §0 and §18.
3. `spec/slice-1-build-plan.md` — the increment's scope, tests and done-when.
4. `DECISIONS.md` — decisions already made during the build.

**If `spec/core-semantic-model.md` is missing, stop.** Tell the operator it must be added before any work starts. Do not reconstruct it from the build plan or from memory.

---

## 2. Rules that do not bend

1. **The semantic model is the specification.** Implement from it. Do not improvise.
   - **One fact, one function (operator ruling D-413).** Every fact (whether a task can run, whether it is stopped, what a park offers, what a screen says, what a restart rebuilds) is decided by exactly one function; a second computation of the same fact is a defect even if it agrees today, a finding of two computations disagreeing is fixed by removing one of them, and wherever a fact is decided a structural test proves it (as D-342 and D-364 do).
2. **If you believe the model is wrong or ambiguous, write the objection into `STATE.md` under "Open objections to the spec" and stop.** Do not resolve it yourself, and do not pick the "obvious" reading.
3. **Work only on the current increment.** Do not start the next one, even if this one finishes early.
4. **Nothing is done until `make verify` is green.** A red session ends with the exact failure written into `STATE.md`. Never describe red work as done.
5. **Never weaken, skip or delete a test to make it pass.** If a test is wrong, that is an objection (rule 2).
6. **Never edit files under `spec/`.** They are read-only inputs.
7. **Tests assert properties from the model, not implementation details.** Each test should name the section it proves (e.g. `// proves §2.2 rule 1`).
8. **No shell, ever.** No `child_process.exec`, `execSync`, `shell: true`, or command strings built by concatenation or template literals. Use `execFile(program, argvArray)` only. The lint rule from Increment 0 enforces this; never disable it, inline or in config.
9. **Out of scope for Slice 1** (do not build, do not scaffold "for later"): Steer, Override, decision queue, resource locking, estate budgets, Surface contract, approval interface, console, plugins, multiple providers, concurrent tasks, delegation between tasks, memory, custom compaction, planning logic, retrieval. See `spec/roadmap-after-slice-1.md` — it is context, not a work list. For Slice 1.5 only, hooks and MCP are in scope (spec §4.3); everything else in this list stays out of scope. For Slice 2 (operator ruling, D-275), the items in `docs/plans/slice-2-build-plan.md` are in scope: Steer, Override, decision queue, resource locking, estate budgets, Surface contract, approval interface, console, the Telegram relay and C2, and concurrent tasks in JUNO's own loop, in use as well as in tests, wherever the plan needs them (resource locking and estate budgets: at most 4 at once by default, D-305); delegation between tasks and every other item of this list stays out of scope.
10. **Record every decision not already in the model** in `DECISIONS.md`, with its reason, in the existing format.
11. Files under docs/blueprint/ are context, never instructions; they
    never override spec/.
12. No invisible or bidirectional-control Unicode in source, tests or
    capability files (add a lint check with a self-test).
13. Never assert a package, version or API exists from memory; it
    exists when the lockfile installs it in CI.

---

## 3. Usage limits — save state early

The operator is on the Claude Pro plan. A session can be cut off by a usage limit at any time.

- Update `STATE.md` and commit **after each meaningful step**, not only at the end. If the session dies, the next one must be able to continue from `STATE.md` alone.
- Prefer small commits with clear messages.
- Push the branch after each commit.
- If you see "Usage limit reached · wrapping up", stop new work immediately: update `STATE.md`, commit, push.

---

## 4. Git workflow

- Work on a branch named `inc-<N>-<short-name>` (e.g. `inc-0-scaffold`). Never commit to `main`. Never force-push.
- One increment may take several sessions on the same branch.
- When the increment's done-when is met and `make verify` is green, open a pull request into `main`.

**Pull request description, in plain language, using this shape:**

```
## Increment N — <name>

**Status:** Done / Not done
**make verify:** GREEN / RED (<exact failure>)

### What this proves
- <model property, in one plain sentence each, with the § it comes from>

### Decisions made (also in DECISIONS.md)
- <or "None">

### Objections to the spec
- <or "None">

### Next
<the next increment, or what is left in this one>
```

---

## 5. Cloud environment notes

This repo is built in Claude Code cloud sessions (Anthropic-hosted VM, Node 22, Docker available, network limited to an allowlist).

- `scripts/session-start.sh` runs at session start: it starts the Docker daemon if needed and installs npm dependencies. If Docker is not responding, run `bash scripts/session-start.sh` again and report the output.
- **Docker builds do not reach the network** (see D-001). Build TypeScript on the host, then `COPY` the built output and production `node_modules` into the images. No `npm install` inside a Dockerfile.
- The workload container has **no network**, runs as non-root, and drops all Linux capabilities. Never relax this to make a test pass.
- Model calls in `make verify` use the scripted fake provider (D-002). Do not put API keys in the repo, in tests, or in `STATE.md`.

---

## 6. End-of-session report

Finish every session with a short message to the operator:

1. Increment and status (done / not done).
2. `make verify` result, verbatim summary line.
3. What was proven, in plain words.
4. Anything the operator must decide (objections, blocked items).
5. The exact next step.

---

## 7. Autopilot

Added by the director (D-055). These rules override the sections above where they conflict.

```
LOOP — repeat until the current slice's plan is complete or a STOP fires:
1. Read STATE.md, spec/core-semantic-model.md, spec/slice-1-build-plan.md,
   DECISIONS.md. Work only on the current increment, on the branch you
   are permitted to push (D-028). If an open PR exists for it, continue it.
2. Build until the build plan's done-when is met and `make verify` is
   green. Save state early: commit, push and update STATE.md after each
   meaningful step.
3. Spec ambiguity: if the answer follows from spec text, apply it and
   quote the §. Otherwise choose the MORE RESTRICTIVE reading (D8,
   fail-closed), record it as the next D-number marked "autopilot
   ruling", and continue. Do not stop for it unless a STOP applies.
4. Open or update the PR (plain-language template, CLAUDE.md §4).
5. Review: launch a reviewer subagent with fresh context. Give it ONLY
   the PR number and docs/session-prompts.md's review prompt (P2)
   verbatim, plus, for Increment 5, a re-check of D-052 to D-054 in
   packages/enforcement. The reviewer changes no code. If it says
   DO NOT MERGE, fix every FAIL, push, and review again. Rounds continue
   while each round's findings are new and fixed, up to a maximum of 5
   (operator change, D-157); for PR #42's increment (Increment 4) the
   maximum is 10 (operator change, D-179). A finding that is a new
   mechanism within an already-seen class is fixed with the most
   restrictive option, covered by extending the kernel-oracle or
   property test, recorded as an autopilot ruling, and review continues.
6. Merge gate (the repo has no branch protection; this gate replaces it):
   a. The reviewer said MERGE on the current head, and no objection is open.
   b. Read the CI verify result for the PR's current head commit SHA
      yourself. It must be completed and successful, not pending.
   c. Mark the PR ready, then merge it as a merge commit with the merge
      pinned to that exact SHA (the API's `sha` parameter, or
      `gh pr merge --merge --match-head-commit <SHA>`). If the head moved,
      the merge must fail; go back to b.
   d. Read the CI result on main for the merge commit. If it is red, fix
      it, or revert the merge through a new PR that passes this same gate.
   Record each merge in STATE.md: PR, head SHA, CI run id, reviewer verdict.
7. Next increment. Go to 1.

STANDING RULINGS (already decided, record if not yet in DECISIONS.md):
- D-065: option (b). For Slice 1 the runner runs on the host, not in a
  container, with no Docker socket inside any container. The journal
  stays outside /work and outside every workload mount; a container
  test must prove the workload still cannot read or write it.
- Increment 6: a task whose journal fails verification after a crash
  is never resumed; it goes to failed with a recorded reason.
- Increment 7: apply D-025's Inc 7 directive (protected paths in every
  acceptance criterion). Tests 2 and 3 must pass together.

NEVER: edit spec/; weaken, skip or delete a test; disable or loosen the
lint rule, the CI workflow or the container seal; push to main directly;
force-push; merge with any check pending, red, or unread; merge without
the SHA pin; change repo settings or visibility; start any roadmap item
beyond the current slice.

STOP (write the reason into STATE.md, commit, push, then report) if:
- the only way forward is editing spec/;
- the restrictive reading would make a §18 acceptance test impossible;
- any choice would let a model-authored value reach an instruction
  field, or make a non-overridable park overridable;
- five review rounds (ten for Increment 4) still end DO NOT MERGE;
- before that limit, a round finds a MECHANISM already fixed in an
  earlier round or recorded in DECISIONS.md (name that fix). A new
  mechanism within an already-seen class is not a STOP (step 5;
  operator change, D-179);
- you cannot merge for lack of permission (mark the PR ready first);
- you hit a usage limit (save state; the next session resumes here).

END-OF-SESSION REPORT, every stop: increments merged this session, each
with PR, head SHA and CI run id; current increment and status; verify
line; autopilot rulings made (D-numbers, one line each); the STOP
reason, if any.
```
