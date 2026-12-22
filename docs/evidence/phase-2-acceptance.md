# Phase 2, Increment 2.7: acceptance (2026-12-22)

| Plan item | Where it is proven |
|---|---|
| 1, end to end on both engines | `packages/runner/test/phase-2-acceptance.ts`, run by `packages/claude-sdk/test/acceptance.test.ts` and `packages/open/test/acceptance.test.ts` |
| 2, the real Windows path | `verify-windows-app` (`packages/open/test/windows-real/run.ps1`): the skill `tidy-notes` is installed from a folder through Windows' own picker, turned on, used by a session, and removed, with the store as it was before. Built in 2.1 and 2.2; nothing had to be added |
| 3, the core without the extensions package | `verify-removal`, "The core without the packages' part" (`scripts/check-removal.sh extensions`) |
| 4, the guide | `docs/using-juno.md`, "Installing and removing" |
| 5, for the DPBDS package | the manifest's schema, `packages/extensions/schema/juno-package.schema.json`, and the example system, `packages/runner/test/systems/night-watch`, sent to the director |

## The whole session (item 1)

Four service starts on one journal. A skill, a tool server, a plugin that checks calls and the invented system are installed and turned on. One session opens the skill, is given the document of over 23,000 words whole, reads through the server, has the read of a private file denied by the plugin, and parks on a call that cannot be undone. The service starts again while it is parked. The session is resumed (without the document until the model opens it again, D-640); the plugin still denies the private file; the call, which did not run meanwhile, parks again, is approved, and runs once. The skill is upgraded and put back, and each time the session can open only the version in use. All four are removed.

"Equals its state before" compares every file of the store, the configuration and the state folder, and what the Service API says of packages, agents, skills, tools, profiles, the project, models and parameters. Left out are the journal and its anchors, which remember by design, and two things JUNO makes when it first needs them and that hold nothing of a package: an empty list of locks and an empty folder for keys. File modes, the list of sessions (the journal's own) and the working folders of a run are not compared.

| The line removed (in a copy) | What fails |
|---|---|
| `service/src/manager.ts` `endTools`: a removed server's approval does not end | the comparison: the project still names it |
| `extensions/src/control.ts` `remove`: a removed server's key is not deleted | the comparison: the key's file is still there |

NOT PROVEN: a real AI model using any of it (D-002); the operator's own PC; DPBDS (P2-R6).
