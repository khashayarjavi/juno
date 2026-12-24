# Decisions of Phase 3B

From D-1000, so that they never meet Phase 3A's numbers in `DECISIONS.md`. "Autopilot ruling": chosen by the build where the documents are silent (CLAUDE.md §2 rule 1).

## D-1000: Phase 3B starts beside Phase 3A, this once (2026-12-24)

The director's plan, quoting the operator: "instruct it to start another part too". The roadmap's rule 1 (only the current phase is worked on) and the coordinator's rule (one thread at a time) stand aside for this phase only. Its rulings R1 to R5 are in `docs/plans/phase-3b-desktop-app.md` and bind as written.

## D-1001: which jobs run for phase-3b (2026-12-24)

After the plan: a pull request into `phase-3b`, and each push to it, run the seven Linux jobs and the app's own (`verify-app`, from 3B.1). `verify-windows`, `verify-windows-app`, `verify-confinement` and `verify-native` stand aside there with an `if:` each. The pull request that takes `phase-3b` into `phase-3a` has `phase-3a` as its base, so every job runs on it. `test/lint/workflows.test.ts` holds the four conditions to exactly these words, and holds that no other job has one.

## D-1002: the app's shell is Tauri (2026-12-24, autopilot ruling)

After the proof of 3B.0 (`docs/evidence/phase-3b-0-shell.md`). It did all that was asked on every system measured, ships no browser and needs nothing installed on Windows or macOS. JUNO's own Node runs the bridge's host beside it; the shell only opens the window and passes lines (R1). Electron is the way back if a system's web view fails the conformance suite in 3B.6: only the thin driver would change. On Linux it needs the system's web view, or an AppImage that carries it: 3B.6 settles which.
