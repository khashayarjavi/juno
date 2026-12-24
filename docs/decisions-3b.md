# Decisions of Phase 3B

From D-1000, so that they never meet Phase 3A's numbers in `DECISIONS.md`. "Autopilot ruling": chosen by the build where the documents are silent (CLAUDE.md §2 rule 1).

## D-1000: Phase 3B starts beside Phase 3A, this once (2026-12-24)

The director's plan, quoting the operator: "instruct it to start another part too". The roadmap's rule 1 (only the current phase is worked on) and the coordinator's rule (one thread at a time) stand aside for this phase only. Its rulings R1 to R5 are in `docs/plans/phase-3b-desktop-app.md` and bind as written.

## D-1001: which jobs run for phase-3b (2026-12-24)

After the plan: a pull request into `phase-3b`, and each push to it, run the seven Linux jobs and the app's own (`verify-app`, from 3B.1). `verify-windows`, `verify-windows-app`, `verify-confinement` and `verify-native` stand aside there with an `if:` each. The pull request that takes `phase-3b` into `phase-3a` has `phase-3a` as its base, so every job runs on it. `test/lint/workflows.test.ts` holds the four conditions to exactly these words, and holds that no other job has one.

## D-1002: the app's shell is Tauri (2026-12-24, autopilot ruling)

After the proof of 3B.0 (`docs/evidence/phase-3b-0-shell.md`). It did all that was asked on every system measured, ships no browser and needs nothing installed on Windows or macOS. JUNO's own Node runs the bridge's host beside it; the shell only opens the window and passes lines (R1). Electron is the way back if a system's web view fails the conformance suite in 3B.6: only the thin driver would change. On Linux it needs the system's web view, or an AppImage that carries it: 3B.6 settles which.

## D-1003: Service API 1.16, what the app needs of the service (2026-12-24, autopilot ruling)

R2 says a fact the app needs comes from the Service API. Four were missing, and each is only added:

1. **Text for a page.** The service escapes every character a terminal may act on (D-249), and Farsi's zero-width non-joiner is one, so a Farsi answer read as `\u{200c}` in the middle of words. `sessions.watch` and `sessions.history` take `screen: "page"`: a tab, a non-joiner between two Arabic letters and the joiner inside one emoji stay; everywhere else, and every direction override, stays escaped. Without `screen` the answer is a terminal's, as before.
2. **A session's title and use** in `sessions.list` and `sessions.show`: the start of his first words, its place in the order he started them, and the sum of the tokens its runs reported. New parameter: `service.view.title_characters`.
3. **A park's fix as facts** (`fix` in `sessions.show`): what stopped the call, and the way out. The remedy's English words are now made from it, so one function decides (D-413).
4. **`ServiceClient.onClose`**: a surface is told when the service goes away, and a request on an ended connection is answered `closed` at once; until now it was never answered.

## D-1009: Service API 1.17, the Claude he picks and a title that stays (2026-12-24, autopilot ruling)

The engine `claude-sdk` offers one model, `claude`, and which Claude it asks for is its own parameter (D-543). The plan wants that choice in the app, "as the engine truly offers them", and the app may not know an optional package's parameter. So `models.list` says it: `picks` is the engine's own declared parameter, its values and the one in force. `sessions.create` takes `values`, which the first run already has; `sessions.switch` takes them too, and goes on in a new session, as a switch to another engine does (D-544), because such a parameter is read when a run starts. The values have the session's authority and no more: the same rule judges them as in `parameters.set`. A session that continues another has its title, so a conversation keeps its name.

Also from #151's review (B-1005): a title is cut so that it never ends in a joiner and never passes its limit; the joiner is spelling after a vowel mark, and is not between digits or beside a sign; a list works the order out once.

From #153's own review: a text is read once whatever it holds (a run of vowel marks a model writes, or of blanks he pastes, would have held the service for minutes), and a pick he names is kept in the session that goes on, also when it equals the one the earlier run had and the project's has changed since.
